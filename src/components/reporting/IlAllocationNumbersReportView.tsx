import React, { useMemo, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {
  buildIlAllocationReport,
  type AllocationRowState,
  type IlAllocationCustomerDoc,
  type IlAllocationInvoiceDoc,
  type IlAllocationReportRow,
} from '../../areas/tax/domain/tax/ilAllocationReport';
import { formatCurrency, getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { LoadingState } from '../ui/LoadingState';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import { filterWorkspaceRows, isValidPeriodRange } from '../../lib/reportFrameHelpers';
import TaxReportFrame from './TaxReportFrame';
import { useReportDates } from './useReportDates';
import { useReportText } from './useReportText';

const COLLECTIONS = ['invoices', 'customers'] as const;

interface Props {
  startDate?: string;
  endDate?: string;
  embedded?: boolean;
}

/**
 * C-62: Israeli allocation number (מספר הקצאה / "חשבוניות ישראל") working report — lists counted
 * invoices above the dated ILS threshold that need a 9-digit Tax Authority confirmation number,
 * flags missing buyer VAT numbers or missing exchange rates, and opens each invoice in Sales for
 * manual entry (no live Israel Tax Authority API).
 */
export default function IlAllocationNumbersReportView({
  startDate: pageStartDate,
  endDate: pageEndDate,
  embedded = false,
}: Props = {}) {
  const reportText = useReportText();
  const reportDates = useReportDates();
  const bookCurrency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openRecord = useUIStore(s => s.openRecord);
  const goToPage = useUIStore(s => s.goToPage);

  const invoices = useLedgerStore(s => s.invoices);
  const customers = useLedgerStore(s => s.customers);
  const truncated = useLedgerStore(s => s.truncatedCollections);

  const { loading } = useLedgerCollections('invoices', 'customers');
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));
  const complete = dataHealth.ready && !capped;

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, getLocalDateISO);
  const [includeComplete, setIncludeComplete] = useState(false);

  const dimensionOrder = useMemo(
    () => [workspace?.dimensions?.find(d => d.isWorld)?.id || 'world'],
    [workspace?.dimensions],
  );

  const validDates = isValidPeriodRange(startDate, endDate);

  const report = useMemo(() => {
    if (!validDates) return null;
    return buildIlAllocationReport({
      invoices: filterWorkspaceRows(invoices, workspaceId) as unknown as IlAllocationInvoiceDoc[],
      customers: filterWorkspaceRows(customers, workspaceId) as unknown as IlAllocationCustomerDoc[],
      profiles: workspace?.taxProfiles,
      dimensionOrder,
      startDate,
      endDate,
      bookCurrency,
      includeComplete,
    });
  }, [validDates, invoices, customers, workspaceId, workspace?.taxProfiles, dimensionOrder, startDate, endDate, bookCurrency, includeComplete]);

  const rows = report?.rows ?? [];

  const stateLabel = (state: AllocationRowState) => {
    if (state === 'missing') return reportText('r.ila.state.missing', 'Missing 9-digit number');
    if (state === 'invalid') return reportText('r.ila.state.invalid', 'Invalid (must be 9 digits)');
    if (state === 'unknown') return reportText('r.ila.state.unknown', 'Missing buyer VAT or FX rate');
    if (state === 'review') return reportText('r.ila.state.review', 'Mixed VAT — adviser review');
    return reportText('r.ila.state.recorded', '9-digit number recorded');
  };

  const reasonLabel = (r: IlAllocationReportRow) => {
    if (r.rowState === 'invalid') {
      return reportText('r.ila.reason.invalid', 'Recorded confirmation number is not 9 digits.');
    }
    if (r.reason === 'no-exchange-rate') {
      return reportText('r.ila.reason.no-fx', 'Record the foreign-currency exchange rate on the invoice to compare against the ILS threshold.');
    }
    if (r.reason === 'no-buyer-vat-number') {
      return reportText('r.ila.reason.no-vat-id', 'Buyer has no dealer/VAT number recorded; add it if business buyer or confirm consumer sale.');
    }
    if (r.reason === 'mixed-tax') {
      return reportText('r.ila.reason.mixed', 'Partly taxed invoice above net threshold; check VAT criterion with an Israeli tax adviser.');
    }
    if (r.rowState === 'recorded') {
      return reportText('r.ila.reason.ok', '9-digit allocation number recorded manually.');
    }
    return reportText('r.ila.reason.needed', 'Above threshold before VAT for a business buyer — enter the 9-digit ITA number in Sales.');
  };

  const renderMoney = (cents: number, curr: string) => (
    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, curr)}</bdi>
  );

  const exportCsv = () => {
    const ilsFmt = csvMoneyIn('ILS');
    const capability = taxCapabilityCsvValue('il-allocation-numbers');
    downloadCsv(
      `il-allocation-numbers-${startDate}-${endDate}.csv`,
      [
        'Date', 'Invoice', 'Customer', 'Buyer VAT (Masked)', 'Currency',
        'Net Before VAT', 'VAT Amount', 'Threshold (ILS)',
        'Allocation Number', 'Status', 'Capability',
      ],
      rows.map(r => {
        const docFmt = csvMoneyIn(r.currency);
        return [
          r.date,
          r.invoiceNumber,
          r.customerName,
          r.maskedBuyerVat,
          r.currency,
          docFmt(r.netCents),
          docFmt(r.taxCents),
          ilsFmt(r.thresholdIlsCents),
          r.recordedNumber,
          r.rowState,
          capability,
        ];
      }),
    );
  };

  const includeToggle = (
    <label className="min-h-11 inline-flex items-center gap-2 text-xs font-semibold text-[var(--text)] cursor-pointer">
      <input
        type="checkbox"
        checked={includeComplete}
        onChange={e => setIncludeComplete(e.target.checked)}
        className="h-4 w-4 rounded border-[var(--line)]"
      />
      <span>{reportText('r.ila.include-complete', 'Include invoices with a valid 9-digit number')}</span>
    </label>
  );

  return (
    <TaxReportFrame
      sheetId="il-allocation-numbers-sheet"
      headingId="il-allocation-numbers-heading"
      embedded={embedded}
      icon={<FileSpreadsheet aria-hidden="true" size={18} className="text-[var(--brass-text)]" />}
      title={reportText('r.ila.title', 'Israel: Allocation numbers (מספר הקצאה)')}
      subtitle={reportText(
        'r.ila.subtitle',
        'Counted tax invoices above the Israel Tax Authority threshold before VAT that require a 9-digit allocation number. Open any invoice to type the confirmation number manually in Sales; this app does not connect to the live ITA API.',
      )}
      screenId="il-allocation-numbers"
      profiles={workspace?.taxProfiles}
      failedKeys={dataHealth.failedKeys}
      failureMessage={dataHealth.message}
      onRetry={dataHealth.retry}
      capped={capped}
      cappedMessage={reportText(
        'r.ila.capped',
        'Only part of the invoice or customer history is loaded in the browser; this list is provisional and CSV export is disabled.',
      )}
      startDate={startDate}
      endDate={endDate}
      onStartDateChange={setStartDate}
      onEndDateChange={setEndDate}
      validDates={validDates}
      canExportCsv={rows.length > 0 && complete}
      canPrint={rows.length > 0}
      onExportCsv={exportCsv}
      extraControls={includeToggle}
    >
      {loading && !dataHealth.ready ? (
        <LoadingState what={reportText('r.ila.loading', 'Israeli invoices and buyer VAT numbers')} />
      ) : (
        <>
          {report && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.ila.card.missing', 'Missing or invalid number')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{report.counts.missingOrInvalid}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.ila.card.unknown', 'Missing buyer VAT / FX or mixed review')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{report.counts.unknownOrReview}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.ila.card.complete', 'Valid 9-digit number recorded')}</div>
                <div className="mt-1 text-sm font-black text-[var(--text)]">{report.counts.complete}</div>
              </div>
            </div>
          )}

          <ReportSchedule<IlAllocationReportRow>
            caption={reportText('r.ila.caption', 'Israeli invoices requiring an allocation number or missing threshold facts')}
            rows={rows}
            rowKey={r => r.invoiceId}
            empty={
              <ReportEmptyState
                title={reportText('r.ila.empty.title', 'No invoices waiting on an allocation number in this period')}
                description={reportText(
                  'r.ila.empty.desc',
                  'Counted invoices above the dated ILS threshold without a valid 9-digit allocation number appear here. Toggle the checkbox above to view completed invoices.',
                )}
                actionLabel={reportText('r.stp.open-sales', 'Open Sales')}
                onAction={() => goToPage({ tab: 'sales' })}
              />
            }
            columns={[
              {
                header: reportText('r.ila.col.invoice', 'Invoice'),
                cell: r => (
                  <button
                    type="button"
                    onClick={() => openRecord({ type: 'invoice', id: r.invoiceId })}
                    className="font-semibold text-[var(--brass-text)] underline-offset-2 link-affordance"
                  >
                    {r.invoiceNumber}
                  </button>
                ),
              },
              {
                header: reportText('r.rov.col.date', 'Date'),
                cell: r => reportDates.dateText(r.date),
              },
              {
                header: reportText('r.ila.col.customer', 'Customer'),
                cell: r => (
                  <div>
                    <div>{r.customerName}</div>
                    {r.maskedBuyerVat && <div className="text-xs text-[var(--muted)]">{r.maskedBuyerVat}</div>}
                  </div>
                ),
              },
              {
                header: reportText('r.ila.col.net', 'Net before VAT'),
                align: 'right',
                cell: r => renderMoney(r.netCents, r.currency),
              },
              {
                header: reportText('r.ila.col.vat', 'VAT'),
                align: 'right',
                cell: r => renderMoney(r.taxCents, r.currency),
              },
              {
                header: reportText('r.ila.col.threshold', 'Threshold (ILS)'),
                align: 'right',
                cell: r => renderMoney(r.thresholdIlsCents, 'ILS'),
              },
              {
                header: reportText('r.ila.col.number', 'Allocation number'),
                cell: r => (r.recordedNumber ? <code>{r.recordedNumber}</code> : '—'),
              },
              {
                header: reportText('r.trr.col.status', 'Status'),
                cell: r => (
                  <div>
                    <div className="font-semibold">{stateLabel(r.rowState)}</div>
                    <div className="text-xs text-[var(--muted)]">{reasonLabel(r)}</div>
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
    </TaxReportFrame>
  );
}
