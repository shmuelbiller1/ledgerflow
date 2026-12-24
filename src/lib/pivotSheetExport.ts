/**
 * Labels out (AI #5 batch, 7 Dec): the label pivot as a file, built from the very figures the pivot screen shows
 * (`usePivotSheetModel` in src/components/ledger/PivotSheet.tsx). Those already follow the per-line rule of
 * ARCH-5: a line counts under its own label value, else its entry's, and a line split across values counts each
 * share under its own value. Nothing is recomputed here, so the file matches the screen to the cent.
 */
import { csvMoneyForBook, type CsvValue } from './csvExport';
import { minorToMajor } from './currencyMinorUnits';
import { reportWords } from '../locales/areas/report-words';

/** `own`: without the values under it, so the total row counts each line once */
export interface PivotGroup { total: number; lineCount: number; own?: { total: number; lineCount: number }; items: ReadonlyArray<{ id: string }> }
export interface PivotMatrix {
  rows: readonly string[]; cols: readonly string[];
  cells: Readonly<Record<string, Readonly<Record<string, number>>>>;
  rowTotals: Readonly<Record<string, number>>; colTotals: Readonly<Record<string, number>>;
  allItems: ReadonlyArray<{ id: string }>; grandTotal: number;
}

/** A table whose money cells are minor units of the books' currency; `money` names those columns. */
export interface PivotTable { headers: string[]; rows: Array<Array<string | number>>; money: ReadonlySet<number> }

/** Flat mode: one row per value, as listed on screen (largest first), then the total. */
export function pivotFlatTable(groups: ReadonlyArray<readonly [string, PivotGroup]>, groupName: string, currency: string, display: (key: string) => string): PivotTable {
  const entries = new Set(groups.flatMap(([, group]) => group.items.map(item => item.id)));
  return {
    headers: [groupName, 'Entries', 'Lines', `Amount (${currency})`],
    rows: [
      ...groups.map(([key, group]) => [display(key), group.items.length, group.lineCount, group.total]),
      ['Total', entries.size, groups.reduce((sum, [, group]) => sum + (group.own ?? group).lineCount, 0), groups.reduce((sum, [, group]) => sum + (group.own ?? group).total, 0)],
    ],
    money: new Set([3]),
  };
}

/** Cross-tab mode: the screen's rows and columns, each row's total last, and the column totals as the last row. */
export function pivotMatrixTable(matrix: PivotMatrix, rowName: string, colName: string, currency: string, display: { row: (key: string) => string; col: (key: string) => string }): PivotTable {
  const width = matrix.cols.length + 1;
  return {
    headers: [`${rowName} \\ ${colName} (${currency})`, ...matrix.cols.map(display.col), 'Total'],
    rows: [
      ...matrix.rows.map(row => [display.row(row), ...matrix.cols.map(col => matrix.cells[row]?.[col] ?? 0), matrix.rowTotals[row] ?? 0]),
      ['Total', ...matrix.cols.map(col => matrix.colTotals[col] ?? 0), matrix.grandTotal],
    ],
    money: new Set(Array.from({ length: width }, (_, i) => i + 1)),
  };
}

/** For a CSV file: money as plain decimals in the books' currency (JPY whole, KWD three places). */
export function pivotCsvRows(table: PivotTable, currency: string): CsvValue[][] {
  const money = csvMoneyForBook(currency);
  return table.rows.map(row => row.map((cell, i) => (table.money.has(i) && typeof cell === 'number' ? money(cell) : cell)));
}

/** For a workbook: money as numbers in major units, so the sheet can add them up. */
export function pivotXlsxRows(table: PivotTable, currency: string): Array<Array<string | number>> {
  return table.rows.map(row => row.map((cell, i) => (table.money.has(i) && typeof cell === 'number' ? minorToMajor(cell, currency) : cell)));
}

const PERIOD_NAMES = { get all() { return reportWords.t('pivotSheetExport.allDates'); }, get this_year() { return reportWords.t('pivotSheetExport.year'); }, get last_year() { return reportWords.t('pivotSheetExport.lastYear'); }, get this_quarter() { return reportWords.t('pivotSheetExport.quarter'); }, get this_month() { return reportWords.t('pivotSheetExport.month'); } } as const;

/**
 * The pivot's period in words, for the file's header. An empty custom bound is no bound (the filter then includes
 * everything on that side, future-dated entries too), so it is written as such, never as "today".
 */
export function pivotPeriodLabel(period: keyof typeof PERIOD_NAMES | 'custom', start: string, end: string): string {
  if (period !== 'custom') return PERIOD_NAMES[period];
  return reportWords.t('pivotSheetExport.to', { start: start || reportWords.t('pivotSheetExport.noStartDate'), end: end || reportWords.t('pivotSheetExport.noEndDate') });
}
