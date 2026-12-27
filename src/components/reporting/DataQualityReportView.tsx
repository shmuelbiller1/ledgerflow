import { useReportDates } from './useReportDates';
import { useKeptState } from '../../hooks/useKeptState';
import { RowTable } from '../ui/RowTable';
import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import {
  DATA_QUALITY_CSV_HEADERS,
  dataQualityCsvRows,
  evaluateDataQuality,
  type DataQualityReport,
} from '../../lib/dataQualityChecks';
import { formatCurrency, workspaceYearMonth } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import ReportTableScroll from './ReportTableScroll';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: 'SKU' } as const;

type FilterScope = 'all' | 'labels' | 'filings' | 'items';

const controlClass = 'min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]';

/**
 * A-194 / A-196 / A-197: unified Data Quality report covering required-label gaps on posted entries,
 * customers/vendors missing tax IDs or addresses needed for active filings, and catalogue items missing
 * unit cost or selling price. Read-only; tax IDs are always masked and never sent anywhere.
 */
export default function DataQualityReportView() {
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const inventory = useLedgerStore(s => s.inventory);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const { loading } = useLedgerCollections('customers', 'vendors', 'invoices', 'bills', 'payments', 'inventory');

  const defaultYear = workspaceYearMonth().year;
  const [taxYear, setTaxYear] = useState<number>(defaultYear);
  const [scope, setScope] = useKeptState<FilterScope>('report.data-quality.scope', 'all');
  const [search, setSearch] = useState('');

  // the book's own currency; '' when it names none, so the checks that need a currency say they could not run
  const homeCurrency = workspace?.currency || '';
  const workspaceCountry = workspace?.taxProfiles?.books?.place?.country;

  const report = useMemo(() => evaluateDataQuality({
    transactions: transactions || [],
    accounts: accounts || [],
    dimensions: workspace?.dimensions,
    customers: customers || [],
    vendors: vendors || [],
    invoices: invoices || [],
    bills: bills || [],
    payments: payments || [],
    inventory: inventory || [],
    taxYear,
    homeCurrency,
    workspaceCountry,
  }), [transactions, accounts, workspace?.dimensions, customers, vendors, invoices, bills, payments, inventory, taxYear, homeCurrency, workspaceCountry]);

  const partial = Boolean(
    truncated.customers || truncated.vendors || truncated.invoices || truncated.bills || truncated.payments || truncated.inventory ||
    failed.customers || failed.vendors || failed.invoices || failed.bills || failed.payments || failed.inventory,
  );

  return (
    <DataQualityReportPanel
      report={report}
      taxYear={taxYear}
      onTaxYearChange={setTaxYear}
      scope={scope}
      onScopeChange={setScope}
      search={search}
      onSearchChange={setSearch}
      loading={loading}
      partial={partial}
    />
  );
}

