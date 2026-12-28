import type { ParsedBankLine } from './mt940Parser';
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';
import { importWords } from '../locales/areas/import-words';

interface RecordLine { text: string; line: number; count: number }

/** B-5: the same lines, plus the physical line (1-based, the 01 header counted) of each 16 record. */
export function parseBAI2StatementWithLines(content: string, expectedCurrency?: string): { lines: ParsedBankLine[]; physicalLines: number[] } {
  const physicalLines: number[] = [];
  const lines = parseBAI2Statement(content, expectedCurrency, physicalLines);
  return { lines, physicalLines };
}

/**
 * BAI2 v2, one account per file. Amounts are already minor units; 88 continues its parent. `physicalLines`, when
 * given, receives the line of each transaction (parseBAI2StatementWithLines).
 */
export function parseBAI2Statement(content: string, expectedCurrency?: string, physicalLines?: number[]): ParsedBankLine[] {
  const fail = (line: number, message: string): never => { throw new Error(importWords.t('bai2Parser.bai2Line', { line, message })); };
  const physical = content.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const records: RecordLine[] = [];
  for (const [index, raw] of physical.entries()) {
    if (!raw.trim()) continue;
    if (!raw.trimEnd().endsWith('/')) fail(index + 1, importWords.t('bai2Parser.missingRecordTerminator'));
    for (const part of raw.trim().split(/\/(?=\s*\d{2},|\s*$)/).filter(s => s.trim())) {
      const text = part.trimStart();
      if (!/^\d{2},/.test(text)) fail(index + 1, importWords.t('bai2Parser.expectedTwoDigitRecordCode'));
      if (text.startsWith('88,')) {
        const parent = records.at(-1);
        if (!parent || !/^(03|16),/.test(parent.text)) return fail(index + 1, importWords.t('bai2Parser.88MustContinueAccountSummary'));
        parent.text += text.slice(3);
        parent.count++;
      } else records.push({ text, line: index + 1, count: 1 });
    }
  }
  const integer = (text: string | undefined, line: number, label: string): bigint => {
    if (!text || !/^-?\d+$/.test(text)) fail(line, `Invalid ${label}.`);
    return BigInt(text!);
  };
  const afterFunds = (fields: string[], index: number, line: number): number => {
    const type = fields[index] || '';
    if (['', '0', '1', '2'].includes(type)) return index + 1;
    if (type === 'S') {
      for (let i = 1; i <= 3; i++) integer(fields[index + i], line, 'distributed funds amount');
      return index + 4;
    }
    if (type === 'V') {
      if (!/^\d{6}$/.test(fields[index + 1] || '') || !/^(?:[01]\d|2[0-3])[0-5]\d$/.test(fields[index + 2] || '')) fail(line, importWords.t('bai2Parser.invalidValueDatedFundsDate'));
      return index + 3;
    }
    if (type === 'D') {
      const count = integer(fields[index + 1], line, 'funds distribution count');
      if (count < 0n || count > 1000n) fail(line, importWords.t('bai2Parser.invalidFundsDistributionCount'));
      for (let i = 0; i < Number(count); i++) {
        const days = integer(fields[index + 2 + i * 2], line, 'funds availability days');
        if (days < 0n) fail(line, importWords.t('bai2Parser.fundsAvailabilityDaysMustBe'));
        integer(fields[index + 3 + i * 2], line, 'funds distribution amount');
      }
      return index + 2 + Number(count) * 2;
    }
    return fail(line, importWords.t('bai2Parser.unsupportedFundsTypeUse0'));
  };
  const result: ParsedBankLine[] = [];
  let state: 'file' | 'group' | 'account' | 'done' | 'start' = 'start';
  let date = '';
  let groupCurrency = '';
  let accountTotal = 0n;
  let groupTotal = 0n;
  let fileTotal = 0n;
  let accountRecords = 0;
  let groupRecords = 0;
  let fileRecords = 0;
  let groups = 0;
  let accounts = 0;
  let groupAccounts = 0;
  for (const record of records) {
    const { text, line, count } = record;
    const fields = text.split(',');
    const code = fields[0];
    fileRecords += count;
    if (state === 'group' || state === 'account') groupRecords += count;
    if (state === 'account') accountRecords += count;
    switch (code) {
      case '01':
        if (state !== 'start' || fields[8] !== '2') fail(line, importWords.t('bai2Parser.expectedBai2Version2File'));
        state = 'file';
        break;
      case '02': {
        if (state !== 'file') fail(line, importWords.t('bai2Parser.unexpectedGroupHeader'));
        if (fields[3] !== '1') fail(line, importWords.t('bai2Parser.onlyUpdateGroupStatus1'));
        const rawDate = fields[4];
        if (!/^\d{6}$/.test(rawDate ?? '')) fail(line, importWords.t('bai2Parser.expectedYymmddGroupDate'));
        const yearRaw = Number(rawDate.slice(0, 2));
        const year = (yearRaw < 70 ? 2000 : 1900) + yearRaw;
        const month = Number(rawDate.slice(2, 4));
        const day = Number(rawDate.slice(4));
        const dateISO = bankStatementDate(year, month, day);
        if (!dateISO) fail(line, importWords.t('bai2Parser.invalidGroupCalendarDate'));
        date = dateISO!;
        // currency-fixed: USD (the BAI2 format's own rule for an empty currency field)
        groupCurrency = fields[6] || 'USD';
        groupRecords = count;
        groupAccounts = 0;
        groupTotal = 0n;
        groups++;
        state = 'group';
        break;
      }
      case '03': {
        if (state !== 'group' || !fields[1]) fail(line, importWords.t('bai2Parser.expectedAccountIdentifierInsideGroup'));
        if (++accounts > 1) fail(line, importWords.t('bai2Parser.exportOneAccountPerFile'));
        groupAccounts++;
        const currency = fields[2] || groupCurrency;
        if (expectedCurrency && currency !== expectedCurrency) fail(line, importWords.t('bai2Parser.statementCurrencyDiffersFromWorkspace', { currency, expectedCurrency }));
        if (!/^[A-Z]{3}$/.test(currency)) fail(line, importWords.t('bai2Parser.invalidAccountCurrency'));
        try {
          if (new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits !== 2) fail(line, importWords.t('bai2Parser.onlyTwoDecimalStatementCurrencies'));
        } catch { fail(line, importWords.t('bai2Parser.unsupportedAccountCurrencyUseTwo')); }
        accountRecords = count;
        accountTotal = 0n;
        // Account balances and summary amounts participate in BAI control totals, but are not transactions.
        const summary = fields.slice(3);
        for (let i = 0; i < summary.length;) {
          if (i === summary.length - 1 && summary[i] === '') break;
          if (!/^\d{3}$/.test(summary[i])) fail(line, importWords.t('bai2Parser.invalidSummaryTypeCode'));
          if (i + 1 >= summary.length) fail(line, importWords.t('bai2Parser.incompleteAccountSummaryTypeAmount'));
          if (summary[i + 1]) accountTotal += integer(summary[i + 1], line, 'summary amount');
          if (summary[i + 2] && integer(summary[i + 2], line, 'summary item count') < 0n) fail(line, importWords.t('bai2Parser.summaryItemCountMustBe'));
          i = afterFunds(summary, i + 3, line);
        }
        state = 'account';
        break;
      }
      case '16': {
        if (state !== 'account') fail(line, importWords.t('bai2Parser.transactionOutsideAccount'));
        const type = Number(fields[1]);
        // BAI detail credit types 100–399; debit types 400–699. Never infer direction from text.
        if (!/^\d{3}$/.test(fields[1] ?? '') || type < 100 || type >= 700) fail(line, importWords.t('bai2Parser.unsupportedTransactionTypeCode'));
        const amount = integer(fields[2], line, 'transaction amount');
        if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) fail(line, importWords.t('bai2Parser.transactionAmountMustBeNonnegative'));
        accountTotal += amount;
        const referenceIndex = afterFunds(fields, 3, line);
        const reference = fields[referenceIndex + 1] || fields[referenceIndex];
        const description = fields.slice(referenceIndex + 2).join(',').trim() || `BAI2 Entry ${fields[1]}`;
        const credit = type < 400;
        result.push({ date, amountCents: Number(amount) * (credit ? 1 : -1), description, ...(reference ? { reference } : {}), type: credit ? 'credit' : 'debit' });
        physicalLines?.push(line);
        break;
      }
      case '49':
        if (state !== 'account') fail(line, importWords.t('bai2Parser.unexpectedAccountTrailer'));
        if (integer(fields[1], line, 'account control total') !== accountTotal || integer(fields[2], line, 'account record count') !== BigInt(accountRecords)) fail(line, importWords.t('bai2Parser.accountControlTotalRecordCount'));
        groupTotal += accountTotal;
        state = 'group';
        break;
      case '98':
        if (state !== 'group') fail(line, importWords.t('bai2Parser.unexpectedGroupTrailer'));
        if (integer(fields[1], line, 'group control total') !== groupTotal || integer(fields[2], line, 'account count') !== BigInt(groupAccounts) || integer(fields[3], line, 'group record count') !== BigInt(groupRecords)) fail(line, importWords.t('bai2Parser.groupControlTotalRecordCount'));
        fileTotal += groupTotal;
        state = 'file';
        break;
      case '99':
        if (state !== 'file') fail(line, importWords.t('bai2Parser.unexpectedFileTrailer'));
        if (integer(fields[1], line, 'file control total') !== fileTotal || integer(fields[2], line, 'group count') !== BigInt(groups) || integer(fields[3], line, 'file record count') !== BigInt(fileRecords)) fail(line, importWords.t('bai2Parser.fileControlTotalRecordCount'));
        state = 'done';
        break;
      default: fail(line, importWords.t('bai2Parser.unsupportedRecordCode', { code }));
    }
  }
  if (state !== 'done') fail(physical.length, importWords.t('bai2Parser.incompleteFileExpectedAccountGroup'));
  if (!result.length) fail(1, importWords.t('bai2Parser.noTransactionDetailRecordsFound'));
  return result;
}
