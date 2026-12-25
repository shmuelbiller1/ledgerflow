import { ClearSearchButton } from '../ui/ClearSearchButton';
import { RowTable } from '../ui/RowTable';
import { fill, useReportText } from './useReportText';
import { useDialog } from '../../hooks/useDialog';
import React, { useState, useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useServerOperationalReport, collectionStamp } from '../../hooks/useServerOperationalReport';
import { currencyChartValue, formatCurrency, getCurrencyFractionDigits, getLocalDateISO } from '../../lib/utils';
import { AGING_BUCKETS, computePartyAging, daysOverdue, emptyAging, outstandingBaseCents, type AgingBucketKey, type PartyAgingRow } from '../../lib/aging';
import { calculateAmountDue } from '../../lib/documentMath';
import { FileText, ArrowLeft, Download, ChevronRight, Users, Clock, Search, ArrowUpDown } from 'lucide-react';
import { toast } from 'sonner';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { downloadCsv, labelFilterCsvRows } from '../../lib/csvExport';
import { useUIStore } from '../../stores/useUIStore';
import { useBrowserProvenance } from '../../hooks/useBrowserProvenance';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { ReportProvenanceNote } from './ReportProvenanceNote';
import { useReportDates } from './useReportDates';
import { useReportLabelFilter } from './ReportLabelFilter';
import { scopeDocumentsToLabel } from '../../lib/reportLabelScope';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { formatRegisteredReportNote } from '../../server/reports/registry/formatters';
import type { ReportNote } from '../../server/reports/registry/types';
import { registeredReportsWords } from '../../locales/both/registered-reports';

interface PartyAgingReportViewProps {
  side: 'customer' | 'vendor';
}

interface PartyAgingResponse {
  rows: PartyAgingRow[];
  notes?: readonly ReportNote[];
}


