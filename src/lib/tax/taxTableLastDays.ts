/**
 * A-295: the last day each dated tax table covers, and the warning when a date is past it. Kept apart from the
 * tables themselves so the server (the assistant's facts for a turn) does not carry every table's text. The days
 * are worked out from the rows by `src/tests/helpers/taxTableCoverage.ts`; the A-295 test fails when a table gains or loses a row
 * and this list was not updated with it.
 */
export type TaxTableFamily = 'us-federal-payroll' | 'us-1099-thresholds' | 'us-mileage' | 'uk-vat' | 'il-self-employment-ni';

/** The last covered day of each family. The English names are on the screen side (StaleTaxTablesNotice), so the server carries only these. */
export const TAX_TABLES: Record<TaxTableFamily, string> = {
  'us-federal-payroll': '2026-12-31',
  'us-1099-thresholds': '2026-12-31',
  'us-mileage': '2026-12-31',
  'uk-vat': '2026-12-31',
  'il-self-employment-ni': '2026-12-31',
};

export interface StaleTaxTable { family: TaxTableFamily; lastDay: string }

/** The table when `date` (YYYY-MM-DD) is after its last covered day; null while the table covers it. */
export function staleTaxTable(family: TaxTableFamily, date: string): StaleTaxTable | null {
  const lastDay = TAX_TABLES[family];
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date > lastDay ? { family, lastDay } : null;
}

/** Every family whose table stops before `date`. */
export function staleTaxTablesOn(date: string): StaleTaxTable[] {
  return (Object.keys(TAX_TABLES) as TaxTableFamily[]).map(f => staleTaxTable(f, date)).filter((s): s is StaleTaxTable => s !== null);
}
