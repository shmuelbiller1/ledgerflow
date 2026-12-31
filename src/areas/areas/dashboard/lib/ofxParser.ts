/**
 * E-30: downloaded OFX 1.x (SGML) / 2.x (XML) and QFX statements.
 * One bank/card account and one currency per file, staging only.
 * Never post, infer FX, coerce unsupported transactions or trust a bank balance
 * as a ledger balance. Signed TRNAMT is authoritative (not TRNTYPE).
 */
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';
import type { ParsedBankLine } from './mt940Parser';
import { matchOffsets, physicalLinesAt } from './statementLineNumbers';
import { importWords } from '../locales/areas/import-words';

const MAX_FILE_SIZE = 5_000_000;
const MAX_TRANSACTIONS = 50_000;

function refuse(message: string): never {
  throw new Error('OFX/QFX: ' + message);
}

function decodeEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|amp|lt|gt|quot|apos);/gi, (whole, hex: string | undefined, dec: string | undefined) => {
    if (hex || dec) {
      const point = Number.parseInt((hex || dec)!, hex ? 16 : 10);
      if (!Number.isInteger(point) || point < 1 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) refuse(importWords.t('ofxParser.invalidCharacterReference'));
      return String.fromCodePoint(point);
    }
    const names: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
    return names[whole.toLowerCase()] || whole;
  });
}