export default function PartyAgingReportView({ side }: PartyAgingReportViewProps) {
  const t = useArea(reportingWords);
  useArea(registeredReportsWords);
  const locale = useUIStore(s => s.language);
  const reportText = useReportText();
  const bucketNames: Record<string, string> = { current: reportText('r.bucket.current', 'Current'), d1_30: reportText('r.bucket.d1_30', '1–30 days'), d31_60: reportText('r.bucket.d31_60', '31–60 days'), d61_90: reportText('r.bucket.d61_90', '61–90 days'), d90plus: reportText('r.bucket.d90plus', 'Over 90 days') };
  const bucketName = (key: string, label: string) => bucketNames[key] ?? label;
  const reportDates = useReportDates();
  const isCustomer = side === 'customer';
  const rowId = (partyId: string) => `aging-row-${side}-${partyId}`;
  const openDrillDown = (partyId: string, opener: HTMLElement) => {
    // Give useDialog the actual opener to restore, including when a browser doesn't focus on
    // click. Its cleanup restores focus once; a second scheduled focus can steal the next Tab.
    opener.focus();
    setSelectedPartyId(partyId);
  };
  const closeDrillDown = () => setSelectedPartyId(null);
  
  // Get data from store
  const rawCustomers = useLedgerStore(s => s.customers) || [];
  const rawVendors = useLedgerStore(s => s.vendors) || [];
  const rawInvoices = useLedgerStore(s => s.invoices) || [];
  const rawBills = useLedgerStore(s => s.bills) || [];
  const creditNotes = useLedgerStore(s => s.creditNotes) || [];
  const vendorCredits = useLedgerStore(s => s.vendorCredits) || [];
  const transactions = useLedgerStore(s => s.transactions) || [];
  // N-12: the documents behind an aging row open themselves, add up to the row, and say when the list is partial
  const openRecord = useUIStore(s => s.openRecord);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currency = useBookCurrency();
  const keys = isCustomer ? ['customers', 'invoices'] as const : ['vendors', 'bills'] as const;
  useLedgerCollections(isCustomer ? 'customers' : 'vendors', isCustomer ? 'invoices' : 'bills');
  useLedgerCollections(isCustomer ? 'creditNotes' : 'vendorCredits');
  const health = useScreenDataHealth(keys);
  const provenance = useBrowserProvenance(keys, false);
  const docsPartial = provenance.completeness !== 'complete';

  const parties = isCustomer ? rawCustomers : rawVendors;
  const documents = isCustomer ? rawInvoices : rawBills;
  // EU-E4: one label's documents only. The filter is gated on completeness everywhere — once the
  // document history is partial it is off (and the control hidden), so a partial ledger never shows
  // scoped figures with no control left to clear (Codex P2 on #1160).
  const labelNodes = useLedgerStore(s => s.dimensionNodes);
  const { filter: labelFilter, control: labelControl, dimensions: labelDimensions } = useReportLabelFilter();
  const effectiveFilter = docsPartial ? null : labelFilter;
  const scopedDocuments = useMemo(
    () => scopeDocumentsToLabel<(typeof documents)[number]>(documents, effectiveFilter, labelNodes || []),
    [documents, effectiveFilter, labelNodes],
  );

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);

  // Sorting state
  const [sortBy, setSortBy] = useState<'partyName' | AgingBucketKey | 'total'>('partyName');
  const today = getLocalDateISO();
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const agingUrl = workspaceId ? `/api/v1/reports/party-aging?${new URLSearchParams({ workspaceId, side, asOfDate: today })}` : '';
  // EU-E4: the server's aging has no label in it — while a label is chosen, only the scoped browser rows are shown
  const serverReport = useServerOperationalReport<PartyAgingResponse>(
    !effectiveFilter && Boolean(workspaceId),
    agingUrl,
    `${workspaceId}:${side}:${today}:${currency}:${collectionStamp(parties, documents, creditNotes, vendorCredits, transactions)}`,
    body => {
      if (!Array.isArray(body.rows)) return undefined;
      return {
        rows: body.rows as PartyAgingRow[],
        ...(Array.isArray(body.notes) ? { notes: body.notes as ReportNote[] } : {}),
      };
    },
  );
  const serverRows = serverReport?.rows ?? null;
  const agingNotes = !effectiveFilter ? serverReport?.notes ?? [] : [];

  // open documents with something still owed (src/lib/aging.ts, shared with the /aging API; L-159)
  const outstandingDocs = useMemo(() => scopedDocuments.filter(doc => outstandingBaseCents(doc, side, currency) > 0), [scopedDocuments, side, currency]);
  const localAgingRows: PartyAgingRow[] = useMemo(() => computePartyAging(parties, scopedDocuments, side, today, currency), [parties, scopedDocuments, side, today, currency]);
  const agingRows = effectiveFilter ? localAgingRows : serverRows || localAgingRows;
  const partial = docsPartial && !serverRows;
  const canShowFigures = Boolean(serverRows) || health.ready;

  // Search filter and Sorting
  const sortedAndFilteredRows = useMemo(() => {
    const filtered = agingRows.filter(row => 
      row.partyName.toLowerCase().includes(searchTerm.toLowerCase())
    );

    return [...filtered].sort((a, b) => {
      const value = (r: PartyAgingRow) => (sortBy === 'partyName' ? r.partyName : sortBy === 'total' ? r.total : r.buckets[sortBy]);
      let valA = value(a);
      let valB = value(b);

      if (typeof valA === 'string') {
        valA = valA.toLowerCase();
        valB = (valB as string).toLowerCase();
      }

      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
  }, [agingRows, searchTerm, sortBy, sortOrder]);

  // Totals
  const bucketTotals = useMemo(() => sortedAndFilteredRows.reduce((sum, r) => {
    for (const b of AGING_BUCKETS) sum[b.key] += r.buckets[b.key];
    return sum;
  }, emptyAging()), [sortedAndFilteredRows]);
  const grandTotal = useMemo(() => sortedAndFilteredRows.reduce((sum, r) => sum + r.total, 0), [sortedAndFilteredRows]);

  // Selected party documents for drill down
  const selectedParty = parties.find(p => p.id === selectedPartyId);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeDrillDown, !!(canShowFigures && selectedPartyId && selectedParty));
  const selectedPartyDocs = useMemo(() => {
    return selectedPartyId
      ? outstandingDocs.filter(d => {
          const matchId = isCustomer ? (d as typeof d & { customerId?: string; vendorId?: string }).customerId : (d as typeof d & { customerId?: string; vendorId?: string }).vendorId;
          return matchId === selectedPartyId;
        })
      : [];
  }, [selectedPartyId, outstandingDocs, isCustomer]);

  const handleSort = (field: typeof sortBy) => {
    if (sortBy === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
  };

  const exportToCSV = () => {
    if (partial || !canShowFigures) return;
    const decimal = (minor: number) => currencyChartValue(minor, currency).toFixed(getCurrencyFractionDigits(currency));
    const headers = [isCustomer ? 'Customer' : 'Vendor', ...AGING_BUCKETS.map(b => b.key === 'current' ? 'Current' : `${b.label} overdue`), 'Total Outstanding'];
    const disclosureRows = agingNotes.map(note => [formatRegisteredReportNote(note, locale, currency), ...Array.from({ length: headers.length - 1 }, () => '')]);
    // RCC-1: the rows are one label's documents while a filter is on, and the file says so
    downloadCsv(`${isCustomer ? 'ar' : 'ap'}_aging_report.csv`, headers,
      [...sortedAndFilteredRows.map(r => [r.partyName, ...AGING_BUCKETS.map(b => decimal(r.buckets[b.key])), decimal(r.total)]), ...disclosureRows, ...labelFilterCsvRows(headers.length, effectiveFilter, labelDimensions)]);
    toast.success(t('partyAgingReportView.agingReportExportedSuccessfullyCsv'));
  };

  return (
    <div className="space-y-6">
      {/* Title Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-[var(--text)] tracking-tight flex items-center gap-2">
            <Clock aria-hidden="true" className="w-6 h-6 text-[var(--brass-text)]" />
            {isCustomer ? reportText('r.accounts-receivable-ar-aging', 'Accounts Receivable (AR) Aging') : reportText('r.accounts-payable-ap-aging', 'Accounts Payable (AP) Aging')}
          </h2>
          <p className="text-sm text-[var(--muted)] dark:text-[var(--faint)]">
            {reportText('r.aging-schedule-of-outstanding', 'Aging schedule of outstanding ')}{isCustomer ? reportText('r.customer-invoices', 'customer invoices') : reportText('r.vendor-bills', 'vendor bills')} {reportText('r.grouped-by-days-past-the-due-date-in-the-base-cu', 'grouped by days past the due date, in the base currency.')}
          </p>
          <p className="text-sm text-[var(--muted)]">{fill(reportText('r.aging-current-date', 'Current unpaid balances on {day}, across all documents. Changing the report period does not change this aging.'), { day: reportDates.dateText(today) })}</p>
        </div>
        <div className="flex items-center gap-2">
          {/* EU-E4: hidden, not ignored, when the document history is incomplete */}
          {!docsPartial && labelControl}
          <button
            type="button"
            onClick={exportToCSV}
            disabled={partial || !canShowFigures}
            className="min-h-11 px-4 py-2 bg-[var(--surface)] hover:bg-[var(--elevated)] dark:bg-[var(--surface)] dark:hover:bg-[var(--surface)] text-[var(--text)] font-semibold rounded-lg flex items-center gap-2 text-sm shadow-sm transition-colors border border-[var(--line)]"
          >
            <Download aria-hidden="true" className="w-4 h-4" />
            {reportText('r.export-csv', 'Export CSV')}
          </button>
        </div>
      </div>

      {!serverRows && <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} />}
      {!canShowFigures && health.loadingKeys.length > 0 && <p role="status">{reportText('r.loading-aging-documents', 'Loading documents for this aging report…')}</p>}
      {partial && <ReportProvenanceNote provenance={provenance} />}
      {canShowFigures && <>
      {/* Visual Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <div className="bg-[var(--panel)] p-4 rounded-xl border border-[var(--line)]">
          <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider block">{reportText('r.total-outstanding', 'Total Outstanding')}</span>
          <span className="text-xl font-mono font-black text-[var(--text)] tracking-tight block mt-1">
            <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(grandTotal, currency)}</bdi>
          </span>
        </div>
        {AGING_BUCKETS.map((b, i) => (
          <div key={b.key} className="bg-[var(--panel)] p-4 rounded-xl border border-[var(--line)]">
            <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider block">{b.key === 'current' ? reportText('r.not-yet-due', 'Not yet due') : fill(reportText('r.bucket-overdue', '{bucket} overdue'), { bucket: bucketName(b.key, b.label) })}</span>
            <span className={`text-xl font-mono font-black tracking-tight block mt-1 ${['text-[var(--pos)]', 'text-[var(--warn)]', 'text-[var(--warn)]', 'text-[var(--warn)]', 'text-[var(--neg)]'][i]}`}>
              <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(bucketTotals[b.key], currency)}</bdi>
            </span>
          </div>
        ))}
      </div>

      {/* Main Filter & Table area */}
      <div className="bg-[var(--panel)] rounded-xl border border-[var(--line)] overflow-hidden">
        <div className="p-4 border-b border-[var(--line)] flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="relative w-full sm:max-w-xs">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
              <Search aria-hidden="true" className="h-4 w-4 text-[var(--muted)]" />
            </span>
            <input aria-label={isCustomer ? reportText('r.search-customer', 'Search by customer') : reportText('r.search-vendor', 'Search by vendor')}
              type="text"
              placeholder={isCustomer ? reportText('r.search-customer-dots', 'Search by customer...') : reportText('r.search-vendor-dots', 'Search by vendor...')}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="input-field min-h-11 w-full pl-9 pr-4 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <RowTable
caption={isCustomer ? reportText('r.receivables-aging-by-customer', 'Receivables aging by customer') : reportText('r.payables-aging-by-vendor', 'Payables aging by vendor')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left border-collapse"}
headRowClassName={''}
headerRowClassName={"bg-[var(--surface)]/50 border-b border-[var(--line)] text-xs font-bold text-[var(--muted)] uppercase tracking-wider"}
bodyClassName={"divide-y divide-[var(--line)] text-sm"}
rows={sortedAndFilteredRows}
rowKey={row => row.partyId}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"hover:bg-[var(--elevated)]/40 cursor-pointer transition-colors group focus-visible:outline-2 focus-visible:outline-offset-[-2px]"}
rowProps={row => ({ "id": rowId(row.partyId), "onClick": e => openDrillDown(row.partyId, e.currentTarget), "onKeyDown": e => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    openDrillDown(row.partyId, e.currentTarget);
                  }, "tabIndex": 0, "aria-label": fill(isCustomer ? reportText('r.open-customer-aging', 'Open the customer aging detail for {name}') : reportText('r.open-vendor-aging', 'Open the vendor aging detail for {name}'), { name: row.partyName }) })}
emptyRow={<tr>
                  <td data-report-empty-state colSpan={AGING_BUCKETS.length + 3} className="p-8 text-center text-[var(--muted)] dark:text-[var(--faint)]">
                    {partial
                      ? (isCustomer ? reportText('r.partial-invoices', 'Loaded invoice history is incomplete. Clear the search, then load full invoice history before treating this report as empty; an open document may be outside the loaded records.') : reportText('r.partial-bills', 'Loaded bill history is incomplete. Clear the search, then load full bill history before treating this report as empty; an open document may be outside the loaded records.'))
                      : (isCustomer ? reportText('r.empty-receivables', 'No outstanding receivables found matching criteria. Clear the search to see every party, or record an open customer invoice in Sales; this report reads saved documents.') : reportText('r.empty-payables', 'No outstanding payables found matching criteria. Clear the search to see every party, or record an open vendor bill in Purchases; this report reads saved documents.'))}
                    {searchTerm.trim() && <ClearSearchButton onClear={() => setSearchTerm('')} />}
                  </td>
                </tr>}
footer={sortedAndFilteredRows.length > 0 && <><tr className="bg-[var(--surface)]/30 font-bold text-[var(--text)] border-t border-[var(--line)]">
                  <td className="p-4">{reportText('r.grand-total', 'Grand Total')}</td>
                  {AGING_BUCKETS.map(b => <td key={b.key} className="p-4 text-right font-mono"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(bucketTotals[b.key], currency)}</bdi></td>)}
                  <td className="p-4 text-right font-mono text-lg"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(grandTotal, currency)}</bdi></td>
                  <td></td>
                </tr></>}
