import type { ParsedBankLine } from './mt940Parser';
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';
import { importWords } from '../locales/areas/import-words';

export type QIFDateOrder = 'mdy' | 'dmy';

/** Bank/Cash/CCard QIF only. Dates are chosen explicitly; split categories never create postings. */
export function parseQIFStatement(content: string, dateOrder: QIFDateOrder): ParsedBankLine[] {
  return parseQIFStatementWithLines(content, dateOrder).lines;
}

/** B-5: the same lines, plus the physical line (1-based, the !Type header counted) on which each record starts. */
export function parseQIFStatementWithLines(content: string, dateOrder: QIFDateOrder): { lines: ParsedBankLine[]; physicalLines: number[] } {
  const fail = (line: number, message: string): never => { throw new Error(importWords.t('qifParser.qifLine', { line, message })); };
  if (dateOrder !== 'mdy' && dateOrder !== 'dmy') fail(1, importWords.t('qifParser.chooseMonthDayDayMonth'));
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const result: ParsedBankLine[] = [];
  const physicalLines: number[] = [];
  let header = false;
  let fields = new Map<string, { value: string; line: number }>();
  let start = 1;
  let inRecord = false;
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const text = raw.trim();
    if (!text) continue;
    if (text.startsWith('!')) {
      if (fields.size) fail(line, importWords.t('qifParser.missingRecordTerminator'));
      if (!/^!Type:(Bank|Cash|CCard)$/i.test(text)) fail(line, importWords.t('qifParser.onlyBankCashCcardStatements'));
      if (header) fail(line, importWords.t('qifParser.exportOneAccountPerFile'));
      header = true;
      continue;
    }
    if (!header) fail(line, importWords.t('qifParser.expectedTypeBankTypeCash'));
    if (text === '^') {
      const date = fields.get('D');
      const amount = fields.get('T') ?? fields.get('U');
      if (!date || !amount) fail(start, importWords.t('qifParser.eachTransactionNeedsDateD'));
      const match = date!.value.match(/^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*(?:[/.-]|')\s*(\d{2}|\d{4})$/);
      if (!match) fail(date!.line, importWords.t('qifParser.invalidDateUseNumericMonth'));
      const yearRaw = Number(match![3]);
      const year = match![3].length === 2 ? (yearRaw < 70 ? 2000 : 1900) + yearRaw : yearRaw;
      const month = Number(match![dateOrder === 'mdy' ? 1 : 2]);
      const day = Number(match![dateOrder === 'mdy' ? 2 : 1]);
      const dateISO = bankStatementDate(year, month, day);
      if (!dateISO) fail(date!.line, importWords.t('qifParser.invalidCalendarDateSelectedDate'));
      const parseAmount = (field: { value: string; line: number }) => {
        if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(field.value)) fail(field.line, importWords.t('qifParser.amountMustBeNumberMost'));
        const normalized = field.value.replace(/,/g, '');
        const [whole, fraction = ''] = normalized.replace(/^[+-]/, '').split('.');
        // currency-fixed: QIF writes two decimals; the file names no currency
        const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
        if (!Number.isSafeInteger(cents)) fail(field.line, importWords.t('qifParser.amountExceedsSupportedWholeCent'));
        return normalized.startsWith('-') ? -cents : cents;
      };
      const amountCents = parseAmount(amount!);
      const alternate = fields.get('U');
      if (fields.has('T') && alternate && parseAmount(alternate) !== amountCents) fail(alternate.line, importWords.t('qifParser.tUAmountsDisagree'));
      const description = [fields.get('P')?.value, fields.get('M')?.value].filter(Boolean).join(' - ') || 'QIF Entry';
      const reference = fields.get('N')?.value;
      result.push({ date: dateISO!, amountCents, description, ...(reference ? { reference } : {}), type: amountCents < 0 ? 'debit' : 'credit' });
      physicalLines.push(start);
      fields = new Map();
      inRecord = false;
    } else {
      // The record starts at its first field, kept or ignored (a leading C or L field counts too).
      if (!inRecord) start = line;
      inRecord = true;
      const key = text[0];
      // Split fields describe categories, not extra bank transactions. Ignore them and use T.
      if (!'DTUPMNCLSAE$'.includes(key)) fail(line, importWords.t('qifParser.unsupportedField', { key }));
      if ('DTUPMN'.includes(key)) {
        if (fields.has(key)) fail(line, importWords.t('qifParser.duplicateField', { key }));
        fields.set(key, { value: text.slice(1).trim(), line });
      }
    }
  }
  if (fields.size) fail(start, importWords.t('qifParser.missingRecordTerminator'));
  if (!header || !result.length) fail(1, importWords.t('qifParser.noBankTransactionsFound'));
  return { lines: result, physicalLines };
}
