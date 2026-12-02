import React, { useEffect, useMemo, useState } from 'react';
import { Download, Printer, Receipt } from 'lucide-react';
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
import { runCommand } from '../../lib/runCommand';
import { formatCurrency, getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { withEquipment } from '../../lib/tax/ilVatEquipment';
import type { IlVatDocument } from '../../lib/tax/ilVatReturn';
import { placeState, type RegistrationKind, type TaxPlace } from '../../lib/tax/profile';
import type { UsSalesDocument } from '../../lib/tax/usSalesTaxReturn';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {
  buildReturnsByRegistration,
  type FiledTaxReturnRecord,
  type RegistrationReturnRow,
  type RegistrationReturnStatus,
} from '../../lib/tax/returnsByRegistration';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import TaxCapabilityNotice from './TaxCapabilityNotice';
import { fill, useReportText } from './useReportText';

const COLLECTIONS = ['invoices', 'bills', 'creditNotes', 'vendorCredits', 'customers', 'accounts'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMPTY_FILED: FiledTaxReturnRecord[] = [];

const inWorkspace = <T extends { workspaceId?: string }>(rows: T[] | undefined, workspaceId?: string | null) =>
  (rows || []).filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId);

function formatPlace(place: TaxPlace): string {
  const st = placeState(place);
  return [place.country, st, place.county, place.city].filter(Boolean).join(' · ');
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
  const Heading = embedded ? 'h2' : 'h1';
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

  const { loading } = useLedgerCollections(...COLLECTIONS);
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));
  const complete = dataHealth.ready && !capped;

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, getLocalDateISO);

  const [filedState, setFiledState] = useState<{
    workspaceId: string;
    returns: FiledTaxReturnRecord[] | null;
    error: string | null;
  }>({ workspaceId: '', returns: null, error: null });

  useEffect(() => {
    if (!workspaceId || isGuest) return undefined;
    let cancelled = false;
    runCommand<{ returns?: FiledTaxReturnRecord[] }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tax-returns`,
      method: 'GET',
    })
      .then(res => {
        if (!cancelled) setFiledState({ workspaceId, returns: res.returns || [], error: null });
      })
      .catch(err => {
        if (!cancelled) {
          setFiledState({
            workspaceId,
            returns: null,
            error: err instanceof Error ? err.message : 'Unable to read filed returns.',
          });
        }
      });
    return () => { cancelled = true; };
  }, [workspaceId, isGuest]);

  const filedReturns = isGuest
    ? EMPTY_FILED
    : filedState.workspaceId === workspaceId
      ? filedState.returns
      : null;
  const filedError = !isGuest && filedState.workspaceId === workspaceId ? filedState.error : null;

  const registrationOrder = useMemo(
    () => [workspace?.dimensions?.find(d => d.isWorld)?.id || 'world'],
    [workspace?.dimensions],
  );

  const { bills: eqBills, vendorCredits: eqVendorCredits } = useMemo(
    () => withEquipment(inWorkspace(bills, workspaceId), inWorkspace(vendorCredits, workspaceId), accounts),
    [bills, vendorCredits, accounts, workspaceId],
  );

  const validDates = DATE_RE.test(startDate) && DATE_RE.test(endDate) && startDate <= endDate;
  const provisional = loading || !complete || Boolean(filedError);

  const rows = useMemo(() => {
    if (!validDates) return [];
    const wsInvoices = inWorkspace(invoices, workspaceId);
    const wsCredits = inWorkspace(creditNotes, workspaceId);
    const wsCustomers = inWorkspace(customers, workspaceId);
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

  const renderMoney = (cents: number) => (
    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, currency)}</bdi>
  );

  const exportCsv = () => {
    const fmt = csvMoneyForBook(currency);
    const capability = taxCapabilityCsvValue('tax-returns-by-registration');
    downloadCsv(
      `tax-returns-by-registration-${startDate}-${endDate}.csv`,
      [
        'Registration Key', 'Holder', 'Kind', 'Number', 'Place', 'Filing Frequency',
        'Status', 'Documents', `Net Payable (${currency})`, 'Post-Filing Changes', 'Capability',
      ],
      rows.map(r => [
        r.key,
        r.holderLabel,
        r.kind,
        r.number,
        formatPlace(r.place),
        r.filing || '',
        r.status,
        r.documentCount,
        r.netPayableCents === null ? '' : fmt(r.netPayableCents),
        r.changesSinceFiling ? r.changesSinceFiling.length : '',
        capability,
      ]),
    );
  };

  const exportSelectedBoxesCsv = () => {
    if (!selectedRow || selectedRow.boxes.length === 0) return;
    const fmt = csvMoneyForBook(currency);
    const capability = taxCapabilityCsvValue('tax-returns-by-registration');
    downloadCsv(
      `tax-return-${selectedRow.kind}-${selectedRow.number}-${startDate}-${endDate}.csv`,
      ['Registration', 'Period Start', 'Period End', 'Box', 'Label', `Amount (${currency})`, 'Capability'],
      selectedRow.boxes.map(b => [
        selectedRow.key,
        startDate,
        endDate,
        b.key,
        b.label,
        fmt(b.cents),
        capability,
      ]),
    );
  };

  return (
    <section
      id="tax-returns-by-registration-sheet"
      data-print-root
      className="space-y-5"
      aria-labelledby="tax-returns-by-registration-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Heading id="tax-returns-by-registration-heading" className="text-lg font-black text-[var(--text)] flex items-center gap-2">
            <Receipt aria-hidden="true" size={18} className="text-[var(--brass)]" />
            {reportText('r.trr.title', 'Tax returns by registration')}
          </Heading>
          <p className="text-xs text-[var(--muted)] max-w-3xl">
            {reportText(
              'r.trr.subtitle',
              'Every tax registration in force for the period across your books and entity labels, with its open, ready, or filed status and box-by-box figures.',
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
            onClick={() => printElementById('tax-returns-by-registration-sheet')}
            disabled={rows.length === 0}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Printer aria-hidden="true" size={14} />
            {reportText('r.trr.print', 'Print')}
          </button>
        </div>
      </div>

      <TaxCapabilityNotice screenId="tax-returns-by-registration" profiles={workspace?.taxProfiles} />

      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} />

      {capped && (
        <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-[var(--muted)]">
          {reportText(
            'r.trr.capped',
            'Only part of the document history is loaded in the browser; return totals stay provisional and CSV export is disabled.',
          )}
        </div>
      )}

      {filedError && (
        <div role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-[var(--muted)]">
          {reportText(
            'r.trr.filed-error',
            'Filed return history could not be loaded from the server; open vs filed status is provisional until the connection recovers.',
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
      </div>

      {!validDates ? (
        <ReportEmptyState
          title={reportText('r.trr.invalid-dates', 'Choose a valid start and end date')}
          description={reportText('r.trr.invalid-dates-help', 'The start date must be on or before the end date.')}
        />
      ) : (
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
                  className={`text-start font-semibold underline-offset-2 hover:underline ${
                    selectedRow?.key === r.key ? 'text-[var(--brass)]' : 'text-[var(--text)]'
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
                  {r.changesSinceFiling && r.changesSinceFiling.length > 0 && (
                    <span className="text-xs text-amber-500">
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
              cell: r => (r.netPayableCents === null ? '—' : renderMoney(r.netPayableCents)),
            },
          ]}
        />
      )}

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
                  { start: startDate, end: endDate, status: statusLabel(selectedRow.status) },
                )}
              </p>
            </div>
            {selectedRow.boxes.length > 0 && (
              <button
                type="button"
                data-print-hide
                onClick={exportSelectedBoxesCsv}
                disabled={!complete}
                className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
              >
                <Download aria-hidden="true" size={14} />
                {reportText('r.trr.export-boxes', 'Export return boxes CSV')}
              </button>
            )}
          </div>

          {selectedRow.usSales && selectedRow.usSales.unplaced.documentCount > 0 && (
            <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text)]">
              {fill(
                reportText(
                  'r.trr.unplaced-warning',
                  '{count} US sale(s) under this seller have no destination state recorded ({net} net, {tax} tax) and remain outside state returns until placed.',
                ),
                {
                  count: selectedRow.usSales.unplaced.documentCount,
                  net: formatCurrency(selectedRow.usSales.unplaced.netCents, currency),
                  tax: formatCurrency(selectedRow.usSales.unplaced.taxCents, currency),
                },
              )}
            </div>
          )}

          {selectedRow.changesSinceFiling && selectedRow.changesSinceFiling.length > 0 && (
            <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text)]">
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
                  cell: b => `${b.key}. ${b.label}`,
                },
                {
                  header: reportText('r.trr.col.amount', 'Amount'),
                  align: 'right',
                  cell: b => renderMoney(b.cents),
                },
              ]}
            />
          )}

          {selectedRow.ilVat && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl border border-[var(--line)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.trr.il.output', 'Output VAT')}</div>
                <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.outputVatCents)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.trr.il.equipment', 'Fixed-asset input VAT')}</div>
                <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.fixedAssetInputVatCents)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] p-3">
                <div className="text-[var(--muted)]">{reportText('r.trr.il.other-input', 'Other input VAT')}</div>
                <div className="mt-1 font-bold text-[var(--text)]">{renderMoney(selectedRow.ilVat.otherInputVatCents)}</div>
              </div>
            </div>
          )}

          {selectedRow.usSales && selectedRow.usSales.byJurisdiction.length > 0 && (
            <ReportSchedule<{ name: string; taxCents: number }>
              caption={reportText('r.trr.us-parts-caption', 'Saved jurisdiction tax breakdown')}
              rows={selectedRow.usSales.byJurisdiction}
              rowKey={j => j.name}
              columns={[
                {
                  header: reportText('r.trr.col.jurisdiction', 'Jurisdiction part'),
                  cell: j => j.name,
                },
                {
                  header: reportText('r.trr.col.tax', 'Tax collected'),
                  align: 'right',
                  cell: j => renderMoney(j.taxCents),
                },
              ]}
            />
          )}
        </div>
      )}
    </section>
  );
}