function leaf(block: string, tag: string): string | null {
  // OFX 1.x SGML does not close leaf tags, while XML does. Both place leaf
  // content before the next opening/closing tag. Do not parse arbitrary XML.
  const match = new RegExp('<' + tag + '(?:\\s[^<>]*)?>\\s*([^<]*)', 'i').exec(block);
  if (!match) return null;
  const text = decodeEntities(match[1].trim());
  if (/&(?:#|[a-z])[a-z0-9#]*;/i.test(text)) refuse(importWords.t('camt053Import.unsupportedXmlEntity'));
  return text;
}

function signedMinorUnits(raw: string | null, item: number): number {
  if (raw === null || !/^[+-]?\d+(?:\.\d{1,2})?$/.test(raw)) refuse(importWords.t('ofxParser.transactionNeedsTwoDecimalNumeric', { item }));
  const negative = raw!.startsWith('-');
  const noSign = raw!.replace(/^[+-]/, '');
  const [whole, fraction = ''] = noSign.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
  if (cents === 0n) refuse(importWords.t('ofxParser.transactionHasZeroAmountReview', { item }));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) refuse(importWords.t('ofxParser.transactionExceedsSafeIntegerCents', { item }));
  return Number(cents) * (negative ? -1 : 1);
}

/**
 * Unsupported variants fail as a whole instead of silently dropping entries.
 * Dates are posting dates, not device-local converted timestamps.
 * FITID is returned as reference for review; existing import deduplication
 * currently also uses date, amount and description.
 */
export function parseOFXStatement(source: string, expectedCurrency?: string): ParsedBankLine[] {
  return parseOFXStatementWithLines(source, expectedCurrency).lines;
}

/**
 * B-5: the same lines, plus the physical line (1-based, the OFX header counted) of each <STMTTRN>. The reader
 * refuses a file with a transaction outside its one list, so the n-th <STMTTRN> in the file is the n-th line.
 */
export function parseOFXStatementWithLines(source: string, expectedCurrency?: string): { lines: ParsedBankLine[]; physicalLines: number[] } {
  if (!source || source.length > MAX_FILE_SIZE) refuse(importWords.t('ofxParser.emptyOversizedFile5Mb'));
  const text = source.replace(/^\uFEFF/, '');
  if (/<!\s*(DOCTYPE|ENTITY)/i.test(text)) refuse(importWords.t('ofxParser.dtdXmlEntitiesUnsupported'));
  if (!/<OFX(?:\s[^<>]*)?>/i.test(text) || !/<\/OFX\s*>/i.test(text)) refuse(importWords.t('ofxParser.missingOfxDocumentWrapper'));

  const statementOpenings = text.match(/<(?:STMTRS|CCSTMTRS)(?:\s[^<>]*)?>/gi) || [];
  const statements = [...text.matchAll(/<(STMTRS|CCSTMTRS)(?:\s[^<>]*)?>([\s\S]*?)<\/\1\s*>/gi)];
  if (statementOpenings.length !== 1 || statements.length !== 1) refuse(importWords.t('ofxParser.exportExactlyOneCompleteBank'));
  const statement = statements[0][2];
  if (!/<(?:BANKACCTFROM|CCACCTFROM)(?:\s[^<>]*)?>/i.test(statement) ||
      !leaf(statement, 'ACCTID')) refuse(importWords.t('ofxParser.accountIdentifierMissing'));
  const currency = leaf(statement, 'CURDEF');
  if (!currency || !/^[A-Z]{3}$/.test(currency)) refuse(importWords.t('ofxParser.statementCurrencyCurdefMissingInvalid'));
  if (expectedCurrency && currency !== expectedCurrency.toUpperCase()) {
    refuse(importWords.t('ofxParser.statementCurrencyDiffersFromWorkspace', { currency, expectedCurrency: expectedCurrency.toUpperCase() }));
  }
  try {
    if (new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits !== 2) {
      refuse(importWords.t('bai2Parser.onlyTwoDecimalStatementCurrencies'));
    }
  } catch {
    refuse(importWords.t('ofxParser.unsupportedStatementCurrency'));
  }

  const lists = [...statement.matchAll(/<BANKTRANLIST(?:\s[^<>]*)?>([\s\S]*?)<\/BANKTRANLIST\s*>/gi)];
  const listOpenings = statement.match(/<BANKTRANLIST(?:\s[^<>]*)?>/gi) || [];
  if (listOpenings.length !== 1 || lists.length !== 1) refuse(importWords.t('ofxParser.completeBanktranlistRequired'));
  const bankLines = lists[0][1];
  const txOpenings = bankLines.match(/<STMTTRN(?:\s[^<>]*)?>/gi) || [];
  // PREV-6: a transaction outside the statement's BANKTRANLIST would otherwise be dropped silently.
  if ((text.match(/<STMTTRN(?:\s[^<>]*)?>/gi) || []).length !== txOpenings.length) {
    refuse(importWords.t('ofxParser.transactionOutsideStatementTransactionList'));
  }
  const txBlocks = [...bankLines.matchAll(/<STMTTRN(?:\s[^<>]*)?>([\s\S]*?)<\/STMTTRN\s*>/gi)];
  if (!txBlocks.length || txOpenings.length !== txBlocks.length || txBlocks.length > MAX_TRANSACTIONS) {
    refuse(importWords.t('ofxParser.transactionBlocksMissingTruncatedExceed'));
  }
  const ids = new Set<string>();
  const result: ParsedBankLine[] = [];
  for (const [index, tx] of txBlocks.entries()) {
    const i = index + 1;
    const block = tx[1];
    if (/<(?:CURRENCY|ORIGCURRENCY|CORRECTACTION|CORRECTFITID)(?:\s|>)/i.test(block)) {
      refuse(importWords.t('ofxParser.transactionRequiresSeparateCurrencyCorrection', { i }));
    }
    const fitid = leaf(block, 'FITID');
    if (!fitid) refuse(importWords.t('ofxParser.transactionMissingFitid', { i }));
    if (ids.has(fitid)) refuse(importWords.t('ofxParser.duplicateFitidFile', { fitid }));
    ids.add(fitid);
    const posted = leaf(block, 'DTPOSTED');
    const match = posted?.match(/^(\d{4})(\d{2})(\d{2})(?:\d{6}(?:\.\d+)?(?:\[[^\]]+\])?)?$/);
    if (!match) refuse(importWords.t('ofxParser.transactionHasUnsupportedPostingDate', { i }));
    const date = bankStatementDate(Number(match![1]), Number(match![2]), Number(match![3]));
    if (!date) refuse(importWords.t('ofxParser.transactionHasInvalidCalendarDate', { i }));
    const amountCents = signedMinorUnits(leaf(block, 'TRNAMT'), i);
    const name = leaf(block, 'NAME') || '';
    const memo = leaf(block, 'MEMO') || '';
    const description = [name, memo && memo !== name ? memo : ''].filter(Boolean).join(' — ') || 'OFX entry ' + fitid;
    result.push({
      date, amountCents, description, reference: fitid,
      type: amountCents < 0 ? 'debit' : 'credit',
    });
  }
  return { lines: result, physicalLines: physicalLinesAt(text, matchOffsets(text, /<STMTTRN(?:\s[^<>]*)?>/gi)) };
}