export function DataQualityReportPanel({
  report,
  taxYear,
  onTaxYearChange,
  scope,
  onScopeChange,
  search,
  onSearchChange,
  loading = false,
  partial = false,
}: {
  report: DataQualityReport;
  taxYear: number;
  onTaxYearChange: (year: number) => void;
  scope: FilterScope;
  onScopeChange: (scope: FilterScope) => void;
  search: string;
  onSearchChange: (q: string) => void;
  loading?: boolean;
  partial?: boolean;
}) {
  const t = useArea(reportingWords);
  const dates = useReportDates();
  const reportText = useReportText();
  const openRecord = useUIStore(s => s.openRecord);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const needle = search.trim().toLowerCase();

  const labelRows = useMemo(() => report.missingLabelEntries.filter(r =>
    !needle || r.description.toLowerCase().includes(needle) || r.summary.toLowerCase().includes(needle) || r.date.includes(needle),
  ), [report.missingLabelEntries, needle]);

  const filingRows = useMemo(() => report.missingFilingParties.filter(r =>
    !needle || r.name.toLowerCase().includes(needle) || r.country.toLowerCase().includes(needle) || r.filingReasons.some(x => x.toLowerCase().includes(needle)),
  ), [report.missingFilingParties, needle]);

  const itemRows = useMemo(() => report.missingItemPricing.filter(r =>
    !needle || r.name.toLowerCase().includes(needle) || r.sku.toLowerCase().includes(needle) || r.reason.toLowerCase().includes(needle),
  ), [report.missingItemPricing, needle]);

  const totalCount = report.missingLabelEntries.length + report.missingFilingParties.length + report.missingItemPricing.length;
  const filteredReport: DataQualityReport = useMemo(() => ({
    ...report,
    missingLabelEntries: scope === 'all' || scope === 'labels' ? labelRows : [],
    missingFilingParties: scope === 'all' || scope === 'filings' ? filingRows : [],
    missingItemPricing: scope === 'all' || scope === 'items' ? itemRows : [],
  }), [report, scope, labelRows, filingRows, itemRows]);

  const filteredTotal =
    filteredReport.missingLabelEntries.length +
    filteredReport.missingFilingParties.length +
    filteredReport.missingItemPricing.length;

  return (
    <section aria-label={reportText('r.data-quality-checks', 'Data quality checks')} className="p-4 space-y-6 min-w-0 text-[var(--text)]">
      <div className="space-y-1">
        <h2 className="text-xl font-bold">{reportText('r.data-quality-checks', 'Data quality checks')}</h2>
        <p className="text-sm text-[var(--muted)]">
          {reportText('r.checks-posted-entries-missing-required-labels-ac', 'Checks posted entries missing required labels, active customers and suppliers missing a tax ID or postal address needed for')} {report.taxYear} {reportText('r.filings-and-catalogue-items-missing-unit-cost-or', 'filings, and catalogue items missing unit cost or selling price. Read-only check: recorded tax IDs are shown masked only, never verified against a tax authority, and nothing here alters your books.')}
        </p>
      </div>

      {loading && <p role="status" className="text-sm">{reportText('r.loading-workspace-records', 'Loading workspace records…')}</p>}
      {partial && (
        <p role="alert" className="text-sm text-[var(--brass-text)]">
          {reportText('r.one-or-more-loaded-collections-are-capped-or-inc', 'One or more loaded collections are capped or incomplete. Findings and CSV exports are provisional until all records load.')}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="status">
        <div className="p-3 rounded-lg border border-[var(--line)] bg-[var(--surface)]">
          <p className="text-xs text-[var(--muted)]">{reportText('r.entries-missing-required-labels', 'Entries missing required labels')}</p>
          <p className="text-2xl font-bold tabular-nums">{report.missingLabelEntries.length}</p>
          <p className="text-xs text-[var(--muted)]">{report.activeLabelRules.length} {reportText('r.active-label-rule-s', 'active label rule(s)')}</p>
        </div>
        <div className="p-3 rounded-lg border border-[var(--line)] bg-[var(--surface)]">
          <p className="text-xs text-[var(--muted)]">{reportText('r.contacts-missing-filing-details', 'Contacts missing filing details')}</p>
          <p className="text-2xl font-bold tabular-nums">{report.missingFilingParties.length}</p>
          <p className="text-xs text-[var(--muted)]">{reportText('r.tax-year', 'Tax year')} {report.taxYear}</p>
        </div>
        <div className="p-3 rounded-lg border border-[var(--line)] bg-[var(--surface)]">
          <p className="text-xs text-[var(--muted)]">{reportText('r.items-missing-cost-or-price', 'Items missing cost or price')}</p>
          <p className="text-2xl font-bold tabular-nums">{report.missingItemPricing.length}</p>
          <p className="text-xs text-[var(--muted)]">{reportText('r.bundles-excluded-services-price-only', 'Bundles excluded; services price-only')}</p>
        </div>
      </div>

      {report.skippedChecks.length > 0 && (
        <div className="p-3 rounded-lg border border-[var(--warning-line,var(--line))] bg-[var(--surface)]" role="status">
          {report.skippedChecks.map(row => (
            <p key={row.check} className="text-sm">{reportText('r.check-not-run', 'Not checked')}: <strong>{row.check}</strong> — {serverAnswer(row.reason)}</p>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.check-group', 'Check group')}
          <select aria-label={reportText('r.check-group', 'Check group')} className={['input-field', controlClass].filter(Boolean).join(' ')} value={scope} onChange={e => onScopeChange(e.target.value as FilterScope)}>
            <option value="all">{reportText('r.all-checks', 'All checks (')}{totalCount})</option>
            <option value="labels">{reportText('r.entries-missing-required-labels-2', 'Entries missing required labels (')}{report.missingLabelEntries.length})</option>
            <option value="filings">{reportText('r.contacts-missing-tax-id-or-address', 'Contacts missing tax ID or address (')}{report.missingFilingParties.length})</option>
            <option value="items">{reportText('r.items-missing-cost-or-price-2', 'Items missing cost or price (')}{report.missingItemPricing.length})</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.filing-year', 'Filing year')}
          <input
            aria-label={reportText('r.filing-year', 'Filing year')}
            type="number"
            min={2020}
            max={2099}
            className={['input-field', controlClass].filter(Boolean).join(' ')}
            value={taxYear}
            onChange={e => {
              const y = Number(e.target.value);
              if (Number.isInteger(y) && y >= 2020 && y <= 2099) onTaxYearChange(y);
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.filter-findings', 'Filter findings')}
          <input
            aria-label={reportText('r.filter-findings', 'Filter findings')}
            type="search"
            placeholder={reportText('r.name-account-sku', 'Name, account, SKU…')}
            className={['input-field', controlClass].filter(Boolean).join(' ')}
            value={search}
            onChange={e => onSearchChange(e.target.value)}
          />
        </label>

        <button
          type="button"
          className="min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium disabled:opacity-50"
          disabled={loading || partial || filteredTotal === 0}
          onClick={() => downloadCsv(`data-quality-${report.taxYear}`, DATA_QUALITY_CSV_HEADERS, dataQualityCsvRows(filteredReport))}
        >
          {reportText('r.export-csv', 'Export CSV')}
        </button>
      </div>

      {(scope === 'all' || scope === 'labels') && (
        <div className="space-y-2">
          <h3 className="font-semibold text-sm">{reportText('r.entries-missing-required-labels-2', 'Entries missing required labels (')}{labelRows.length})</h3>
          {report.activeLabelRules.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">
              {reportText('r.no-required-label-rules-are-configured-yet-mark', 'No required-label rules are configured yet. Mark a label required on account types under Settings → Labels.')}
            </p>
          ) : labelRows.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">{reportText('r.every-posted-entry-meets-all-active-required-lab', 'Every posted entry meets all active required-label rules.')}</p>
          ) : (
            <ReportTableScroll nameFromCaption allowDisplayedExport={!partial && !loading}>
              <RowTable
                caption={reportText('r.posted-entries-missing-required-labels', 'Posted entries missing required labels')}
                captionClassName="sr-only"
                tableClassName="w-full text-sm"
                headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
                bodyClassName=""
                rowClassName="border-b border-[var(--line)]/50"
                rows={labelRows}
                rowKey={(row) => row.transactionId}
                columns={[
                  { header: reportText('r.date-2', 'Date'), headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 tabular-nums whitespace-nowrap', cell: (row) => dates.dateText(row.date) },
                  {
                    header: reportText('r.entry', 'Entry'),
                    headClassName: 'text-left py-2 px-2',
                    rowHeader: true,
                    className: 'text-left font-normal py-2 px-2',
                    cell: (row) => <bdi>{row.description}</bdi>,
                  },
                  {
                    header: reportText('r.missing-label-and-account', 'Missing label and account'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => <bdi>{row.summary}</bdi>,
                  },
                  {
                    header: reportText('r.rule-kind', 'Rule kind'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) =>
                      row.severity === 'medium' ? reportText('r.refuses-save-when-missing', 'Refuses save when missing') : reportText('r.warns-when-missing', 'Warns when missing'),
                  },
                  {
                    header: reportText('r.amount', 'Amount'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 tabular-nums whitespace-nowrap',
                    cell: (row) => formatCurrency(row.totalAmountCents, row.currency),
                  },
                  {
                    header: reportText('r.action', 'Action'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (
                      <button type="button" className="min-h-11 px-3 underline text-left" onClick={() => openRecord(row.record)}>
                        {reportText('r.open-entry', 'Open entry')}
                      </button>
                    ),
                  },
                ]}
              />
            </ReportTableScroll>
          )}
        </div>
      )}

      {(scope === 'all' || scope === 'filings') && (
        <div className="space-y-2">
          <h3 className="font-semibold text-sm">{reportText('r.customers-and-vendors-missing-filing-tax-ids-or', 'Customers and vendors missing filing tax IDs or addresses (')}{filingRows.length})</h3>
          {filingRows.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">{reportText('r.no-active', 'No active')} {report.taxYear} {reportText('r.customer-or-supplier-filing-details-are-missing', 'customer or supplier filing details are missing.')}</p>
          ) : (
            <ReportTableScroll nameFromCaption allowDisplayedExport={!partial && !loading}>
              <RowTable
                caption={reportText('r.customers-and-vendors-missing-tax-ids-or-postal', 'Customers and vendors missing tax IDs or postal addresses needed for filings')}
                captionClassName="sr-only"
                tableClassName="w-full text-sm"
                headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
                bodyClassName=""
                rowClassName="border-b border-[var(--line)]/50 align-top"
                rows={filingRows}
                rowKey={(row) => row.id}
                columns={[
                  {
                    header: reportText('r.contact', 'Contact'),
                    headClassName: 'text-left py-2 px-2', className: 'text-left font-normal py-2 px-2',
                    cell: (row) => <bdi>{row.name}</bdi>,
                  },
                  {
                    header: reportText('r.kind', 'Kind'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (row.kind === 'vendor' ? reportText('r.vendor', 'Vendor') : reportText('r.customer', 'Customer')),
                  },
                  { header: reportText('r.country', 'Country'), headClassName: 'text-left py-2 px-2', className: 'py-2 px-2', cell: (row) => row.country },
                  {
                    header: reportText('r.tax-id-masked', 'Tax ID (masked)'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 font-mono',
                    cell: (row) => row.maskedTaxId,
                  },
                  {
                    header: reportText('r.address', 'Address'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (row.hasAddress ? reportText('r.recorded-2', 'Recorded') : reportText('r.missing', 'Missing')),
                  },
                  {
                    header: reportText('r.missing', 'Missing'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => row.missingFields.map((f) => (f === 'taxId' ? t('dataQualityReportView.taxId') : t('dataQualityReportView.address'))).join(', '),
                  },
                  { header: reportText('r.why-needed', 'Why needed'), headClassName: 'text-left py-2 px-2', className: 'py-2 px-2', cell: (row) => row.filingReasons.join('; ') },
                  {
                    header: reportText('r.activity', 'Activity'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 tabular-nums whitespace-nowrap',
                    cell: (row) => formatCurrency(row.activityAmountCents, row.currency),
                  },
                  {
                    header: reportText('r.action', 'Action'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (
                      <button
                        type="button"
                        className="min-h-11 px-3 underline text-left"
                        onClick={() => (row.record ? openRecord(row.record) : setActiveTab(row.kind === 'vendor' ? 'purchases' : 'sales'))}
                      >
                        {reportText('r.open', 'Open')}
                      </button>
                    ),
                  },
                ]}
              />
            </ReportTableScroll>
          )}
        </div>
      )}

      {(scope === 'all' || scope === 'items') && (
        <div className="space-y-2">
          <h3 className="font-semibold text-sm">{reportText('r.items-missing-unit-cost-or-selling-price', 'Items missing unit cost or selling price (')}{itemRows.length})</h3>
          {itemRows.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">{reportText('r.every-active-stock-and-service-item-has-its-expe', 'Every active stock and service item has its expected pricing recorded.')}</p>
          ) : (
            <ReportTableScroll nameFromCaption allowDisplayedExport={!partial && !loading}>
              <RowTable
                caption={reportText('r.catalogue-items-missing-unit-cost-or-selling-pri', 'Catalogue items missing unit cost or selling price')}
                captionClassName="sr-only"
                tableClassName="w-full text-sm"
                headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
                bodyClassName=""
                rowClassName="border-b border-[var(--line)]/50 align-top"
                rows={itemRows}
                rowKey={(row) => row.itemId}
                columns={[
                  {
                    header: reportText('r.item', 'Item'),
                    headClassName: 'text-left py-2 px-2', className: 'text-left font-normal py-2 px-2',
                    cell: (row) => <bdi>{row.name}</bdi>,
                  },
                  { header: CODE_NAMES.c0, headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 font-mono', cell: (row) => row.sku || '—' },
                  {
                    header: reportText('r.type', 'Type'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (row.itemType === 'service' ? reportText('r.service', 'Service') : reportText('r.stock', 'Stock')),
                  },
                  {
                    header: reportText('r.unit-cost', 'Unit cost'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 tabular-nums whitespace-nowrap',
                    cell: (row) => (row.itemType === 'service' ? reportText('r.not-used', 'Not used') : formatCurrency(row.unitCostCents, report.homeCurrency)),
                  },
                  {
                    header: reportText('r.selling-price', 'Selling price'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 tabular-nums whitespace-nowrap',
                    cell: (row) => formatCurrency(row.unitPriceCents, report.homeCurrency),
                  },
                  {
                    header: reportText('r.missing', 'Missing'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => row.missingFields.map((f) => (f === 'cost' ? t('dataQualityReportView.unitCost') : t('dataQualityReportView.sellingPrice'))).join(', '),
                  },
                  { header: reportText('r.effect-on-books', 'Effect on books'), headClassName: 'text-left py-2 px-2', className: 'py-2 px-2', cell: (row) => serverAnswer(row.reason) },
                  {
                    header: reportText('r.action', 'Action'),
                    headClassName: 'text-left py-2 px-2', className: 'py-2 px-2',
                    cell: (row) => (
                      <button type="button" className="min-h-11 px-3 underline text-left" onClick={() => openRecord(row.record)}>
                        {reportText('r.open-item', 'Open item')}
                      </button>
                    ),
                  },
                ]}
              />
            </ReportTableScroll>
          )}
        </div>
      )}
    </section>
  );
}
