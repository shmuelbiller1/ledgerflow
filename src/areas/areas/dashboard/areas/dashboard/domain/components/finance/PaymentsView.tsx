import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import React, { useMemo, useState } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import { usePagedRows } from '../../hooks/usePagedRows';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency, parseLocalDate, cn, formatDate } from '../../lib/utils';

import { Search, Eye, Download, Paperclip, Printer, Undo2, X } from 'lucide-react';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useDialog } from '../../hooks/useDialog';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ListSavedFiltersMenu from '../ui/ListSavedFiltersMenu';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useReportText } from '../reporting/useReportText';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';
import ReturnedPaymentDialog from '../../areas/sales/ui/ReturnedPaymentDialog';

function withOccurrenceKeys<T>(items: T[], keyForItem: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const contentKey = keyForItem(item);
    const occurrence = occurrences.get(contentKey) ?? 0;
    occurrences.set(contentKey, occurrence + 1);
    return { item, key: JSON.stringify([contentKey, occurrence]) };
  });
}

function PaymentsView() {
  const t = useArea(financeWords);
  const reportText = useReportText();
  const role = useCurrentRole();
  // cheques (BE-13) are printed by the people who can pay bills
  const canPrintCheques = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const payments = useLedgerStore(s => s.payments);
  useLedgerStore(s => s.customers);
  useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const { loading } = useLedgerCollections('bills', 'customers', 'invoices', 'payments', 'vendors');
  const dataHealth = useScreenDataHealth(['bills', 'customers', 'invoices', 'payments', 'vendors']);
  const loadFailed = dataHealth.failedKeys.length > 0;
  const showLoading = loading && payments.length === 0 && dataHealth.loadingKeys.length > 0;
  // the paid document's number (the id's second half was shown: 'undefined' for most ids)
  // #642: the numbers are looked up from a map built once, not by searching every invoice and bill per allocation
  const numbers = useMemo(() => ({
    bill: new Map((bills || []).map(d => [d.id, d.number] as const)),
    invoice: new Map((invoices || []).map(d => [d.id, d.number] as const)),
  }), [bills, invoices]);
  const documentLabel = (alloc: { documentId: string; documentType: string }) =>
    (alloc.documentType === 'bill' ? numbers.bill : numbers.invoice).get(alloc.documentId) || `#${alloc.documentId.slice(0, 8)}`;
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openSales = useUIStore(s => s.setActiveTab);
  const [previewPaymentId, setPreviewPaymentId] = useKeptState<string | null>('payments.preview', null);
  const previewPayment = useMemo(() => previewPaymentId ? (payments || []).find(p => p.id === previewPaymentId) || null : null, [previewPaymentId, payments]);
  const [returnedPayment, setReturnedPayment] = useState<import("../../types").Payment | null>(null);
  const [filesPayment, setFilesPayment] = useState<import("../../types").Payment | null>(null);
  const filesDialog = useDialog(() => setFilesPayment(null), Boolean(filesPayment));
  
  const [searchTerm, setSearchTerm] = useKeptState('payments.search', '');

  const filteredPayments = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    // #642: each date is parsed once, not twice per comparison (a parse builds a time-zone formatter)
    return payments.filter(p => !term || `${p.contactName || p.contactId} ${p.method} ${p.reference || ''}`.toLowerCase().includes(term))
      .map(p => ({ p, t: parseLocalDate(p.date).getTime() }))
      .sort((a, b) => b.t - a.t)
      .map(x => x.p);
  }, [payments, searchTerm]);
  // #642: a year of payments draws its first page at once (printing draws them all)
  const paged = usePagedRows(filteredPayments, searchTerm);

  return (
    // A-276: w-full min-w-0, so the 800 px table scrolls inside its box on a phone instead of
    // blowing this flex item out to its content width and clipping off the edge
    <div className="w-full min-w-0 p-8 max-w-7xl mx-auto space-y-8 animate-in fade-in duration-500">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('paymentsView.register')} />
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-6">
        <div>
          <h1 className="text-4xl font-black tracking-tighter text-[var(--text)]">{t('paymentsView.paymentsRegister')}</h1>
          <p className="text-[var(--muted)] mt-2 font-medium">{t('paymentsView.globalLedgerSettledCapitalFlows')}</p>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-4 mb-8">
        <div className="relative flex-1 group">
          <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none">
            <Search aria-hidden="true" size={18} className="text-[var(--muted)] group-focus-within:text-[var(--brass-text)] transition-colors" />
          </div>
          <input aria-label={t('paymentsView.searchPaymentsEntityMethodReference')}
            type="text"
            placeholder={t('paymentsView.searchPaymentsEntityMethodReference2')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="input-field w-full pl-12 pr-4 py-4 bg-[var(--surface)] border border-[var(--line)] rounded-[24px] focus:outline-none focus:ring-4 focus:ring-[var(--focus)] focus:border-[var(--focus)] transition-all text-[var(--text)] font-medium placeholder:text-[var(--faint)] shadow-sm"
          />
        </div>
        <ListSavedFiltersMenu
          listId="payments"
          current={{ search: searchTerm }}
          onApply={payload => setSearchTerm(payload.search || '')}
          className="self-center"
        />
      </div>

      {showLoading ? <LoadingState what={t('paymentsView.payments2')} /> : (
      <div className="ledger-card p-1 rounded-xl overflow-hidden">
        <TanStackDataGrid
caption={t('paymentsView.paymentsRegister')}
data={paged.visible}
totalCount={payments.length}
pageSize={paged.visible.length}
getRowId={payment => payment.id}
columnScope="payments-register"
rowHeaderColumn="entity"
hidePaginationOnSinglePage
columnNames={[t('creditActionDialog.date'),t('paymentsView.entity'),t('paymentsView.methodRef'),t('creditActionDialog.amount'),t('paymentsView.allocations'),t('paymentsView.actions')]}
columnLabel={t('paymentsView.payments')}
enableGlobalFilter={false}
emptyState={loadFailed ? null : <EmptyState
                  title={t('paymentsView.noPaymentsRecorded')}
                  description={t('paymentsView.noPaymentsHint')}
                  actionLabel={t('paymentsView.goToSales')}
                  onAction={() => openSales('sales')}
                />}
filteredEmptyState={loadFailed ? null : <EmptyState
                  title={t('paymentsView.noPaymentsMatchSearch')}
                  description={t('paymentsView.tryAnotherPaymentSearch')}
                  actionLabel={t('paymentsView.clearSearch')}
                  onAction={() => setSearchTerm('')}
                />}
getRowProps={() => ({ className: "group hover:bg-[var(--ink)]/30 transition-all" })}
columns={[
{ id: 'date', header: reportText('r.rov.col.date', 'Date'), accessorFn: payment => payment.date, cell: ({ row: { original: payment } }) => (formatDate(payment.date)) },
{ id: 'entity', header: reportText('r.entity-2', 'Entity'), accessorFn: payment => payment.contactName, cell: ({ row: { original: payment } }) => (<div className="flex flex-col">
                      <span className="font-black text-[var(--text)] text-base tracking-tight">{payment.contactName || payment.contactId}</span>
                      <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-1">
                        {payment.direction === 'received' ? t('paymentsView.customer') : payment.direction === 'made' ? t('paymentsView.vendor') : t('paymentsView.entity')}
                      </span>
                    </div>) },
{ id: 'method-ref', header: reportText('r.col-method-ref', 'Method & Ref'), accessorFn: payment => payment.method, cell: ({ row: { original: payment } }) => (<div className="flex flex-col">
                      <span className="font-bold text-[var(--text)] capitalize">{stateWord(payment.method)}</span>
                      {payment.reference && (
                        <span className="text-xs font-mono text-[var(--muted)] mt-1">{payment.reference}</span>
                      )}
                      {payment.status === 'void' && (
                        <span className="text-xs font-semibold text-[var(--warn)] mt-1">
                          {payment.returnedByBank ? t('paymentsView.returnedOn', { date: formatDate(payment.returnedByBank.date) }) : t('paymentsView.undone')}
                        </span>
                      )}
                    </div>) },
{ id: 'amount', header: reportText('r.amount', 'Amount'), accessorFn: payment => payment.amountCents, cell: ({ row: { original: payment } }) => (<div className="text-end tabular-nums">{<span className={cn(
                      payment.direction === 'received' ? "text-[var(--pos)]" : "text-[var(--neg)]"
                    )}>
                      {payment.direction === 'received' ? '+' : '-'}{formatCurrency(payment.amountCents || 0, payment.currency)}
                    </span>}</div>) },
{ id: 'allocations', header: reportText('r.col-allocations', 'Allocations'), enableSorting: false, cell: ({ row: { original: payment } }) => (<div className="flex flex-col gap-1">
                      {payment.allocations && withOccurrenceKeys(payment.allocations, alloc => JSON.stringify([alloc.documentType, alloc.documentId, alloc.amountCents])).map(({ item: alloc, key }) => (
                        <span key={key} className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest bg-[var(--surface)] px-2 py-1 rounded-md border border-[var(--line)]">
                          {alloc.documentType}: {documentLabel(alloc)} ({formatCurrency(alloc.amountCents, payment.currency)})
                        </span>
                      ))}
                    </div>) },
{ id: 'actions', header: reportText('r.actions', 'Actions'), enableSorting: false, cell: ({ row: { original: payment } }) => (<div className="text-end tabular-nums">{<div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        aria-label={t('paymentsView.filesPayment', { reference: payment.reference || payment.contactName || payment.id })}
                        onClick={() => setFilesPayment(payment)}
                        className="p-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
                        title={t('paymentsView.attachedFiles')}
                      >
                        <Paperclip aria-hidden="true" size={16} />
                      </button>
                      <button aria-label={t('paymentsView.previewPdfReceipt')}
                        onClick={() => setPreviewPaymentId(payment.id)}
                        className="p-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
                        title={t('paymentsView.previewPdfReceipt')}
                      >
                        <Eye aria-hidden="true" size={16} />
                      </button>
                      <button aria-label={t('paymentsView.downloadPdfReceipt')}
                        onClick={() => downloadDocumentPdf('payment', payment.id, currentWorkspaceId || 'default', `receipt_${payment.number || payment.id}.pdf`)}
                        className="p-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
                        title={t('paymentsView.downloadPdfReceipt')}
                      >
                        <Download aria-hidden="true" size={16} />
                      </button>
                      {canPrintCheques && payment.direction === 'made' && payment.status !== 'void' && (
                        <button type="button" aria-label={t('paymentsView.printCheque', { contactName: payment.contactName || t('paymentsView.vendor2') })}
                          onClick={() => downloadDocumentPdf('cheque', payment.id, currentWorkspaceId || 'default', `cheque_${payment.reference || payment.number || payment.id}.pdf`)}
                          className="p-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
                          title={t('paymentsView.printChequeUsLetterCheque')}>
                          <Printer aria-hidden="true" size={16} />
                        </button>
                      )}
                      {canPrintCheques && payment.status !== 'void' && payment.status !== 'draft' && (
                        <button type="button" aria-label={t('paymentsView.returnedByBank', { contactName: payment.contactName || payment.contactId })}
                          onClick={() => setReturnedPayment(payment)}
                          className="p-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
                          title={t('returnedPaymentDialog.title')}>
                          <Undo2 aria-hidden="true" size={16} />
                        </button>
                      )}
                    </div>}</div>) }
]}
/>
        <ShowMoreRows shown={paged.visible.length} total={paged.total} noun={t('paymentsView.payments2')} onMore={paged.more} onAll={paged.all} />
      </div>
      )}

      {previewPayment && (
        <PdfPreviewModal
          isOpen={!!previewPayment}
          onClose={() => setPreviewPaymentId(null)}
          title={t('paymentsView.paymentReceipt', { number: previewPayment.number || previewPayment.id })}
          documentType="payment"
          documentId={previewPayment.id}
          workspaceId={currentWorkspaceId || 'default'}
          filename={`receipt_${previewPayment.number || previewPayment.id}.pdf`}
        />
      )}

      {returnedPayment && <ReturnedPaymentDialog payment={returnedPayment} onClose={() => setReturnedPayment(null)} />}

      {filesPayment && (
        <div
          {...filesDialog.dialogProps}
          className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-4"
        >
          <div
            className="w-full max-w-xl rounded-xl bg-[var(--surface)] border border-[var(--line)] shadow-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
              <h2 id={filesDialog.titleId} className="text-sm font-bold text-[var(--text)]">
                {t('paymentsView.paymentFiles', { reference: filesPayment.reference || filesPayment.contactName || filesPayment.id })}
              </h2>
              <button
                type="button"
                aria-label={t('paymentsView.closePaymentFiles')}
                onClick={() => setFilesPayment(null)}
                className="dialog-close p-1.5 rounded text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>
            <AttachmentsPanel
              target={{
                collection: 'payments',
                id: filesPayment.id,
                label: `Payment ${filesPayment.reference || filesPayment.number || filesPayment.id}`.trim(),
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default function PaymentsViewScreen() {
  return <LinkedRecordBoundary types={['payment']}><PaymentsView /></LinkedRecordBoundary>;
}
