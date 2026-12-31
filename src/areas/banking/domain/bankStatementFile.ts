/**
 * A bank statement handed in as a CSV or Excel table: header columns are found by their usual names, then the same
 * reader as the "Other CSV" bank import reads every row (all rows or an error naming the rows that could not be read).
 */
import { mapBankCsvRows, type BankCsvMapping, type BankCsvRow } from './bankCsvRows';

const match = (headers: string[], patterns: RegExp[], exclude: RegExp[] = []): number => {
  let best = -1, bestScore = -1;
  headers.forEach((header, index) => {
    const lower = header.toLowerCase().trim();
    if (exclude.some(pattern => pattern.test(lower))) return;
    for (let i = 0; i < patterns.length; i++) {
      if (!patterns[i].test(lower)) continue;
      const score = 100 - i * 10;
      if (score > bestScore) { bestScore = score; best = index; }
    }
  });
  return best;
};

/** The column map for a table whose first row is the header. Null when date, description or amount is missing. */
export function statementColumns(header: readonly string[]): BankCsvMapping | null {
  const headers = header.map(cell => String(cell ?? ''));
  const date = match(headers, [/^date$/i, /^trans(action)?[_\s]?date$/i, /^posted[_\s]?date$/i, /date/i]);
  const description = match(headers, [/^description$/i, /^memo$/i, /^payee$/i, /^narrative$/i, /^details$/i, /desc/i, /name/i]);
  const debit = match(headers, [/^debit$/i, /^withdrawal$/i, /^outflow$/i, /^charge$/i, /^debit[_\s]?amount$/i], [/balance/i]);
  const credit = match(headers, [/^credit$/i, /^deposit$/i, /^inflow$/i, /^payment$/i, /^credit[_\s]?amount$/i], [/balance/i]);
  const amount = match(headers, [/^amount$/i, /^total$/i, /^net$/i, /^sum$/i, /amount/i], [/balance/i, /account[_\s]?num/i, /debit/i, /credit/i]);
  if (date < 0 || description < 0) return null;
  if (amount >= 0) return { date, description, amount, debit: -1, credit: -1, skipRows: 1 };
  if (debit >= 0 && credit >= 0) return { date, description, amount: -1, debit, credit, skipRows: 1 };
  return null;
}

/** Rows of a table (a header row first) to statement lines in the statement currency. All rows or an Error. */
export const MAX_STATEMENT_ROWS = 20_000;

export function parseStatementRows(rows: readonly (readonly unknown[])[], currency: string): BankCsvRow[] {
  if (rows.length > MAX_STATEMENT_ROWS + 1) throw new Error('The bank statement has too many rows to import.');
  const table = rows.map(row => row.map(cell => String(cell ?? '').trim())).filter(row => row.some(cell => cell !== ''));
  if (table.length === 0) throw new Error('The bank statement file is empty.');
  const mapping = statementColumns(table[0]);
  if (!mapping) {
    throw new Error('The bank statement needs columns for date, description and amount (or debit and credit). Check that the first row holds the column names.');
  }
  const data = table.slice(1).filter(row => row.some(cell => cell !== ''));
  if (data.length === 0) throw new Error('The bank statement file has no transaction rows.');
  return mapBankCsvRows([table[0], ...data], mapping, currency);
}
