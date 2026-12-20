/**
 * A-295: the warning a screen shows when its date is past the last row of a dated tax table. The screen then
 * shows no figures for that date (it does not reuse the last row); this says why and what to do.
 */
import { staleTaxTable, type TaxTableFamily } from '../../lib/tax/taxTableLastDays';
import { fill, useReportText } from '../reporting/useReportText';

/** The English sentence (translated through the report text table); kept out of the server bundle. */
const NAMES: Record<TaxTableFamily, string> = {
  'us-federal-payroll': 'US federal payroll tables',
  'us-1099-thresholds': '1099 reporting thresholds',
  'us-mileage': 'US standard mileage rates',
  'uk-vat': 'UK VAT rates',
  'il-self-employment-ni': 'Israel self-employed National Insurance rates',
};
const STALE_TAX_TABLES_TEXT = 'These tax tables need updating: the {name} have rows up to {lastDay}, and {date} is after that. Figures for that date are not shown, rather than reusing the last row.';

export function StaleTaxTablesNotice({ family, date }: { family: TaxTableFamily; date: string }) {
  const reportText = useReportText();
  const stale = staleTaxTable(family, date);
  if (!stale) return null;
  return (
    <p role="status" className="rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/5 px-4 py-3 text-sm" data-testid="stale-tax-tables">
      {fill(reportText('r.tax-tables-need-updating', STALE_TAX_TABLES_TEXT), { name: reportText(`r.table-${family}`, NAMES[family]), lastDay: stale.lastDay, date })}
    </p>
  );
}
