/**
 * A-295: how far each dated tax table reaches, worked out from its rows (the warning itself is in taxTableLastDays.ts). A table asked for a
 * date after its last row must say "these tax tables need updating" (on the screen and in the assistant),
 * not quietly reuse its last row.
 *
 * A row with `validTo` covers up to that day. A row left open (in force "until changed") covers up to the end
 * of the year in which it was last checked against its source (or the year it starts, if later): past that, no
 * one has looked whether the authority published new figures, so the figures are not known to be current.
 * Pure: no screen, no I/O.
 */
import { US_FICA_FUTA_HISTORY, US_FEDERAL_WITHHOLDING_ANNUAL } from '../../lib/tax/usFederalPayroll';
import { US_STATE_WITHHOLDING_TABLES } from '../../lib/tax/usStatePayrollWithholding';
import { US_SUTA_RATES } from '../../lib/tax/usStateUnemployment';
import { US_1099_THRESHOLDS } from '../../lib/tax/us1099Thresholds';
import { US_MILEAGE_RATES } from '../../lib/tax/usMileageRates';
import { UK_VAT_RATES } from '../../lib/tax/ukVat';
import { IL_SELF_EMPLOYMENT_NI_ROWS } from '../../lib/tax/ilSelfEmploymentNationalInsurance';
import type { TaxTableFamily } from '../../lib/tax/taxTableLastDays';

interface DatedRow { validFrom: string; validTo?: string; checked?: string; source?: unknown }

const yearEnd = (day: string) => `${day.slice(0, 4)}-12-31`;

/** The last day a set of dated rows covers (see the file note for open rows). */
export function lastCoveredDay(rows: readonly DatedRow[]): string {
  let last = '';
  for (const row of rows) {
    const retrieved = row.source && typeof row.source === 'object' ? (row.source as { retrieved?: unknown }).retrieved : undefined;
    const checked = row.checked || (typeof retrieved === 'string' ? retrieved : '') || row.validFrom;
    const end = row.validTo || yearEnd(checked > row.validFrom ? checked : row.validFrom);
    if (end > last) last = end;
  }
  return last;
}

const ROWS: Record<Exclude<TaxTableFamily, 'us-federal-payroll'>, readonly DatedRow[]> = {
  'us-1099-thresholds': US_1099_THRESHOLDS,
  'us-mileage': US_MILEAGE_RATES,
  'uk-vat': UK_VAT_RATES,
  'il-self-employment-ni': IL_SELF_EMPLOYMENT_NI_ROWS,
};

/** The last day each family's table covers, worked out from its rows (`TAX_TABLES` in taxTableLastDays.ts must agree). */
export function taxTableLastDay(family: TaxTableFamily): string {
  if (family === 'us-federal-payroll') {
    // federal withholding, FICA/FUTA, state withholding (A-293) and SUTA (A-294) must all cover the day
    const ends = [
      lastCoveredDay(US_FICA_FUTA_HISTORY),
      lastCoveredDay(US_FEDERAL_WITHHOLDING_ANNUAL),
      lastCoveredDay(US_STATE_WITHHOLDING_TABLES),
      lastCoveredDay(US_SUTA_RATES),
    ];
    return ends.reduce((min, cur) => (cur < min ? cur : min));
  }
  return lastCoveredDay(ROWS[family]);
}
