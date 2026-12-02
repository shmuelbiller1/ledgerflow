import React, { useMemo, useState } from 'react';
import { Download, MapPin, Printer } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { printElementById } from '../../lib/printRoot';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {
  computeSalesTaxByPlace,
  type SalesTaxByPlaceDocument,
  type SalesTaxPlaceRow,
} from '../../lib/tax/salesTaxByPlace';
import { formatCurrency, getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import TaxCapabilityNotice from './TaxCapabilityNotice';
import { fill, useReportText } from './useReportText';

const COLLECTIONS = ['invoices', 'creditNotes', 'customers'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const inWorkspace = <T extends { workspaceId?: string }>(rows: T[] | undefined, workspaceId?: string | null) =>
  (rows || []).filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId);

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
  const Heading = embedded ? 'h2' : 'h1';
  const currency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openRecord = useUIStore(s => s.openRecord);
  const goToPage = useUIStore(s => s.goToPage);

  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const customers = useLedgerStore(s => s.customers);
  const truncated = useLedgerStore(s => s.truncatedCollections);

  useLedgerCollections(...COLLECTIONS);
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

  const validDates = DATE_RE.test(startDate) && DATE_RE.test(endDate) && startDate <= endDate;

  const fullResult = useMemo(() => {
    if (!validDates) return null;
    return computeSalesTaxByPlace({
      invoices: inWorkspace(invoices, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      creditNotes: inWorkspace(creditNotes, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      customers: inWorkspace(customers, workspaceId),
      profiles: workspace?.taxProfiles,
      order: registrationOrder,
      startDate,
      endDate,
      baseCurrency: currency,
    });
  }, [validDates, invoices, creditNotes, customers, workspaceId, workspace?.taxProfiles, registrationOrder, startDate, endDate, currency]);

  const countries = useMemo(
    () => [...new Set((fullResult?.rows || []).map(r => r.country))].sort(),
    [fullResult],
  );

  const result = useMemo(() => {
    if (!validDates) return null;
    if (countryFilter === 'ALL') return fullResult;
    return computeSalesTaxByPlace({
      invoices: inWorkspace(invoices, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      creditNotes: inWorkspace(creditNotes, workspaceId) as unknown as SalesTaxByPlaceDocument[],
      customers: inWorkspace(customers, workspaceId),
      profiles: workspace?.taxProfiles,
      order: registrationOrder,
      startDate,
      endDate,
      baseCurrency: currency,
      countryFilter,
    });
  }, [validDates, countryFilter, fullResult, invoices, creditNotes, customers, workspaceId, workspace?.taxProfiles, registrationOrder, startDate, endDate, currency]);

  const renderMoney = (cents: number) => (
    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, currency)}</bdi>
  );

  const exportCsv = () => {
    if (!result) return;
    const fmt = csvMoneyForBook(currency);
    const capability = taxCapabilityCsvValue('sales-tax-by-place');
    downloadCsv(
      `sales-tax-by-place-${startDate}-${endDate}.csv`,
      [
        'Country', 'State', 'County', 'City', 'Documents',
        `Gross Sales (${currency})`, `Taxable Sales (${currency})`,
        `Exempt Sales (${currency})`, `Tax Collected (${currency})`, 'Capability',
      ],
      result.rows.map(r => [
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
      ]),
    );
  };

  const rows = result?.rows ?? [];

  return (
    <section
      id="sales-tax-by-place-sheet"
      data-print-root
      className="space-y-5"
      aria-labelledby="sales-tax-by-place-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Heading id="sales-tax-by-place-heading" className="text-lg font-black text-[var(--text)] flex items-center gap-2">
            <MapPin aria-hidden="true" size={18} className="text-[var(--brass)]" />
            {reportText('r.stp.title', 'Sales tax by place')}
          </Heading>
          <p className="text-xs text-[var(--muted)] max-w-3xl">
            {reportText(
              'r.stp.subtitle',
              'Taxable sales, exempt sales, and tax collected grouped by destination country, state, county, and city in your book currency.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-print-hide>
          <button
            type="button"
            onClick={exportCsv}
            disabled={rows.length === 0 || !complete}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Download aria-hidden="true" size={14} />
            {reportText('action.exportCsv', 'Export CSV')}
          </button>
          <button
            type="button"
            onClick={() => printElementById('sales-tax-by-place-sheet')}
            disabled={rows.length === 0}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Printer aria-hidden="true" size={14} />
            {reportText('r.trr.print', 'Print')}
          </button>
        </div>
      </div>

      <TaxCapabilityNotice screenId="sales-tax-by-place" profiles={workspace?.taxProfiles} />

      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} />

      {capped && (
        <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-[var(--muted)]">
          {reportText(
            'r.stp.capped',
            'Only part of the sales history is loaded in the browser; totals by place are provisional and CSV export is disabled.',
          )}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-from', 'From')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-start-date', 'Reporting period start date')}
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-to', 'To')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-end-date', 'Reporting period end date')}
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
            className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.stp.country-filter', 'Country')}</span>
          <select
            aria-label={reportText('r.stp.country-filter', 'Country')}
            value={countryFilter}
            onChange={e => setCountryFilter(e.target.value)}
            className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          >
            <option value="ALL">{reportText('r.all', 'All')}</option>
            {countries.map(c => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>

      {result && result.unplaced.documentCount > 0 && (
        <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text)]">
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
        <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text)]">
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

      {!validDates ? (
        <ReportEmptyState
          title={reportText('r.trr.invalid-dates', 'Choose a valid start and end date')}
          description={reportText('r.trr.invalid-dates-help', 'The start date must be on or before the end date.')}
        />
      ) : (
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
                  className="font-semibold text-[var(--brass)] underline-offset-2 hover:underline"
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
      )}
    </section>
  );
}