columns={[
{ header: <><button type="button" className="min-h-11" onClick={() => handleSort('partyName')}><span className="flex items-center gap-1">
                    {isCustomer ? reportText('r.customer', 'Customer') : reportText('r.vendor', 'Vendor')}
                    <ArrowUpDown aria-hidden="true" className="w-3 h-3 text-[var(--muted)]" />
                  </span></button>{' '}<span className="hidden print:inline">{isCustomer ? reportText('r.customer', 'Customer') : reportText('r.vendor', 'Vendor')}</span></>, headClassName: "p-4 cursor-pointer hover:bg-[var(--elevated)] transition-colors", className: "p-4 font-semibold text-[var(--text)] flex items-center gap-2", cell: row => (<><Users aria-hidden="true" className="w-4 h-4 text-[var(--muted)]" />
                    {row.partyName}</>) },
{ over: AGING_BUCKETS, head: b => (<><button type="button" className="min-h-11" onClick={() => handleSort(b.key)}><span className="flex items-center justify-end gap-1">
                      {bucketName(b.key, b.label)}
                      <ArrowUpDown aria-hidden="true" className="w-3 h-3 text-[var(--muted)]" />
                    </span></button>{' '}<span className="hidden print:inline">{bucketName(b.key, b.label)}</span></>), headClassName: "p-4 text-right cursor-pointer hover:bg-[var(--elevated)] transition-colors", className: "p-4 text-right font-mono text-[var(--muted)]", cell: (row, b) => (<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{row.buckets[b.key] > 0 ? formatCurrency(row.buckets[b.key], currency) : '-'}</bdi>) },
{ header: <><button type="button" className="min-h-11" onClick={() => handleSort('total')}><span className="flex items-center justify-end gap-1">
                    {reportText('r.total-outstanding', 'Total Outstanding')}
                    <ArrowUpDown aria-hidden="true" className="w-3 h-3 text-[var(--muted)]" />
                  </span></button>{' '}<span className="hidden print:inline">{reportText('r.total-outstanding', 'Total Outstanding')}</span></>, headClassName: "p-4 text-right cursor-pointer hover:bg-[var(--elevated)] transition-colors", className: "p-4 text-right font-mono font-bold text-[var(--text)]", cell: row => (<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(row.total, currency)}</bdi>) },
{ header: <span className="sr-only">{reportText('r.actions', 'Actions')}</span>, headClassName: "p-4 w-10", className: "p-4 text-right", cell: row => (<button type="button" aria-label={fill(reportText('r.open-name', 'Open {name}'), { name: row.partyName })} onClick={e => { e.stopPropagation(); openDrillDown(row.partyId, e.currentTarget); }} className="min-h-11 min-w-11 inline-flex items-center justify-center p-1 rounded-md">
                      <ChevronRight aria-hidden="true" className="w-4 h-4 text-[var(--muted)] group-hover:text-[var(--text)] transition-colors" />
                    </button>) }
]}
/>
        </div>
      </div>

      {canShowFigures && agingNotes.length > 0 ? (
        <div className="space-y-1 text-xs text-[var(--muted)]">
          {agingNotes.map(note => (
            <p key={`${note.kind}:${note.side}:${note.openCreditsCents}:${note.netTotalCents}`}>
              {formatRegisteredReportNote(note, locale, currency)}
            </p>
          ))}
        </div>
      ) : null}

      </>}

      {/* Drill-down Drawer */}
      {canShowFigures && selectedPartyId && selectedParty && (
        <div {...overlayDialogProps} className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs">
          <div className="bg-[var(--panel)] w-full max-w-2xl h-full shadow-2xl flex flex-col border-l border-[var(--line)]">
            {/* Drawer Header */}
            <div className="p-6 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]/50">
              <div>
                <button
                  onClick={closeDrillDown}
                  className="flex items-center gap-1 text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline font-bold mb-1"
                >
                  <ArrowLeft aria-hidden="true" className="w-3 h-3" /> {reportText('r.back-to-aging-schedule', 'Back to Aging Schedule')}
                </button>
                <h3 id={overlayTitleId} className="text-xl font-black text-[var(--text)]">
                  {reportText('r.outstanding-ledger', 'Outstanding Ledger: ')}{selectedParty.name}
                </h3>
              </div>
              <button
                onClick={closeDrillDown}
                className="px-3 py-1.5 bg-[var(--elevated)] hover:bg-[var(--elevated)] dark:bg-[var(--surface)] dark:hover:bg-[var(--surface)] text-[var(--text)] text-xs font-semibold rounded-lg"
              >
                {reportText('r.close', 'Close')}
              </button>
            </div>

            {/* Document list */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {selectedPartyDocs.map(doc => {
                const docTotal = doc.amountCents || 0;
                const owed = calculateAmountDue(doc);
                const overdue = daysOverdue(doc, today);

                return (
                  <div 
                    key={doc.id}
                    className="p-4 border border-[var(--line)] rounded-xl bg-[var(--surface)]/30 flex items-center justify-between"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <FileText aria-hidden="true" className="w-4 h-4 text-[var(--brass-text)]" />
                        <span className="font-bold text-[var(--text)]">
                          #{doc.number || doc.id.slice(0, 8).toUpperCase()}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[var(--warn-soft)] text-[var(--warn)] uppercase tracking-wider">
                          {overdue > 0 ? fill(reportText('r.n-days-overdue', '{n} days overdue'), { n: overdue }) : reportText('r.not-yet-due', 'Not yet due')}
                        </span>
                      </div>
                      <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                        {reportText('r.date', 'Date: ')}{doc.date?.slice(0, 10)} {reportText('r.due-date', '| Due Date: ')}{doc.dueDate || doc.date?.slice(0, 10)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-lg font-mono font-black text-[var(--text)]">
                        <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(owed, doc.currency)}</bdi>
                      </div>
                      <button type="button" className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
                        onClick={() => { setSelectedPartyId(null); openRecord({ type: isCustomer ? 'invoice' : 'bill', id: doc.id }); }}>
                        {reportText('r.open', 'Open')}<span className="sr-only"> {isCustomer ? reportText('r.invoice', 'invoice') : reportText('r.bill', 'bill')} {doc.number || doc.id}</span>
                      </button>
                      <div className="text-xs text-[var(--muted)]">
                        {reportText('r.total-sp', 'Total ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(docTotal, doc.currency)}</bdi> {reportText('r.still-owed', '| Still owed ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(owed, doc.currency)}</bdi>
                      </div>
                    </div>
                  </div>
                );
              })}

              {selectedPartyDocs.length === 0 && (
                <div className="text-center py-12 text-[var(--muted)]">
                  {reportText('r.no-unpaid-records-found', 'No unpaid records found.')}
                </div>
              )}
              {selectedPartyDocs.length > 0 && (
                <div className="flex items-center justify-between border-t border-[var(--line)] pt-3 text-sm font-semibold">
                  <span>{fill(selectedPartyDocs.length === 1 ? reportText('r.still-owed-one', 'Still owed in all ({n} document, in the base currency)') : reportText('r.still-owed-many', 'Still owed in all ({n} documents, in the base currency)'), { n: selectedPartyDocs.length })}</span>
                  <span className="font-mono"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(selectedPartyDocs.reduce((sum, d) => sum + outstandingBaseCents(d, side, currency), 0), currency)}</bdi></span>
                </div>
              )}
              {docsPartial && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{isCustomer ? reportText('r.part-invoices-loaded', 'Only part of the invoices is loaded on this screen, so this list and the row may be short. Load the full history to be sure.') : reportText('r.part-bills-loaded', 'Only part of the bills is loaded on this screen, so this list and the row may be short. Load the full history to be sure.')}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
