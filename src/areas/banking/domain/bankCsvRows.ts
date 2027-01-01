/**
 * PREV-6: the "Other CSV" bank statement path (column mapping in StatementImporter), as a pure
 * function. A file is taken whole or refused whole: a row whose date, amount or description
 * cannot be read, or whose cell count differs from the header (a comma inside an unquoted
 * description shifts the amount column), refuses the file with the row numbers, so a statement
 * is never imported with some rows silently left out.
 *
 * Amounts: "1,234.56", "1.234,56", "-12,50" (comma decimal, as in semicolon exports), "(12.50)",
 * "$12.50", "12.50-", read in the statement currency's decimals (CUR-2: 0 for JPY, 3 for KWD). More decimals than the
 * currency has, an amount that could be read two ways, or text, is refused; nothing is rounded.
 * Dates: YYYY-MM-DD (optionally with a time), YYYY/MM/DD, M/D/YYYY, D.M.YYYY and month-name dates
 * such as "Oct 12, 2026"; the date must exist on the calendar.
 */
import { bankStatementDate } from './bankStatementDate';
import { normalizeDateString } from '../../../lib/dateParsing';
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import { importWords } from '../../../locales/areas/import-words';

export interface BankCsvMapping {
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
  payee?: number;
  memo?: number;
  reference?: number;
  skipRows?: number;
}

export interface BankCsvRow {
  date: string;
  description: string;
  /** Minor units of the statement's currency (cents for USD, yen for JPY, fils for KWD) */
  amountCents: number;
  reference?: string;
  _originalDate: string;
}

const MAX_WHOLE_DIGITS = 13;
const LISTED_PROBLEMS = 5;

/**
 * Text read from an upload as UTF-8. A replacement character means the bytes were not UTF-8
 * (a Windows-1252 / Latin-1 "Café" loses its "é"); NUL characters mean UTF-16 ("Unicode text").
 * Either way descriptions would be stored garbled, so the file is refused.
 */
export function assertReadableText(content: string, what = importWords.t('bankCsvRows.file')): void {
  if (content.includes('\u0000')) {
    throw new Error(importWords.t('bankCsvRows.looksLikeUtf16Binary', { what }));
  }
  if (content.includes('\uFFFD')) {
    throw new Error(importWords.t('bankCsvRows.notUtf8TextMay', { what }));
  }
}

/**
 * Bank CSV amount text → integer minor units of a currency with `digits` decimals (CUR-2), or null when it is not an
 * unambiguous amount in that currency. Never rounds: more decimals than the currency has are refused. A number whose
 * separators could mean either thousands or decimals in this currency (in a 3-decimal currency "1,234" is 1234 or
 * 1.234) is refused rather than guessed; a grouped number with a different decimal separator ("1,234.500") is fine.
 */
/** Which character a file uses for decimals, read from its unambiguous amounts; null when the file does not say. */
export type DecimalStyle = 'dot' | 'comma' | null;

/**
 * A file's decimal style from the amounts that show it: "1,234.500" or "12.5" are dot-decimal, "1.234,500" or
 * "12,5" are comma-decimal. A file that shows both, or neither, decides nothing (its ambiguous amounts are refused).
 */
