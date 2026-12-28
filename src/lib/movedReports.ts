/** Reports saved by another program (P2-6): the file itself, the day written on it, and dates as people write them. */
import { parseCsvChecked } from './csv';
import { parseExcelToRows } from './excelExport';
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';

/** A sum Excel worked out can be stored as 1234.5600000000001; its own 15 digits are the amount it shows. */
const cellText = (cell: unknown): string => {
  if (cell === null || cell === undefined) return '';
  return typeof cell === 'number' ? String(Number(cell.toPrecision(15))) : String(cell).trim();
};

/** The rows of a report another program saved, as CSV or Excel. */
export async function readReportFile(file: File): Promise<string[][]> {
  return file.name.toLowerCase().endsWith('.xlsx')
    ? (await parseExcelToRows(await file.arrayBuffer())).map(row => Array.from(row, cellText))
    : parseCsvChecked(await file.text());
}

export const REPORT_FILES = '.csv,.xlsx,text/csv';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDay(year: string, month: string, day: string): string {
  const at = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  return bankStatementDate(Number(year), at || Number(month), Number(day)) ?? '';
}

/** A day with the month in letters, or year first: "Dec 31, 2025", "31 December 2025", "2025-12-31". Empty when it is not one. */
export function writtenDay(text: string): string {
  const said = text.trim().replace(/\s+/g, ' ');
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(said);
  if (iso) return isoDay(iso[1], iso[2], iso[3]);
  const monthFirst = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})/i.exec(said);
  if (monthFirst) return isoDay(monthFirst[3], monthFirst[1], monthFirst[2]);
  const dayFirst = /^(\d{1,2}) ([a-z]{3,9})\.?,? (\d{4})/i.exec(said);
  return dayFirst ? isoDay(dayFirst[3], dayFirst[2], dayFirst[1]) : '';
}

/**
 * "As of December 31, 2025" (QuickBooks) or "As at 31 December 2025" (Xero) above the table.
 * 03/04/2025 is left to the person: it is another day in another country.
 */
export function trialBalanceDay(rows: string[][]): string {
  for (const row of rows.slice(0, 12)) {
    const day = writtenDay(/\bas (?:of|at):? (.{6,24})/i.exec(row.join(' ').replace(/\s+/g, ' '))?.[1] ?? '');
    if (day) return day;
  }
  return '';
}
