import { RowTable } from '../ui/RowTable';
import { useKeptState } from '../../hooks/useKeptState';
import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { customerCohortReport } from '../../lib/customerCohortReport';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { formatCurrency, formatDate } from '../../lib/utils';
import { downloadCsv, csvMoneyForBook } from '../../lib/csvExport';
import ReportTableScroll from './ReportTableScroll';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

export default function CustomerCohortsReportView({ endDate = '' }: { endDate?: string }) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const invoices = useLedgerStore(s => s.invoices);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  // #910 family: cohort invoiced amounts are in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency || openBooksCurrency());
  const { loading } = useLedgerCollections('invoices');
  const [windowMonths, setWindowMonths] = useState(12);
  const [ageMonths, setAgeMonths] = useState(12);
  const [mode, setMode] = useKeptState<'amount' | 'customers' | 'percent'>('report.customer-cohorts.mode', 'amount');
  const valid = validCustomReportPeriod({ startDate: endDate, endDate });
  const partial = Boolean(truncated.invoices || failed.invoices);
  const report = useMemo(() => valid && !loading
    ? customerCohortReport(invoices.filter(invoice => !workspaceId || invoice.workspaceId === workspaceId), endDate, windowMonths, ageMonths, currency || openBooksCurrency())
    : null, [invoices, workspaceId, endDate, windowMonths, ageMonths, currency, valid, loading]);
  const headers = [t('customerCohortsReportView.firstInvoiceMonth'), t('recordNotesReportView.customers'), ...Array.from({ length: ageMonths }, (_, age) => fill(reportText('r.month-0', 'Month {0}'), { 0: String(age) }))];
  const show = (cell: NonNullable<typeof report>['rows'][number]['months'][number]) => {
    if (cell.activeCustomers === null) return '—';
    if (mode === 'customers') return String(cell.activeCustomers);
    if (mode === 'percent') return `${cell.activePercent?.toFixed(1)}%`;
    return formatCurrency(cell.invoicedCents ?? 0, currency);
  };
  const exportRows = () => {
    if (!report || partial) return;
    downloadCsv(`customer_cohorts_${endDate}.csv`, headers, report.rows.map(row =>
      [row.cohort, row.customers, ...row.months.map(cell => cell.activeCustomers === null ? '' : mode === 'customers'
        ? cell.activeCustomers : mode === 'percent' ? cell.activePercent : moneyCell(cell.invoicedCents ?? 0))]));
  };
  return <section aria-label={reportText('r.customer-cohorts', 'Customer cohorts')} className="p-4 space-y-4 min-w-0">
    <h2 className="text-lg font-semibold">{reportText('r.customer-cohorts', 'Customer cohorts')}</h2>
    <p className="text-sm text-[var(--muted)]">{reportText('r.customers-are-grouped-by-the-first-issued-invoic', 'Customers are grouped by the first issued invoice in the available history. Month 0 is that first month; later columns show repeat invoicing by those same customers through')} {formatDate(endDate)}{reportText('r.amounts-are-invoice-totals-including-tax-in-work', '. Amounts are invoice totals including tax in workspace currency, not cash collected. The current month may be incomplete; future months are blank.')}</p>
    <p className="text-sm text-[var(--muted)]">{reportText('r.cohort-selection-uses-the-last', 'Cohort selection uses the last')} {windowMonths} {reportText('r.calendar-months-but-first-invoice-detection-exam', 'calendar months, but first-invoice detection examines all loaded earlier invoices. The main report start date does not change this history-based grouping.')}</p>
    {loading && <p role="status">{reportText('r.loading-invoice-history', 'Loading invoice history…')}</p>}
    {!valid && <p role="alert">{reportText('r.choose-a-valid-report-end-date', 'Choose a valid report end date.')}</p>}
    {partial && <p role="alert">{reportText('r.invoice-history-is-incomplete-or-failed-to-load', 'Invoice history is incomplete or failed to load. Cohort membership and amounts are provisional; CSV export is disabled.')}</p>}
    {report && report.excluded > 0 && <p role="status">{report.excluded} {reportText('r.issued-invoices-with-missing-or-invalid-customer', 'issued invoices with missing or invalid customer, date, or amount were excluded.')}</p>}
    <div data-print-hide className="flex flex-wrap gap-3 items-end">
      <label className="flex flex-col gap-1">{reportText('r.cohort-window', 'Cohort window')}
        <select aria-label={reportText('r.cohort-window', 'Cohort window')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)]" value={windowMonths} onChange={e => setWindowMonths(Number(e.target.value))}>
          <option value={6}>{reportText('r.6-months', '6 months')}</option><option value={12}>{reportText('r.12-months', '12 months')}</option><option value={24}>{reportText('r.24-months', '24 months')}</option><option value={36}>{reportText('r.36-months', '36 months')}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">{reportText('r.months-after-first-invoice', 'Months after first invoice')}
        <select aria-label={reportText('r.months-to-show', 'Months to show')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)]" value={ageMonths} onChange={e => setAgeMonths(Number(e.target.value))}>
          <option value={6}>{reportText('r.6', '6')}</option><option value={12}>{reportText('r.12', '12')}</option><option value={24}>{reportText('r.24', '24')}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">{reportText('r.show', 'Show')}
        <select aria-label={reportText('r.cohort-metric', 'Cohort metric')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)]" value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
          <option value="amount">{reportText('r.amount-invoiced', 'Amount invoiced')}</option><option value="customers">{reportText('r.active-customers', 'Active customers')}</option><option value="percent">{reportText('r.active-customers-2', 'Active customers (%)')}</option>
        </select>
      </label>
      <button type="button" className="min-h-11 border rounded px-3" disabled={!report || partial} onClick={exportRows}>{reportText('r.export-csv', 'Export CSV')}</button>
    </div>
    {report && <ReportTableScroll>
      <RowTable
caption={<>{reportText('r.customer-cohorts-through', 'Customer cohorts through')} {formatDate(endDate)}: {mode === 'amount' ? reportText('r.invoiced-totals', 'invoiced totals') : mode === 'customers' ? reportText('r.active-customers-3', 'active customers') : reportText('r.active-customer-percentage', 'active customer percentage')}</>}
captionClassName={''}
tableClassName={"min-w-full text-sm"}
headRowClassName={''}
bodyClassName={''}
rows={report.rows}
rowKey={row => row.cohort}
rowHeaderClassName={''}
rowClassName={"border-t border-[var(--line)]"}
columns={[
{ header: headers[0], headClassName: "px-3 py-2 text-right whitespace-nowrap", className: "px-3 py-2 text-left", cell: row => (row.cohort) },
{ header: headers[1], headClassName: "px-3 py-2 text-right whitespace-nowrap", className: "px-3 py-2 text-right tabular-nums", cell: row => (row.customers) },
...Array.from({ length: ageMonths }, (_, age) => ({ header: headers[age + 2], headClassName: "px-3 py-2 text-right whitespace-nowrap", className: "px-3 py-2 text-right tabular-nums whitespace-nowrap", cellProps: (row: NonNullable<typeof report>['rows'][number]) => ({ title: row.months[age]?.month }), cell: (row: NonNullable<typeof report>['rows'][number]) => (row.months[age] ? show(row.months[age]) : '') }))
]}
/>
      {!report.rows.length && <p>{reportText('r.no-issued-invoice-customer-cohorts-in-this-windo', 'No issued-invoice customer cohorts in this window.')}</p>}
    </ReportTableScroll>}
  </section>;
}
