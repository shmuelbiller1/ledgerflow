/**
 * E-31: conservative CAMT.053 entry importer. It does not replace the older
 * exploratory CAMT parser; this variant is only for the bank import staging UI.
 * No posting, guessed exchange rates, or silent omission of incomplete entries.
 *
 * Supported XML subset: one ISO 20022 camt.053 statement with one account,
 * entry-level signed direction, one unaggregated TxDtls at most per Ntry.
 * This is not an XML schema validator or a complete ISO 20022 implementation.
 */
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';
import type { ParsedBankLine } from './mt940Parser';
import { firstAmtElement } from './textShape';
import { matchOffsets, physicalLinesAt } from './statementLineNumbers';
import { importWords } from '../locales/areas/import-words';

const SIZE_LIMIT = 5_000_000;
const MAX_ENTRIES = 50_000;

function fail(message: string): never { throw new Error('CAMT.053: ' + message); }

/** Reject XML features that cannot be represented by the conservative subset. */
function cleanXml(raw: string): string {
  if (!raw || raw.length > SIZE_LIMIT) fail(importWords.t('camt053Import.emptyOversizedXmlFile5'));
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(raw)) fail(importWords.t('camt053Import.dtdCustomEntitiesUnsupported'));
  // XML namespace prefixes on elements only. Attributes and their values stay intact.
  return raw.replace(/(<\/?)([A-Za-z_][\w.-]*):(?=[A-Za-z_][\w.-]*[\s/>])/g, '$1')
    .replace(/^\uFEFF/, '');
}

function decode(value: string): string {
  const converted = value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const name = entity.toLowerCase();
    const fixed: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (name in fixed) return fixed[name];
    const hex = name.startsWith('#x');
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isInteger(point) || point < 1 || point > 0x10ffff ||
        (point >= 0xd800 && point <= 0xdfff)) fail(importWords.t('camt053Import.invalidXmlCharacterReference'));
    return String.fromCodePoint(point);
  });
  if (/&(?:#|[A-Za-z])/.test(converted)) fail(importWords.t('camt053Import.unsupportedXmlEntity'));
  return converted;
}

/** Whole structural blocks must close; no partial-success extraction. */
function blocks(xml: string, tag: string): string[] {
  const start = new RegExp('<' + tag + '(?:\\s[^<>]*)?>', 'gi');
  const pair = new RegExp('<' + tag + '(?:\\s[^<>]*)?>([\\s\\S]*?)<\\/' + tag + '\\s*>', 'gi');
  const opened = [...xml.matchAll(start)].length;
  const values = [...xml.matchAll(pair)].map(match => match[1]);
  if (opened !== values.length) fail(importWords.t('camt053Import.missingClosingElement', { tag }));
  return values;
}

function field(xml: string, tag: string): string | null {
  const match = new RegExp('<' + tag + '(?:\\s[^<>]*)?>\\s*([^<]*)<\\/' + tag + '\\s*>', 'i').exec(xml);
  return match ? decode(match[1].trim()) : null;
}

function amount(raw: string | null, index: number): number {
  if (raw === null || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw))
    fail(importWords.t('camt053Import.entryNeedsNonnegativeAmountMost', { index }));
  const [whole, fraction = ''] = raw!.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
  if (cents === 0n || cents > BigInt(Number.MAX_SAFE_INTEGER))
    fail(importWords.t('camt053Import.entryHasZeroOutRange', { index }));
  return Number(cents);
}

function bookDate(entry: string, index: number): string {
  const book = blocks(entry, 'BookgDt');
  if (book.length !== 1) fail(importWords.t('camt053Import.entryNeedsOneBookingDate', { index }));
  const iso = field(book[0], 'Dt');
  const match = iso?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) fail(importWords.t('camt053Import.entryNeedsUnambiguousYyyyMm', { index }));
  const date = bankStatementDate(Number(match![1]), Number(match![2]), Number(match![3]));
  if (!date) fail(importWords.t('camt053Import.entryHasInvalidBookingDate', { index }));
  return date;
}

/** Parses a full single-account statement, not standalone <Ntry> fragments. */
export function parseCamt053Import(xmlSource: string, expectedCurrency: string): ParsedBankLine[] {
  return parseCamt053ImportWithLines(xmlSource, expectedCurrency).lines;
}

/**
 * B-5: the same lines, plus the physical line (1-based, the XML declaration counted) of each <Ntry>. The reader
 * refuses an entry outside the statement, so the n-th <Ntry> in the file is the n-th line. Dropping namespace
 * prefixes changes no line break.
 */
