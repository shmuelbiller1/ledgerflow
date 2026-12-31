/**
 * A-295: the warning a screen shows when its date is past the last row of a dated tax table. The screen then
 * shows no figures for that date (it does not reuse the last row); this says why and what to do.
 */
import { staleTaxTable, type TaxTableFamily } from '../../areas/tax/domain/tax/taxTableLastDays';
import { fill, useReportText } from '../reporting/useReportText';
import { formatDate } from '../../lib/utils';
import { commonWords } from '../../locales/areas/common';

/** The English sentence (translated through the report text table); kept out of the server bundle. */
const NAMES: Record<TaxTableFamily, string> = {
  get 'us-federal-payroll'() { return commonWords.t('staleTaxTablesNotice.usFederalPayrollTables'); },
  get 'us-1099-thresholds'() { return commonWords.t('staleTaxTablesNotice.1099ReportingThresholds'); },
  get 'us-mileage'() { return commonWords.t('staleTaxTablesNotice.usStandardMileageRates'); },
  get 'uk-vat'() { return commonWords.t('staleTaxTablesNotice.ukVatRates'); },
  get 'il-self-employment-ni'() { return commonWords.t('staleTaxTablesNotice.israelSelfEmployedNationalInsurance'); },
};
const STALE_TAX_TABLES_TEXT = () => commonWords.t('staleTaxTablesNotice.theseTaxTablesNeedUpdating');

export function StaleTaxTablesNotice({ family, date }: { family: TaxTableFamily; date: string }) {
  const reportText = useReportText();
  const stale = staleTaxTable(family, date);
  if (!stale) return null;
  return (
    <p role="status" className="rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/5 px-4 py-3 text-sm" data-testid="stale-tax-tables">
      {fill(reportText('r.tax-tables-need-updating', STALE_TAX_TABLES_TEXT()), { name: reportText(`r.table-${family}`, NAMES[family]), lastDay: formatDate(stale.lastDay), date: formatDate(date) })}
    </p>
  );
}