export function bankCsvDecimalStyle(cells: readonly (string | undefined)[]): DecimalStyle {
  let dot = false;
  let comma = false;
  for (const cell of cells) {
    const s = (cell ?? '').replace(/[\s\u00a0\u202f'\u2019()+\-$€£₪¥]/g, '');
    // four or more digits before the separator cannot be a thousands group: "1234.567" is a decimal (Codex on #1124)
    if (/\d,\d{3}\.\d/.test(s) || /\.\d{1,2}$/.test(s) || /\.\d{4,}$/.test(s) || /\d,\d{3},\d{3}/.test(s) || /^\d{4,}\.\d+$/.test(s)) dot = true;
    if (/\d\.\d{3},\d/.test(s) || /,\d{1,2}$/.test(s) || /,\d{4,}$/.test(s) || /\d\.\d{3}\.\d{3}/.test(s) || /^\d{4,},\d+$/.test(s)) comma = true;
  }
  return dot === comma ? null : dot ? 'dot' : 'comma';
}

export function bankCsvAmountMinor(raw: string | undefined, digits: number, style: DecimalStyle = null): number | null {
  if (raw === undefined) return null;
  if (!Number.isInteger(digits) || digits < 0 || digits > 4) return null;
  let s = raw.trim().replace(/[\s\u00a0\u202f'\u2019]/g, '');
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  // one leading currency sign, after an optional sign (a second sign is left in, so the amount is refused)
  s = s.replace(/^([+-]?)[$€£₪¥]/, '$1');
  s = s.replace(/^([+-]?\d[\d.,]*)[$€£₪¥]$/, '$1');
  if (s.endsWith('-') && !s.startsWith('-')) { negative = !negative; s = s.slice(0, -1); }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  // the decimals this currency allows: none for yen, 1..digits otherwise
  const dec = digits === 0 ? '(?!)' : `\\d{1,${digits}}`;
  let whole: string;
  let fraction: string;
  let m: RegExpMatchArray | null;
  // "1.234" / "1,234" in a three-decimal currency: 1234 or 1.234? Only the file's own style can say (Codex on #1124:
  // a European-style file's "1.234" must never import 1,000 times too small); with no style it is refused.
  // also four-decimal currencies (CLF, UYW), where three decimals are allowed too (Codex on #1124)
  if (digits >= 3 && (m = s.match(/^(\d{1,3})([.,])(\d{3})$/))) {
    if (!style) return null;
    const isDecimal = (m[2] === '.') === (style === 'dot');
    [whole, fraction] = isDecimal ? [m[1], m[3]] : [m[1] + m[3], ''];
  }
  else if ((m = s.match(new RegExp(`^(\\d+)(?:\\.(${dec}))?$`)))) [, whole, fraction = ''] = m;
  else if ((m = s.match(new RegExp(`^(\\d{1,3}(?:,\\d{3})+)(?:\\.(${dec}))?$`)))) {
    whole = m[1].replace(/,/g, ''); fraction = m[2] || '';
  }
  else if ((m = s.match(new RegExp(`^(\\d+),(${dec})$`)))) [, whole, fraction] = m;
  else if ((m = s.match(new RegExp(`^(\\d{1,3}(?:\\.\\d{3})+),(${dec})$`)))) { whole = m[1].replace(/\./g, ''); fraction = m[2]; }
  else return null;
  whole = whole.replace(/^0+(?=\d)/, '');
  if (whole.length > MAX_WHOLE_DIGITS) return null;
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0') || '0');
  if (!Number.isSafeInteger(minor)) return null;
  return negative && minor !== 0 ? -minor : minor;
}

/** The same for a two-decimal currency (kept for callers that only ever read two-decimal amounts). */
export function bankCsvAmountCents(raw: string | undefined): number | null {
  return bankCsvAmountMinor(raw, 2);
}

/** Bank CSV date text → YYYY-MM-DD, or '' when it is not a real calendar date. */
export function bankCsvDate(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) return bankStatementDate(Number(m[1]), Number(m[2]), Number(m[3])) ?? '';
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return bankStatementDate(Number(m[3]), Number(m[2]), Number(m[1])) ?? '';
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (!m && !(/\p{L}{3}/u.test(s) && /\b\d{4}\b/.test(s))) return '';
  const normalized = normalizeDateString(s);
  const iso = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return iso ? bankStatementDate(Number(iso[1]), Number(iso[2]), Number(iso[3])) ?? '' : '';
}

/**
 * Mapped CSV rows → statement lines, all of them or an Error naming the rows that cannot be
 * read. `rows` is the parsed file including any header rows (mapping.skipRows, default 1).
 */
export function mapBankCsvRows(rows: readonly (readonly string[])[], mapping: BankCsvMapping, currency: string): BankCsvRow[] {
  // CUR-2: amounts are read in the statement's currency (its decimals), never as fixed cents
  if (!currency || !/^[A-Za-z]{3}$/.test(currency.trim())) throw new Error(importWords.t('bankCsvRows.booksHaveNoCurrencySet'));
  const digits = currencyDigits(currency);
  const amountColumns = mapping.amount >= 0 ? [mapping.amount] : [mapping.debit, mapping.credit];
  const style = bankCsvDecimalStyle(rows.slice(Math.max(0, Math.trunc(mapping.skipRows ?? 1))).flatMap(row => amountColumns.map(c => row[c])));
  const amount = (text: string | undefined) => bankCsvAmountMinor(text, digits, style);
  const skip = Math.max(0, Math.trunc(mapping.skipRows ?? 1));
  const hasAmount = mapping.amount >= 0;
  const hasDebitCredit = mapping.debit >= 0 && mapping.credit >= 0;
  if (mapping.date < 0 || mapping.description < 0 || (!hasAmount && !hasDebitCredit)) {
    throw new Error(importWords.t('bankCsvRows.pleaseMapDateDescriptionEither'));
  }
  const data = rows.slice(skip);
  if (!data.length) throw new Error(importWords.t('bankCsvRows.fileHasNoTransactionRows'));
  const width = (rows[skip - 1] ?? rows[0]).length;
  const problems: string[] = [];
  const result: BankCsvRow[] = [];
  data.forEach((row, index) => {
    const rowNumber = skip + index + 1;
    const extra = row.slice(width).some(cell => cell.trim() !== '');
    if (extra) {
      problems.push(importWords.t('bankCsvRows.rowHasCellsButHeader', { rowNumber, count: row.length, width }));
      return;
    }
    const cell = (column: number | undefined) => (column !== undefined && column >= 0 ? row[column] : undefined);
    let amountCents: number | null;
    if (hasAmount) {
      amountCents = amount(cell(mapping.amount));
    } else {
      const debitCell = cell(mapping.debit)?.trim() ?? '';
      const creditCell = cell(mapping.credit)?.trim() ?? '';
      const debit = debitCell ? amount(debitCell) : 0;
      const credit = creditCell ? amount(creditCell) : 0;
      // A debit column holds the money going out, whether the bank writes it as 12.50 or -12.50.
      amountCents = (!debitCell && !creditCell) || debit === null || credit === null ? null : credit - Math.abs(debit);
    }
    const rawDate = cell(mapping.date) ?? '';
    const date = bankCsvDate(rawDate);
    const description = [cell(mapping.description), cell(mapping.payee), cell(mapping.memo)]
      .map(part => part?.trim() ?? '').filter(Boolean).join(' - ');
    const issues = [
      !date && (rawDate.trim() ? importWords.t('bankCsvRows.dateNotRealDate', { rawDate: rawDate.trim().slice(0, 30) }) : importWords.t('bankCsvRows.dateEmpty')),
      amountCents === null && (digits === 0 ? importWords.t('bankCsvRows.amountEmptyNotNumberHas', { currency: currency.toUpperCase() }) : importWords.t('bankCsvRows.amountEmptyNotNumberMost', { digits })),
      !description && importWords.t('bankCsvRows.descriptionEmpty'),
    ].filter(Boolean);
    if (issues.length || amountCents === null) {
      problems.push(importWords.t('bankCsvRows.row', { rowNumber, issues: issues.join(', ') }));
      return;
    }
    const reference = cell(mapping.reference)?.trim();
    result.push({ date, description, amountCents, ...(reference ? { reference } : {}), _originalDate: rawDate });
  });
  if (problems.length) {
    const shown = problems.slice(0, LISTED_PROBLEMS).join('; ');
    const more = problems.length > LISTED_PROBLEMS ? importWords.t('bankCsvRows.more', { count: problems.length - LISTED_PROBLEMS }) : '';
    throw new Error(importWords.t('bankCsvRows.rowSCannotBeRead', { count: problems.length, shown, more }));
  }
  return result;
}
