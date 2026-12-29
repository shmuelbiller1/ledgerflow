import React, { useEffect, useMemo, useState } from 'react';
import { Download, Receipt, RefreshCw } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { runCommand } from '../../lib/runCommand';
import { COUNTED_PURCHASES } from '../../areas/tax/domain/taxCodes';
import { formatCurrency, getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { withEquipment } from '../../areas/tax/domain/tax/ilVatEquipment';
import { belongsTo, type IlVatDocument } from '../../areas/tax/domain/tax/ilVatReturn';
import { placeState, type RegistrationKind, type TaxPlace, type TaxProfiles } from '../../areas/tax/domain/tax/profile';
import type { UsSalesDocument } from '../../areas/tax/domain/tax/usSalesTaxReturn';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {
  buildReturnsByRegistration,
  type FiledTaxReturnRecord,
  type RegistrationReturnRow,
  type RegistrationReturnStatus,
} from '../../areas/tax/domain/tax/returnsByRegistration';
import { LoadingState } from '../ui/LoadingState';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import { filterWorkspaceRows, isValidPeriodRange } from '../../lib/reportFrameHelpers';
import TaxReportFrame from './TaxReportFrame';
import { useReportDates } from './useReportDates';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

const COLLECTIONS = ['invoices', 'bills', 'creditNotes', 'vendorCredits', 'customers', 'accounts'] as const;
const EMPTY_FILED: FiledTaxReturnRecord[] = [];

function formatPlace(place: TaxPlace): string {
  const st = placeState(place);
  return [place.country, st, place.county, place.city].filter(Boolean).join(' · ');
}

function countMixedIlBills(
  mixed: readonly unknown[],
  profiles: TaxProfiles | null | undefined,
  order: string[],
  registration: string,
  startDate: string,
  endDate: string,
): number {
  return mixed.filter(bill => {
    const doc = bill as IlVatDocument;
    const day = String(doc.date || doc.issueDate || '').slice(0, 10);
    return COUNTED_PURCHASES.has(String(doc.status))
      && day >= startDate
      && day <= endDate
      && belongsTo(doc, profiles, order, registration);
  }).length;
}

interface Props {
  startDate?: string;
  endDate?: string;
  embedded?: boolean;
}

/**
 * C-44 & C-59: Tax returns per registration — lists every registration in force for the period
 * with its open / ready / filed status, live computed boxes for Israeli VAT and US state sales tax,
 * any changes since filing, print, and CSV export. Read-only calculation status.
 */
export default function TaxReturnsByRegistrationView({
  startDate: pageStartDate,
  endDate: pageEndDate,
  embedded = false,
}: Props = {}) {
  const reportText = useReportText();
  const words = useArea(reportingWords);
  const reportDates = useReportDates();
  const currency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const isGuest = useAuthStore(s => s.isGuest);
  const goToPage = useUIStore(s => s.goToPage);

  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const customers = useLedgerStore(s => s.customers);
  const accounts = useLedgerStore(s => s.accounts);
  const truncated = useLedgerStore(s => s.truncatedCollections);

  const { loading } = useLedgerCollections('invoices', 'bills', 'creditNotes', 'vendorCredits', 'customers', 'accounts');
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, getLocalDateISO);

  const [filedReload, setFiledReload] = useState(0);
  const [filedState, setFiledState] = useState<{
    workspaceId: string;
    token: number;
    returns: FiledTaxReturnRecord[] | null;
    error: string | null;
  }>({ workspaceId: '', token: -1, returns: null, error: null });

  useEffect(() => {
    if (!workspaceId || isGuest) return undefined;
    let cancelled = false;
    runCommand<{ returns?: FiledTaxReturnRecord[] }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tax-returns`,
      method: 'GET',
    })
      .then(res => {
        if (!cancelled) setFiledState({ workspaceId, token: filedReload, returns: res.returns || [], error: null });
      })
      .catch(err => {
        if (!cancelled) {
          setFiledState({
            workspaceId,
            token: filedReload,
            returns: null,
            error: err instanceof Error ? err.message : reportingWords.t('taxReturnsByRegistrationView.unableReadFiledReturns'),
          });
        }
      });
    return () => { cancelled = true; };
  }, [workspaceId, isGuest, filedReload]);

  const filedSettled = isGuest || (filedState.workspaceId === workspaceId && filedState.token === filedReload);
  const filedReturns = isGuest
    ? EMPTY_FILED
    : filedSettled
      ? filedState.returns
      : null;
  const filedError = !isGuest && filedSettled ? filedState.error : null;
  const filedReady = isGuest || (filedSettled && filedReturns !== null && !filedError);
  const complete = dataHealth.ready && !capped && filedReady;

  const registrationOrder = useMemo(
    () => [workspace?.dimensions?.find(d => d.isWorld)?.id || 'world'],
    [workspace?.dimensions],
  );

  const { bills: eqBills, vendorCredits: eqVendorCredits, mixed: mixedBills } = useMemo(
    () => withEquipment(filterWorkspaceRows(bills, workspaceId), filterWorkspaceRows(vendorCredits, workspaceId), accounts),
    [bills, vendorCredits, accounts, workspaceId],
  );

  const validDates = isValidPeriodRange(startDate, endDate);
  const provisional = loading || !complete;

  const rows = useMemo(() => {
    if (!validDates) return [];
    const wsInvoices = filterWorkspaceRows(invoices, workspaceId);
    const wsCredits = filterWorkspaceRows(creditNotes, workspaceId);
    const wsCustomers = filterWorkspaceRows(customers, workspaceId);
    return buildReturnsByRegistration({
      profiles: workspace?.taxProfiles,
      order: registrationOrder,
      startDate,
      endDate,
      baseCurrency: currency,
      invoices: wsInvoices as unknown as IlVatDocument[],
      creditNotes: wsCredits as unknown as IlVatDocument[],
      bills: eqBills as unknown as IlVatDocument[],
      vendorCredits: eqVendorCredits as unknown as IlVatDocument[],
      usInvoices: wsInvoices as unknown as UsSalesDocument[],
      usCreditNotes: wsCredits as unknown as UsSalesDocument[],
      customers: wsCustomers,
      filedReturns,
      provisional,
    });
  }, [
    validDates, workspace?.taxProfiles, registrationOrder, startDate, endDate, currency,
    invoices, creditNotes, customers, workspaceId, eqBills, eqVendorCredits, filedReturns, provisional,
  ]);

  const [selectedKey, setSelectedKey] = useState('');
  const selectedRow = rows.find(r => r.key === selectedKey) ?? rows[0] ?? null;

  const selectedMixedBillsCount = useMemo(() => {
    if (!selectedRow || selectedRow.engine !== 'il_vat' || !validDates) return 0;
    return countMixedIlBills(
      mixedBills,
      workspace?.taxProfiles,
      registrationOrder,
      selectedRow.key,
      startDate,
      endDate,
    );
  }, [selectedRow, validDates, mixedBills, workspace?.taxProfiles, registrationOrder, startDate, endDate]);

  const kindLabel = (kind: RegistrationKind) => {
    if (kind === 'vat') return reportText('r.trr.kind.vat', 'VAT');
    if (kind === 'sales_tax') return reportText('r.trr.kind.sales_tax', 'Sales tax');
    if (kind === 'employer') return reportText('r.trr.kind.employer', 'Employer');
    if (kind === 'income_tax') return reportText('r.trr.kind.income_tax', 'Income tax');
    return reportText('r.trr.kind.withholding', 'Withholding');
  };

  const statusLabel = (status: RegistrationReturnStatus) => {
    if (status === 'filed') return reportText('r.trr.status.filed', 'Filed');
    if (status === 'ready') return reportText('r.trr.status.ready', 'Ready');
    return reportText('r.trr.status.open', 'Open');
  };

  const translateBoxLabel = (label: string) => {
    switch (label) {
      case 'Sales tax collected': return reportText('r.trr.box.sales-tax-collected', 'Sales tax collected');
      case 'Tax on sales': return reportText('r.trr.box.tax-on-sales', 'Tax on sales');
      case 'Reverse charge': return reportText('r.trr.box.reverse-charge', 'Reverse charge');
      case 'Tax due on reverse-charge purchases': return reportText('r.trr.box.reverse-charge-purchases', 'Tax due on reverse-charge purchases');
      case 'Total tax due': return reportText('r.trr.box.total-tax-due', 'Total tax due');
      case 'Input tax': return reportText('r.trr.box.input-tax', 'Input tax');
      case 'Tax reclaimable on purchases': return reportText('r.trr.box.input-reclaimable', 'Tax reclaimable on purchases');
      case 'Net tax payable': return reportText('r.trr.box.net-tax-payable', 'Net tax payable');
      case 'Net tax to pay (negative: to reclaim)': return reportText('r.trr.box.net-vat-pay', 'Net tax to pay (negative: to reclaim)');
      case 'Gross sales': return reportText('r.trr.box.gross-sales', 'Gross sales');
      case 'Sales excluding tax': return reportText('r.trr.box.sales-excl-tax', 'Sales excluding tax');
      case 'Purchases': return reportText('r.trr.box.purchases', 'Purchases');
      case 'Purchases excluding tax': return reportText('r.trr.box.purchases-excl-tax', 'Purchases excluding tax');
      case 'Zero-rated sales': return reportText('r.trr.box.zero-rated-sales', 'Zero-rated sales');
      case 'Exempt sales': return reportText('r.trr.box.exempt-sales', 'Exempt sales');
      default: return label;
    }
  };

  const renderMoney = (cents: number, curr: string) => (
    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, curr)}</bdi>
  );

  const exportCsv = () => {
    const capability = taxCapabilityCsvValue('tax-returns-by-registration');
    downloadCsv(
      `tax-returns-by-registration-${startDate}-${endDate}.csv`,
      [
        'Registration Key', 'Holder', 'Kind', 'Number', 'Place', 'Filing Frequency',
        'Status', 'Documents', 'Currency', 'Net Payable', 'Post-Filing Changes', 'Capability',
      ],
      rows.map(r => {
        const fmt = csvMoneyIn(r.outputCurrency);
        return [
          r.key,
          r.holderLabel,
          r.kind,
          r.number,
          formatPlace(r.place),
          r.filing || '',
          r.status,
          r.documentCount,
          r.outputCurrency,
          r.netPayableCents === null ? '' : fmt(r.netPayableCents),
          r.changesSinceFiling ? r.changesSinceFiling.length : '',
          capability,
        ];
      }),
    );
  };

  const isRowExportComplete = (row: RegistrationReturnRow) =>
    row.unconvertedCount === 0 && (row.usSales?.unplaced.documentCount ?? 0) === 0;

  const exportSelectedBoxesCsv = () => {
    if (!selectedRow || selectedRow.boxes.length === 0 || !isRowExportComplete(selectedRow)) return;
    const fmt = csvMoneyIn(selectedRow.outputCurrency);
    const capability = taxCapabilityCsvValue('tax-returns-by-registration');
    downloadCsv(
      `tax-return-${selectedRow.kind}-${selectedRow.number}-${startDate}-${endDate}.csv`,
      ['Registration', 'Period Start', 'Period End', 'Box', 'Label', 'Currency', 'Amount', 'Capability'],
      selectedRow.boxes.map(b => [
        selectedRow.key,
        startDate,
        endDate,
        b.key,
        b.label,
        selectedRow.outputCurrency,
        fmt(b.cents),
        capability,
      ]),
    );
  };

  const filedAlert = filedError ? (
    <div
      role="alert"
      className="rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/5 px-4 py-3 text-xs text-[var(--muted)] flex flex-wrap items-center justify-between gap-3"
    >
      <span>
        {reportText(
          'r.trr.filed-error',
          'Filed return history could not be loaded from the server; open vs filed status is provisional until the connection recovers.',
        )}
      </span>
      <button
        type="button"
        onClick={() => setFiledReload(n => n + 1)}
        className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-bold text-[var(--text)] inline-flex items-center gap-1.5"
      >
        <RefreshCw aria-hidden="true" size={14} />
        {reportText('r.trr.retry-filed', 'Try again')}
      </button>
    </div>
  ) : null;

  return (
    <TaxReportFrame
      sheetId="tax-returns-by-registration-sheet"
      headingId="tax-returns-by-registration-heading"
      embedded={embedded}
      icon={<Receipt aria-hidden="true" size={18} className="text-[var(--brass-text)]" />}
      title={reportText('r.trr.title', 'Tax returns by registration')}
      subtitle={reportText(
        'r.trr.subtitle',
        'Every tax registration in force for the period across your books and entity labels, with its open, ready, or filed status and box-by-box figures.',
      )}
      screenId="tax-returns-by-registration"
      profiles={workspace?.taxProfiles}
      failedKeys={dataHealth.failedKeys}
      failureMessage={dataHealth.message}
      onRetry={dataHealth.retry}
      capped={capped}
      cappedMessage={reportText(
        'r.trr.capped',
        'Only part of the document history is loaded in the browser; return totals stay provisional and CSV export is disabled.',
      )}
      startDate={startDate}
      endDate={endDate}
      onStartDateChange={setStartDate}
      onEndDateChange={setEndDate}
      validDates={validDates}
      canExportCsv={rows.length > 0 && complete && rows.every(isRowExportComplete)}
      canPrint={rows.length > 0}
      onExportCsv={exportCsv}
      alerts={filedAlert}
    >
      {(loading && !dataHealth.ready) || (!filedSettled && !isGuest) ? (
        <LoadingState what={reportText('r.trr.loading', 'tax registrations and return history')} />
      ) : (
        <>
          <ReportSchedule<RegistrationReturnRow>
            caption={reportText('r.trr.caption', 'Tax registrations in force for the selected period')}
            rows={rows}
            rowKey={r => r.key}
            empty={
              <ReportEmptyState
                title={reportText('r.trr.empty.title', 'No tax registrations in force for this period')}
                description={reportText(
                  'r.trr.empty.desc',
                  'Add your VAT dealer number, US state sales-tax permit, or employer registration in Settings → Tax profiles.',
                )}
                actionLabel={reportText('r.cap.open-tax-profiles', 'Open Tax profiles')}
                onAction={() => goToPage({ tab: 'settings', sub: 'tax-profiles' })}
              />
            }
            columns={[
              {
                header: reportText('r.trr.col.registration', 'Registration'),
                cell: r => (
                  <button
                    type="button"
                    onClick={() => setSelectedKey(r.key)}
                    className={`text-start font-semibold underline-offset-2 link-affordance ${
                      selectedRow?.key === r.key ? 'text-[var(--brass-text)]' : 'text-[var(--text)]'
                    }`}
                  >
                    {r.holderLabel} · {r.number}
                  </button>
                ),
              },
              {
                header: reportText('r.trr.col.kind', 'Kind'),
                cell: r => kindLabel(r.kind),
              },
              {
                header: reportText('r.trr.col.place', 'Place'),
                cell: r => formatPlace(r.place),
              },
              {
                header: reportText('r.trr.col.status', 'Status'),
                cell: r => (
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <span>{statusLabel(r.status)}</span>
                    {r.unconvertedCount > 0 && (
                      <span className="text-xs text-[var(--warn)]">
                        ({fill(reportText('r.trr.excluded-count', '{count} excluded'), { count: r.unconvertedCount })})
                      </span>
                    )}
                    {r.changesSinceFiling && r.changesSinceFiling.length > 0 && (
                      <span className="text-xs text-[var(--warn)]">
                        ({fill(reportText('r.trr.changed-count', '{count} changed'), { count: r.changesSinceFiling.length })})
                      </span>
                    )}
                  </span>
                ),
              },
              {
                header: reportText('r.trr.col.docs', 'Documents'),
                align: 'right',
                cell: r => (r.engine === 'schedule_only' ? '—' : r.documentCount),
              },
              {
                header: reportText('r.trr.col.net', 'Net tax'),
                align: 'right',
                cell: r => (r.netPayableCents === null ? '—' : renderMoney(r.netPayableCents, r.outputCurrency)),
              },
            ]}
          />

          {selectedRow && (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <h3 className="text-sm font-black text-[var(--text)]">
                    {selectedRow.holderLabel} — {kindLabel(selectedRow.kind)} {selectedRow.number} ({formatPlace(selectedRow.place)})
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    {fill(
                      reportText('r.trr.detail.period', 'Period {start} to {end} · Status: {status}'),
                      {
                        start: reportDates.dateText(startDate),
                        end: reportDates.dateText(endDate),
                        status: statusLabel(selectedRow.status),
                      },
                    )}
                  </p>
                </div>
                {selectedRow.boxes.length > 0 && (
                  <button
                    type="button"
                    data-print-hide
                    onClick={exportSelectedBoxesCsv}
                    disabled={!complete || !isRowExportComplete(selectedRow)}
                    className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
                  >
                    <Download aria-hidden="true" size={14} />
                    {reportText('r.trr.export-boxes', 'Export return boxes CSV')}
                  </button>
                )}
              </div>

              {selectedRow.unconvertedCount > 0 && (
                <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
                  {selectedRow.engine === 'us_sales_tax'
                    ? fill(
                        reportText(
                          'r.trr.unconverted-us',
                          '{count} non-USD sale document(s) under this US permit lack a USD exchange rate and are excluded until a rate is recorded.',
                        ),
                        { count: selectedRow.unconvertedCount },
                      )
                    : fill(
                        reportText(
                          'r.trr.unconverted-book',
                          '{count} foreign-currency document(s) under this registration lack an exchange rate to {currency} and are excluded until a rate is recorded.',
                        ),
                        { count: selectedRow.unconvertedCount, currency: selectedRow.outputCurrency },
                      )}
                </div>
              )}

              {selectedRow.usSales && selectedRow.usSales.unplaced.documentCount > 0 && (
                <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
                  {fill(
                    reportText(
                      'r.trr.unplaced-warning',
                      '{count} US sale(s) under this seller have no destination state recorded ({net} net, {tax} tax) and remain outside state returns until placed.',
                    ),
                    {
                      count: selectedRow.usSales.unplaced.documentCount,
                      net: formatCurrency(selectedRow.usSales.unplaced.netCents, selectedRow.outputCurrency),
                      tax: formatCurrency(selectedRow.usSales.unplaced.taxCents, selectedRow.outputCurrency),
                    },
                  )}
                </div>
              )}

              {selectedMixedBillsCount > 0 && (
                <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
                  {fill(
                    reportText(
                      'r.trr.mixed-equipment',
                      '{count} purchase bill(s) mix fixed-asset and ordinary lines and remain in Other input VAT until split.',
                    ),
                    { count: selectedMixedBillsCount },
                  )}
                </div>
              )}

              {selectedRow.changesSinceFiling && selectedRow.changesSinceFiling.length > 0 && (
                <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
                  {fill(
                    reportText(
                      'r.trr.post-filing-diff',
                      '{count} return box(es) changed since this registration was filed.',
                    ),
                    { count: selectedRow.changesSinceFiling.length },
                  )}
                </div>
              )}

              {selectedRow.engine === 'schedule_only' ? (
                <p className="text-xs text-[var(--muted)]">
                  {reportText(
                    'r.trr.schedule-only',
                    'This registration is tracked on the filing schedule; live return boxes are computed for Israeli VAT and US state sales-tax registrations.',
                  )}
                </p>
              ) : (
                <ReportSchedule<{ key: string; label: string; cents: number }>
                  caption={reportText('r.trr.boxes-caption', 'Computed return boxes in book currency')}
                  rows={selectedRow.boxes}
                  rowKey={b => b.key}
                  columns={[
                    {
                      header: reportText('r.trr.col.box', 'Return box'),
                      cell: b => `${b.key}. ${translateBoxLabel(b.label)}`,
                    },
                    {
                      header: reportText('r.trr.col.amount', 'Amount'),
                      align: 'right',
                      cell: b => renderMoney(b.cents, selectedRow.outputCurrency),
                    },
                  ]}
                />
              )}

              {selectedRow.ilVat && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-xl border border-[var(--line)] p-3">
                    <div className="text-[var(--muted)]">{reportText('r.trr.il.output', 'Output VAT')}</div>
                    <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.outputVatCents, selectedRow.outputCurrency)}</div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] p-3">
                    <div className="text-[var(--muted)]">{reportText('r.trr.il.equipment', 'Fixed-asset input VAT')}</div>
                    <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.fixedAssetInputVatCents, selectedRow.outputCurrency)}</div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] p-3">
                    <div className="text-[var(--muted)]">{reportText('r.trr.il.other-input', 'Other input VAT')}</div>
                    <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.otherInputVatCents, selectedRow.outputCurrency)}</div>
                  </div>
                </div>
              )}

              {selectedRow.usSales && selectedRow.usSales.byJurisdiction.length > 0 && (
                <ReportSchedule<{ name: string; taxCents: number }>
                  caption={reportText('r.trr.us-parts-caption', 'Saved jurisdiction tax breakdown')}
                  rows={[...selectedRow.usSales.byJurisdiction, ...(selectedRow.usSales.unsplitTaxCents ? [{ name: words('taxReturnsByRegistrationView.notSplitByJurisdiction'), taxCents: selectedRow.usSales.unsplitTaxCents }] : [])]}
                  rowKey={j => j.name}
                  columns={[
                    {
                      header: reportText('r.trr.col.jurisdiction', 'Jurisdiction part'),
                      cell: j => j.name,
                    },
                    {
                      header: reportText('r.trr.col.tax', 'Tax collected'),
                      align: 'right',
                      cell: j => renderMoney(j.taxCents, selectedRow.outputCurrency),
                    },
                  ]}
                />
              )}
            </div>
          )}
        </>
      )}
    </TaxReportFrame>
  );
}