export function parseCamt053ImportWithLines(xmlSource: string, expectedCurrency: string): { lines: ParsedBankLine[]; physicalLines: number[] } {
  const xml = cleanXml(xmlSource);
  if (!/<Document(?:\s[^<>]*)?>/i.test(xml) || !/<\/Document\s*>/i.test(xml) ||
      !/camt\.053/i.test(xmlSource)) fail(importWords.t('camt053Import.expectedCompleteCamt053Document'));
  const statements = blocks(xml, 'Stmt');
  if (statements.length !== 1) fail(importWords.t('camt053Import.exportExactlyOneBankStatement'));
  const statement = statements[0];
  const accounts = blocks(statement, 'Acct');
  if (accounts.length !== 1 || !(field(accounts[0], 'IBAN') || field(accounts[0], 'Id')))
    fail(importWords.t('camt053Import.statementNeedsExactlyOneIdentified'));
  const accountCurrency = field(accounts[0], 'Ccy');
  if (accountCurrency && accountCurrency !== expectedCurrency.toUpperCase())
    fail(importWords.t('camt053Import.accountCurrencyDiffersFromWorkspace'));
  if (!/^[A-Z]{3}$/.test(expectedCurrency)) fail(importWords.t('camt053Import.invalidWorkspaceCurrency'));
  try {
    if (new Intl.NumberFormat('en', { style: 'currency', currency: expectedCurrency })
      .resolvedOptions().maximumFractionDigits !== 2) fail(importWords.t('camt053Import.onlyTwoDecimalCurrenciesSupported'));
  } catch { fail(importWords.t('camt053Import.unsupportedCurrency')); }

  const entries = blocks(statement, 'Ntry');
  // PREV-6: an entry outside the statement would otherwise be dropped silently.
  if (blocks(xml, 'Ntry').length !== entries.length) fail(importWords.t('camt053Import.entryOutsideStatementFileDamaged'));
  if (!entries.length || entries.length > MAX_ENTRIES)
    fail(importWords.t('camt053Import.expected150000Complete'));
  const parsed: ParsedBankLine[] = [];
  for (const [index, entry] of entries.entries()) {
    const item = index + 1;
    const txDetails = blocks(entry, 'TxDtls');
    if (txDetails.length > 1 || blocks(entry, 'NtryDtls').length > 1)
      fail(importWords.t('camt053Import.entryContainsMultipleTransactionDetails', { item }));
    if (/<(?:CcyXchg|XchgRate|CntrValAmt|RvslInd)\b/i.test(entry))
      fail(importWords.t('camt053Import.entryHasCurrencyConversionReversal', { item }));
    const statuses = blocks(entry, 'Sts');
    // CAMT may express status as <Sts>BOOK</Sts> or <Sts><Cd>BOOK</Cd></Sts>.
    const status = statuses.length === 1 ? (field(statuses[0], 'Cd') ||
      (statuses[0].trim().match(/^(BOOK|BOOKED|PDNG|INFO)$/)?.[1] ?? null)) : null;
    if (statuses.length > 1 || !status || (status !== 'BOOK' && status !== 'BOOKED'))
      fail(importWords.t('camt053Import.entryNotBookedHasUnknown', { item }));

    // Read the entry-level amount only, never a nested TxDtls amount.
    const envelope = entry.split(/<NtryDtls(?:\s[^<>]*)?>/i)[0];
    const money = firstAmtElement(envelope);
    if (!money) fail(importWords.t('camt053Import.entryHasNoEntryLevel', { item }));
    const currency = /\bCcy\s*=\s*["']([A-Z]{3})["']/i.exec(money.attributes)?.[1];
    if (!currency) fail(importWords.t('camt053Import.entryHasNoCurrency', { item }));
    if (currency !== expectedCurrency.toUpperCase())
      fail(importWords.t('camt053Import.entryCurrencyDiffersFromWorkspace', { item, currency }));
    const cents = amount(decode(money.value.trim()), item);
    const indicator = field(entry, 'CdtDbtInd');
    if (indicator !== 'CRDT' && indicator !== 'DBIT')
      fail(importWords.t('camt053Import.entryNeedsCrdtDbitDirection', { item }));
    const signed = indicator === 'DBIT' ? -cents : cents;
    const reference = field(entry, 'NtryRef') || field(entry, 'AcctSvcrRef') ||
      field(entry, 'EndToEndId') || undefined;
    const description = field(entry, 'Ustrd') || field(entry, 'AddtlNtryInf') ||
      field(entry, 'AddtlTxInf') || (reference ? 'CAMT.053 entry ' + reference : 'CAMT.053 entry ' + item);
    parsed.push({
      date: bookDate(entry, item), amountCents: signed, description,
      ...(reference ? { reference } : {}), type: indicator === 'DBIT' ? 'debit' : 'credit',
    });
  }
  return { lines: parsed, physicalLines: physicalLinesAt(xml, matchOffsets(xml, /<Ntry(?:\s[^<>]*)?>/gi)) };
}
