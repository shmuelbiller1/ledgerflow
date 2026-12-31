import React, { useMemo, useState } from 'react';
import { MapPin } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {
  computeSalesTaxByPlace,
  type SalesTaxByPlaceDocument,
  type SalesTaxPlaceRow,
} from '../../areas/tax/domain/tax/salesTaxByPlace';
import { formatCurrency, getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { LoadingState } from '../ui/LoadingState';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import { filterWorkspaceRows, isValidPeriodRange } from '../../lib/reportFrameHelpers';
import TaxReportFrame from './TaxReportFrame';
import { fill, useReportText } from './useReportText';
import TaxChart from './TaxChart';
import { salesTaxByState } from '../../areas/tax/domain/taxCharts';

const COLLECTIONS = ['invoices', 'creditNotes', 'customers'] as const;

interface Props {
  startDate?: string;
  endDate?: string;
  embedded?: boolean;
}

/**
 * C-45: Sales tax by place — taxable sales, exempt sales, and tax collected per country, state,
 * county, and city, with credit notes netted in-period, drill-through to Sales, and CSV export.
 */
export default function SalesTaxByPlaceReportView({
  startDate: pageStartDate,
  endDate: pageEndDate,
  embedded = false,
}: Props = {}) {
  const reportText = useReportText();
  const currency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openRecord = useUIStore(s => s.openRecord);
  const goToPage = useUIStore(s => s.goToPage);

  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const customers = useLedgerStore(s => s.customers);
  const truncated = useLedgerStore(s => s.truncatedCollections);

  const { loading } = useLedgerCollections('invoices', 'creditNotes', 'customers');
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));
  const complete = dataHealth.ready && !capped;

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, getLocalDateISO);
  const [countryFilter, setCountryFilter] = useState('ALL');

  const registrationOrder = useMemo(
    () => [workspace?.dimensions?.find(d => d.isWorld)?.id || 'world'],
    [workspace?.dimensions],
  );

  const validDates = isValidPeriodRange(startDate, endDate);

  const fullResult = useMemo(() => {
    if (!validDates) return null;
    return computeSalesTaxByPlace({
      invoices: filterWorkspaceRows(invoices, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      creditNotes: filterWorkspaceRows(creditNotes, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      customers: filterWorkspaceRows(customers, workspaceId),
      profiles: workspace?.taxProfiles,
      order: registrationOrder,
      startDate,
      endDate,
      baseCurrency: currency,
    });
  }, [validDates, invoices, creditNotes, customers, workspaceId, workspace?.taxProfiles, registrationOrder, startDate, endDate, currency]);

  const countries = useMemo(
    () => [...new Set((fullResult?.rows || []).map(r => r.country))].sort((a, b) => a.localeCompare(b)),
    [fullResult],
  );

  const activeCountry = useMemo(() => {
    if (countryFilter === 'ALL') return 'ALL';
    if (loading && !dataHealth.ready) return countryFilter;
    return countries.includes(countryFilter) ? countryFilter : 'ALL';
  }, [countryFilter, countries, loading, dataHealth.ready]);

  const result = useMemo(() => {
    if (!validDates) return null;
    if (activeCountry === 'ALL') return fullResult;
    return computeSalesTaxByPlace({
      invoices: filterWorkspaceRows(invoices, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      creditNotes: filterWorkspaceRows(creditNotes, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      customers: filterWorkspaceRows(customers, workspaceId),
      profiles: workspace?.taxProfiles,
      order: registrationOrder,
      startDate,
      endDate,
      baseCurrency: currency,
      countryFilter: activeCountry,
    });
  }, [validDates, activeCountry, fullResult, invoices, creditNotes, customers, workspaceId, workspace?.taxProfiles, registrationOrder, startDate, endDate, currency]);

  const renderMoney = (cents: number) => (
    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, currency)}</bdi>
  );

  const exportCsv = () => {
    if (!result) return;
    const fmt = csvMoneyForBook(currency);
    const capability = taxCapabilityCsvValue('sales-tax-by-place');
    const csvRows: Array<Array<string | number>> = result.rows.map(r => [
      r.country,
      r.state,
      r.county,
      r.city,
      r.documentCount,
      fmt(r.grossSalesCents),
      fmt(r.taxableSalesCents),
      fmt(r.exemptSalesCents),
      fmt(r.taxCollectedCents),
      capability,
    ]);
    if (result.unplaced.documentCount > 0) {
      csvRows.push([
        'UNPLACED',
        '',
        '',
        '',
        result.unplaced.documentCount,
        fmt(result.unplaced.netCents),
        '',
        '',
        fmt(result.unplaced.taxCents),
        `${capability} — incomplete destination place`,
      ]);
    }
    if (result.unconvertedForeign.documentCount > 0) {
      csvRows.push([
        'UNCONVERTED',
        '',
        '',
        '',
        result.unconvertedForeign.documentCount,
        '',
        '',
        '',
        '',
        `${capability} — missing exchange rate (${result.unconvertedForeign.currencies.join(', ')})`,
      ]);
    }
    downloadCsv(
      `sales-tax-by-place-${startDate}-${endDate}.csv`,
      [
        'Country', 'State', 'County', 'City', 'Documents',
        `Gross Sales (${currency})`, `Taxable Sales (${currency})`,
        `Exempt Sales (${currency})`, `Tax Collected (${currency})`, 'Capability',
      ],
      csvRows,
    );
  };

  const rows = result?.rows ?? [];

  const countrySelect = (
    <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
      <span>{reportText('r.stp.country-filter', 'Country')}</span>
      <select
        aria-label={reportText('r.stp.country-filter', 'Country')}
        value={activeCountry}
        onChange={e => setCountryFilter(e.target.value)}
        className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
      >
        <option value="ALL">{reportText('r.all', 'All')}</option>
        {countries.map(c => (
          <option key={c} value={c}>{c}</option>
        ))}
      </select>
    </label>
  );

  return (
    <TaxReportFrame
      sheetId="sales-tax-by-place-sheet"
      headingId="sales-tax-by-place-heading"
      embedded={embedded}
      icon={<MapPin aria-hidden="true" size={18} className="text-[var(--brass-text)]" />}
      title={reportText('r.stp.title', 'Sales tax by place')}
      subtitle={reportText(
        'r.stp.subtitle',
        'Taxable sales, exempt sales, and tax collected grouped by destination country, state, county, and city in your book currency.',
      )}
      screenId="sales-tax-by-place"
      profiles={workspace?.taxProfiles}
      failedKeys={dataHealth.failedKeys}
      failureMessage={dataHealth.message}
      onRetry={dataHealth.retry}
      capped={capped}
      cappedMessage={reportText(
        'r.stp.capped',
        'Only part of the sales history is loaded in the browser; totals by place are provisional and CSV export is disabled.',
      )}
      startDate={startDate}
      endDate={endDate}
      onStartDateChange={setStartDate}
      onEndDateChange={setEndDate}
      validDates={validDates}
      canExportCsv={rows.length > 0 && complete}
      canPrint={rows.length > 0}
      onExportCsv={exportCsv}
      extraControls={countrySelect}
    >
      {loading && !dataHealth.ready ? (
        <LoadingState what={reportText('r.stp.loading', 'sales and customer destinations')} />
      ) : (
        <>
          {result && result.unplaced.documentCount > 0 && (
            <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
              {fill(
                reportText(
                  'r.stp.unplaced',
                  '{count} sale document(s) ({net} net, {tax} tax) lack a complete destination place and are excluded from place rows until updated.',
                ),
                {
                  count: result.unplaced.documentCount,
                  net: formatCurrency(result.unplaced.netCents, currency),
                  tax: formatCurrency(result.unplaced.taxCents, currency),
                },
              )}
            </div>
          )}

          {result && result.unconvertedForeign.documentCount > 0 && (
            <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
              {fill(
                reportText(
                  'r.stp.unconverted',
                  '{count} foreign-currency sale document(s) ({currencies}) have no recorded exchange rate and are excluded rather than mixed into {book}.',
                ),
                {
                  count: result.unconvertedForeign.documentCount,
                  currencies: result.unconvertedForeign.currencies.join(', '),
                  book: currency,
                },
              )}
            </div>
          )}

          {result && rows.length > 0 && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.stp.total.taxable', 'Taxable sales')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{renderMoney(result.totals.taxableSalesCents)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.stp.total.exempt', 'Exempt sales')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{renderMoney(result.totals.exemptSalesCents)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.stp.total.tax', 'Tax collected')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{renderMoney(result.totals.taxCollectedCents)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.stp.total.gross', 'Gross sales')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{renderMoney(result.totals.grossSalesCents)}</div>
              </div>
            </div>
          )}

          {result && rows.length > 0 && (
            <TaxChart
              chartId="tax-sales-tax-by-state"
              title={reportText('r.tax-chart-state-title', 'Tax collected by state')}
              rows={salesTaxByState(rows, country => fill(reportText('r.tax-chart-state-none', '{country}, no state'), { country }))}
              series={{ key: 'tax', name: reportText('r.stp.total.tax', 'Tax collected') }}
              tone="collected"
              currency={currency}
            />
          )}

          <ReportSchedule<SalesTaxPlaceRow>
            caption={reportText('r.stp.caption', 'Sales tax breakdown by country, state, county, and city')}
            rows={rows}
            rowKey={r => r.key}
            empty={
              <ReportEmptyState
                title={reportText('r.stp.empty.title', 'No placed sales in this period')}
                description={reportText(
                  'r.stp.empty.desc',
                  'Issued or paid invoices and credit notes with a destination place appear here grouped by country, state, county, and city.',
                )}
                actionLabel={reportText('r.stp.open-sales', 'Open Sales')}
                onAction={() => goToPage({ tab: 'sales' })}
              />
            }
            columns={[
              {
                header: reportText('r.stp.col.country', 'Country'),
                cell: r => r.country,
              },
              {
                header: reportText('r.stp.col.state', 'State'),
                cell: r => r.state || '—',
              },
              {
                header: reportText('r.stp.col.county', 'County'),
                cell: r => r.county || '—',
              },
              {
                header: reportText('r.stp.col.city', 'City'),
                cell: r => r.city || '—',
              },
              {
                header: reportText('r.trr.col.docs', 'Documents'),
                align: 'right',
                cell: r => (r.sampleInvoiceId ? (
                  <button
                    type="button"
                    onClick={() => openRecord({ type: 'invoice', id: r.sampleInvoiceId! })}
                    className="font-semibold text-[var(--brass-text)] underline-offset-2 link-affordance"
                  >
                    {r.documentCount}
                  </button>
                ) : (
                  r.documentCount
                )),
              },
              {
                header: reportText('r.stp.total.taxable', 'Taxable sales'),
                align: 'right',
                cell: r => renderMoney(r.taxableSalesCents),
              },
              {
                header: reportText('r.stp.total.exempt', 'Exempt sales'),
                align: 'right',
                cell: r => renderMoney(r.exemptSalesCents),
              },
              {
                header: reportText('r.stp.total.tax', 'Tax collected'),
                align: 'right',
                cell: r => renderMoney(r.taxCollectedCents),
              },
            ]}
          />
        </>
      )}
    </TaxReportFrame>
  );
}
