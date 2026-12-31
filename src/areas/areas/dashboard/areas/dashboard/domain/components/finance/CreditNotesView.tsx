import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useKeptState } from '../../hooks/useKeptState';
import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { CreditNote, VendorCredit } from '../../types';
import CreditActionDialog from './CreditActionDialog';
import ApplyCreditsButton from './ApplyCreditsButton';
import type { CreditActionTarget } from './CreditActionDialog';
import { EmptyState } from '../ui/EmptyState';
import { Money } from '../ui/Money';
import { Plus, Users, Building2, RotateCcw, Eye, Download, Paperclip } from 'lucide-react';
import { formatDate, formatDecimal, getLocalDateISO, readAmountCents } from '../../lib/utils';
import { toast } from 'sonner';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { creditTaxFrom } from '../../areas/tax/domain/taxCodes';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { LoadingState } from '../ui/LoadingState';
import { SaveRetryBanner } from '../ui/SaveRetryBanner';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { Labelled } from '../ui/Labelled';
import InlineEdit from '../ui/InlineEdit';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { nextDocumentNumber } from '../../services/documentNumbers';
import { suggestionsFrom } from '../../lib/inlineEdit';
import type { ChartAccount } from '../../types';
import { creditDateEditable, billedAccounts, duplicateNumber, isVendorCreditAccount } from '../../lib/creditEdits';
import { creditInvoiceLineId } from '../../areas/accounting/domain/creditSource';
import { returnableLines, returnProblem } from '../../lib/salesReturns';
import ReturnedGoodsFields from './ReturnedGoodsFields';
import VendorReturnFields from './VendorReturnFields';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { returnableBillLines, vendorReturnLines, vendorReturnProblem } from '../../lib/vendorReturns';
import { useReportText } from '../reporting/useReportText';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { useOlderEntries } from '../../hooks/useOlderEntries';
import { OlderEntriesNote } from '../common/OlderEntriesNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

function CreditNotesView() {
  const t = useArea(financeWords);
  const reportText = useReportText();
  const [activeTab, setActiveTab] = useState<'customer' | 'vendor'>('customer');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [filesFor, setFilesFor] = useState<{ workspaceId: string; key: string } | null>(null);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const filesWorkspaceId = currentWorkspaceId || '';
  const filesOpen = (key: string) => filesFor?.workspaceId === filesWorkspaceId && filesFor.key === key;
  const toggleFiles = (key: string) => setFilesFor(current =>
    current?.workspaceId === filesWorkspaceId && current.key === key ? null : { workspaceId: filesWorkspaceId, key },
  );
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const creditNotes = useLedgerStore(s => s.creditNotes || []);
  const vendorCredits = useLedgerStore(s => s.vendorCredits || []);
  const [previewCreditNoteKey, setPreviewCreditNoteKey] = useKeptState<string | null>('creditNotes.preview', null);
  const previewCreditNote = useMemo<((CreditNote | VendorCredit) & { pdfKind?: 'vendorCredit' }) | null>(() => {
    if (!previewCreditNoteKey) return null;
    if (previewCreditNoteKey.startsWith('vendorCredit:')) {
      const id = previewCreditNoteKey.slice('vendorCredit:'.length);
      const vc = vendorCredits.find(item => item.id === id);
      return vc ? { ...vc, pdfKind: 'vendorCredit' as const } : null;
    }
    const id = previewCreditNoteKey.slice('creditNote:'.length);
    return creditNotes.find(item => item.id === id) || null;
  }, [previewCreditNoteKey, creditNotes, vendorCredits]);
  const invoices = useLedgerStore(s => s.invoices || []);
  const bills = useLedgerStore(s => s.bills || []);
  const { loading } = useLedgerCollections('bills', 'creditNotes', 'customers', 'invoices', 'vendorCredits', 'vendors');
  const dataHealth = useScreenDataHealth(['bills', 'creditNotes', 'customers', 'invoices', 'vendorCredits', 'vendors']);
  const workspaceCurrency = useBookCurrency();

  const { addEntity, updateEntity, lastSaveFailure, retryLastSave, dismissSaveFailure } = useEntityOperations();
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const reasonSuggestions = suggestionsFrom([...creditNotes, ...vendorCredits], c => c.reason);
  // the next number of the series, from the server (they were random 4-digit numbers that could repeat)
  const allocate = async (type: 'creditNote' | 'vendorCredit') => {
    try {
      return await nextDocumentNumber(currentWorkspaceId || '', type);
    } catch (err) {
      toast.error(t('creditNotesView.notSavedNoDocumentNumber'), { description: err instanceof Error ? err.message : String(err) });
      return null;
    }
  };
  const [creditAction, setCreditAction] = useState<CreditActionTarget | null>(null);
  const usable = (c: CreditNote | VendorCredit) => (c.status === 'open' || c.status === 'partially_applied') && (c.remainingCents ?? c.amountCents) > 0;

  // Form State
  const [customerId, setCustomerId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [invoiceLineId, setInvoiceLineId] = useState('');
  // the goods a sale of a closed year took out can come back too
  const older = useOlderEntries(useMemo(() => (invoiceId ? { kind: 'invoice', id: invoiceId } : null), [invoiceId]));
  const transactions = older.entries;
  // BF-06: how many of each stock line of the credited invoice came back
  const [returned, setReturned] = useState<Record<string, string>>({});
  const [billId, setBillId] = useState('');
  // BF-07: units sent back per line of the credited bill
  const [sentBack, setSentBack] = useState<Record<number, string>>({});
  const [amountStr, setAmountStr] = useState('');
  // HARD-10: the cost account a supplier's credit lowers; empty: the credited bill's own
  const [costAccountId, setCostAccountId] = useState('');
  const accounts = useLedgerStore(s => s.accounts);
  const labelled = (a: ChartAccount) => ({ value: a.id, label: a.code ? `${a.code} – ${a.name}` : a.name, archived: a.archived === true });
  // SF-11: also an asset the credited bill bought
  const costAccountsFor = (ofBill?: string) => {
    const billed = billedAccounts(bills.find(b => b.id === ofBill)?.splits);
    return accounts.filter(a => isVendorCreditAccount(a, billed)).map(labelled);
  };
  const costAccountName = (id?: string) => { const found = id ? accounts.find(a => a.id === id) : undefined; return found && labelled(found).label; };
  const [reason, setReason] = useState('');
  const [dateStr, setDateStr] = useState(() => getLocalDateISO(new Date()));
  const [baseDateStr] = useState(dateStr);
  const [saving, setSaving] = useState(false);
  // one save at a time (a double click made two credit notes)
  const once = (save: (e: React.FormEvent) => Promise<void>) => async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try { await save(e); } catch { /* already reported; the form stays open */ } finally { setSaving(false); }
  };

  // MU-01: a credit is typed in its own currency (the credited invoice's or bill's, else the books'), so a
  // yen credit is whole yen and a dinar credit has three decimals, not a fixed two
  const creditCurrency = (activeTab === 'customer' ? invoices.find(i => i.id === invoiceId)?.currency : bills.find(b => b.id === billId)?.currency) || workspaceCurrency;
  const typedCents = () => readAmountCents(amountStr, { currency: creditCurrency }) ?? Number.NaN;

  const submitCustomerCreditNote = async (targetStatus: 'draft' | 'open') => {
    const amountCents = typedCents();
    if (!customerId) {
      toast.error(t('creditNotesView.pleaseSelectCustomer'));
      return;
    }
    if (Number.isNaN(amountCents) || amountCents <= 0) {
      toast.error(t('creditNotesView.pleaseEnterValidPositiveAmount'));
      return;
    }

    const number = await allocate('creditNote');
    if (!number) return;
    const customer = customers.find(c => c.id === customerId);
    // A credit for an invoice is in its currency and reverses its share of the tax (L-118)
    const invoice = invoiceId ? invoices.find(i => i.id === invoiceId) : undefined;
    const lines = invoice ? returnableLines(invoice, transactions) : [];
    const returnedGoods = lines.flatMap(l => (Number(returned[l.invoiceLineId]) > 0 ? [{ invoiceLineId: l.invoiceLineId, itemId: l.itemId, quantity: Number(returned[l.invoiceLineId]) }] : []));
    const problem = returnProblem(returnedGoods, lines);
    if (problem) {
      toast.error(problem);
      return;
    }
    const newCreditNote: Partial<CreditNote> = {
      customerId,
      customerName: customer?.name || 'Customer',
      number,
      invoiceId: invoiceId || undefined,
      ...(invoiceLineId ? { invoiceLineId } : {}),
      amountCents,
      remainingCents: amountCents,
      date: dateStr,
      reason: reason || 'Customer Refund / Return Credit',
      status: targetStatus,
      currency: invoice?.currency || workspaceCurrency,
      ...(invoice?.exchangeRate ? { exchangeRate: invoice.exchangeRate } : {}),
      ...(invoice ? creditTaxFrom(amountCents, invoice) : {}),
      ...(returnedGoods.length > 0 ? { returnedGoods } : {}),
    };

    const msg = t(targetStatus === 'draft' ? 'creditNotesView.draftCreditNoteSavedIssue' : 'creditNotesView.creditNoteIssuedSuccessfully', { number: String(newCreditNote.number) });
    await addEntity('creditNotes', newCreditNote, msg);
    resetForm();
  };

  const handleCreateCustomerCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitCustomerCreditNote('open');
  };

  const handleCreateVendorCredit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = typedCents();
    if (!vendorId) {
      toast.error(t('creditNotesView.pleaseSelectVendor'));
      return;
    }
    if (Number.isNaN(amountCents) || amountCents <= 0) {
      toast.error(t('creditNotesView.pleaseEnterValidPositiveAmount'));
      return;
    }

    const bill = billId ? bills.find(b => b.id === billId) : undefined;
    const returnable = bill ? returnableBillLines(bill, vendorCredits) : [];
    const returnedGoods = vendorReturnLines(returnable, Object.fromEntries(Object.entries(sentBack).map(([k, v]) => [Number(k), Number(v) || 0])));
    const goodsProblem = returnedGoods.length ? vendorReturnProblem(returnable, returnedGoods, amountCents, bill ? creditTaxFrom(amountCents, bill).taxAmountCents || 0 : 0) : null;
    if (goodsProblem) {
      toast.error(goodsProblem);
      return;
    }
    const number = await allocate('vendorCredit');
    if (!number) return;
    const vendor = vendors.find(v => v.id === vendorId);
    const newVendorCredit: Partial<VendorCredit> = {
      vendorId,
      vendorName: vendor?.name || 'Vendor',
      number,
      billId: billId || undefined,
      amountCents,
      remainingCents: amountCents,
      date: dateStr,
      reason: reason || 'Vendor Rebate / Supplier Credit',
      status: 'open',
      currency: bill?.currency || workspaceCurrency,
      ...(bill?.exchangeRate ? { exchangeRate: bill.exchangeRate } : {}),
      ...(bill ? creditTaxFrom(amountCents, bill) : {}),
      ...(returnedGoods.length ? { returnedGoods } : {}),
      ...(costAccountId ? { accountId: costAccountId } : {}),
    };

    await addEntity('vendorCredits', newVendorCredit, t('creditNotesView.vendorCreditLoggedSuccessfully', { number: String(newVendorCredit.number) }));
    resetForm();
  };

  const resetForm = () => {
    dismissSaveFailure();
    setCustomerId('');
    setVendorId('');
    setInvoiceId('');
    setInvoiceLineId('');
    setReturned({});
    setBillId('');
    setSentBack({});
    setCostAccountId('');
    setAmountStr('');
    setReason('');
    setDateStr(baseDateStr);
    setShowCreateModal(false);
  };

  const createDirty = Boolean(
    customerId ||
    vendorId ||
    invoiceId ||
    billId ||
    costAccountId ||
    amountStr.trim() ||
    reason.trim() ||
    dateStr !== baseDateStr ||
    Object.values(returned).some(v => v.trim() !== '') ||
    Object.values(sentBack).some(v => v.trim() !== ''),
  );
  const guardedCreateClose = useGuardedClose(
    createDirty,
    activeTab === 'customer' ? t('creditNotesView.creditNote') : t('creditNotesView.vendorCredit'),
    resetForm,
    showCreateModal,
  );
  const closeCreateModal = () => { if (!saving) guardedCreateClose(); };

  const { dialogProps, titleId } = useDialog(closeCreateModal, showCreateModal);

  return (
    <div className="w-full min-w-0 p-6 max-w-7xl mx-auto space-y-6">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('creditNotesView.screen')} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] flex items-start gap-2">
            <RotateCcw className="w-6 h-6 shrink-0 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />
            {t('creditNotesView.creditNotesVendorCredits')}
          </h1>
          <p className="text-sm text-[var(--muted)] dark:text-[var(--faint)] mt-1">
            {t('creditNotesView.issueCustomerRefundsRecordSupplier')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ApplyCreditsButton kind={activeTab} />
          {canEdit && <button type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[var(--brass)] text-[var(--on-brass)] font-medium text-sm rounded-lg hover:bg-[var(--brass-hover)] transition shadow-sm"
          >
            <Plus className="w-4 h-4" />
            {activeTab === 'customer' ? t('creditNotesView.newCreditNote') : t('creditNotesView.newVendorCredit')}
          </button>}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap border-b border-[var(--line)] dark:border-[var(--line)]">
        <button
          onClick={() => setActiveTab('customer')}
          className={`flex items-center gap-2 py-3 px-4 font-medium text-sm border-b-2 transition ${
            activeTab === 'customer'
              ? 'border-[var(--brass)] text-[var(--brass-text)] dark:text-[var(--brass-text)] dark:border-[var(--brass-line)]'
              : 'border-transparent text-[var(--muted)] hover:text-[var(--text)] dark:text-[var(--faint)]'
          }`}
        >
          <Users className="w-4 h-4" />
          {t('creditNotesView.customerCreditNotesR')}
          <span className="ml-1 px-2 py-0.5 text-xs bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-full font-semibold">
            {creditNotes.length}
          </span>
        </button>
        <button
          onClick={() => setActiveTab('vendor')}
          className={`flex items-center gap-2 py-3 px-4 font-medium text-sm border-b-2 transition ${
            activeTab === 'vendor'
              ? 'border-[var(--brass)] text-[var(--brass-text)] dark:text-[var(--brass-text)] dark:border-[var(--brass-line)]'
              : 'border-transparent text-[var(--muted)] hover:text-[var(--text)] dark:text-[var(--faint)]'
          }`}
        >
          <Building2 className="w-4 h-4" />
          {t('creditNotesView.vendorCreditsP')}
          <span className="ml-1 px-2 py-0.5 text-xs bg-[var(--pos)]/10 text-[var(--pos)] rounded-full font-semibold">
            {vendorCredits.length}
          </span>
        </button>
      </div>

      {/* Main List */}
      {activeTab === 'customer' ? (
        <div className="bg-white dark:bg-[var(--surface)] rounded-xl border border-[var(--line)] dark:border-[var(--line)] overflow-hidden shadow-sm">
          {loading ? <LoadingState what={t('creditNotesView.creditNotes')} /> : creditNotes.length === 0 ? (
            <EmptyState
              title={t('creditNotesView.noCustomerCreditNotes')}
              description={t('creditNotesView.issueCreditNotesRefundsOverbilling')}
              actionLabel={t('creditNotesView.newCreditNote')}
              onAction={() => setShowCreateModal(true)}
            />
          ) : (
            <div role="region" aria-label={t('creditNotesView.scrollableCredits')} tabIndex={0} className="overflow-x-auto">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
              <TanStackDataGrid
caption={t('creditNotesView.creditNotes2')}
data={creditNotes.map((cn) => { const attachmentKey = `creditNotes:${cn.id}`;
                    const label = t('creditNotesView.creditNote2', { number: cn.number || cn.id });
return { cn, attachmentKey, label }; })}
getRowId={({ attachmentKey }) => attachmentKey}
columnScope="credit-notes"
columnLabel={t('creditNotesView.creditNotes2')}
rowHeaderColumn="number"
hidePaginationOnSinglePage
getRowProps={() => ({ className: "hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)]/50" })}
renderDetail={({ cn, attachmentKey, label }) => (filesOpen(attachmentKey) && (<AttachmentsPanel target={{ collection: 'creditNotes', id: cn.id, label }} />))}
columns={[
{ id: 'number', header: reportText('r.number', 'Number'), accessorFn: ({ cn }) => cn.number, cell: ({ row: { original: { cn, label: _label } } }) => (<InlineEdit value={cn.number} label={t('creditNotesView.numberCreditNote', { number: cn.number || '' }).trim()} canEdit={canEdit}
                          validate={x => duplicateNumber(creditNotes, cn.id, String(x))}
                          onSave={x => updateEntity('creditNotes', cn.id, { number: String(x) }, t('creditNotesView.creditNoteNumberSaved'))} />) },
{ id: 'customer', header: reportText('r.customer', 'Customer'), accessorFn: ({ cn }) => cn.customerName, cell: ({ row: { original: { cn } } }) => (cn.customerName) },
{ id: 'date', header: reportText('r.rov.col.date', 'Date'), accessorFn: ({ cn }) => cn.date, cell: ({ row: { original: { cn, label: _label } } }) => (<InlineEdit kind="date" value={cn.date?.slice(0, 10)} label={t('creditNotesView.dateCreditNote', { number: String(cn.number) })} canEdit={canEdit && creditDateEditable(cn)}
                          onSave={x => updateEntity('creditNotes', cn.id, { date: String(x) }, t('creditNotesView.dateSaved'))} />) },
{ id: 'reason', header: reportText('r.reason', 'Reason'), accessorFn: ({ cn }) => cn.reason, cell: ({ row: { original: { cn, label: _label } } }) => (<InlineEdit value={cn.reason} label={t('creditNotesView.reasonCreditNote', { number: String(cn.number) })} placeholder={t('creditNotesView.addReason')} canEdit={canEdit} suggestions={reasonSuggestions}
                          onSave={x => updateEntity('creditNotes', cn.id, { reason: String(x) }, t('creditNotesView.reasonSaved'))} />) },
{ id: 'amount', header: reportText('r.amount', 'Amount'), accessorFn: ({ cn }) => cn.amountCents, cell: ({ row: { original: { cn } } }) => (<div className="text-end tabular-nums">{<Money cents={cn.amountCents} currency={cn.currency} colored />}</div>) },
{ id: 'remaining-credit', header: reportText('r.col-remaining-credit', 'Remaining Credit'), accessorFn: ({ cn }) => cn.remainingCents, cell: ({ row: { original: { cn } } }) => (<div className="text-end tabular-nums">{<Money cents={cn.remainingCents} currency={cn.currency} colored />}</div>) },
{ id: 'status', header: reportText('r.status', 'Status'), accessorFn: ({ cn }) => cn.status, cell: ({ row: { original: { cn } } }) => (<span className={`px-2 py-1 text-xs rounded-full font-semibold ${cn.status === 'draft' ? 'bg-[var(--warn-soft)] text-[var(--warn)] dark:text-[var(--warn)]' : cn.status === 'void' ? 'bg-[var(--surface)] text-[var(--muted)] dark:bg-[var(--surface)] dark:text-[var(--faint)]' : 'bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)]'}`}>
                          {stateWord(cn.status).toUpperCase()}
                        </span>) },
{ id: 'actions', header: reportText('r.actions', 'Actions'), enableSorting: false, cell: ({ row: { original: { cn, attachmentKey, label: _label } } }) => (<div className="text-end tabular-nums">{<div className="flex items-center justify-end gap-1.5">
                          <button type="button" aria-expanded={filesOpen(attachmentKey)} aria-label={t('creditNotesView.manageFilesCreditNote', { number: cn.number || '' }).trim()}
                            onClick={() => toggleFiles(attachmentKey)}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--brass-text)] focus-visible:outline focus-visible:outline-2" title={t('creditNotesView.files')}>
                            <Paperclip className="w-4 h-4" aria-hidden="true" />
                          </button>
                          {canEdit && cn.status === 'draft' && (
                            <button
                              type="button"
                              aria-label={t('creditNotesView.issueCreditNote', { number: cn.number || '' }).trim()}
                              onClick={() => void updateEntity('creditNotes', cn.id, { status: 'open' }, t('creditNotesView.creditNoteIssued', { number: cn.number || cn.id }))}
                              className="min-h-11 rounded-md border border-[var(--brass)] px-2.5 py-1 text-xs font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]"
                            >
                              {t('creditNotesView.issue')}
                            </button>
                          )}
                          {canEdit && usable(cn) && (
                            <>
                              <button type="button" onClick={() => setCreditAction({ kind: 'customer', mode: 'apply', id: cn.id, number: cn.number, partyId: cn.customerId, partyName: cn.customerName, remainingCents: cn.remainingCents, currency: cn.currency })} className="rounded-md border border-[var(--line)] px-2 py-1 text-xs font-bold hover:border-[var(--brass-line)]">{t('creditNotesView.apply')}</button>
                              <button type="button" onClick={() => setCreditAction({ kind: 'customer', mode: 'refund', id: cn.id, number: cn.number, partyId: cn.customerId, partyName: cn.customerName, remainingCents: cn.remainingCents, currency: cn.currency })} className="rounded-md border border-[var(--line)] px-2 py-1 text-xs font-bold hover:border-[var(--brass-line)]">{t('creditNotesView.refund')}</button>
                            </>
                          )}
                          <button type="button" aria-label={t('creditNotesView.previewPdfCreditNote', { number: cn.number || '' }).trim()}
                            onClick={() => setPreviewCreditNoteKey(`creditNote:${cn.id}`)}
                            className="p-1.5 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)] rounded-md transition-colors"
                            title={t('creditNotesView.previewPdf')}
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button type="button" aria-label={t('creditNotesView.downloadPdfCreditNote', { number: cn.number || '' }).trim()}
                            onClick={() => downloadDocumentPdf('creditNote', cn.id, currentWorkspaceId || 'default', `credit_note_${cn.number || cn.id}.pdf`)}
                            className="p-1.5 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)] rounded-md transition-colors"
                            title={t('creditNotesView.downloadPdf')}
                          >
                            <Download className="w-4 h-4" />
                          </button>
                        </div>}</div>) }
]}
/>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white dark:bg-[var(--surface)] rounded-xl border border-[var(--line)] dark:border-[var(--line)] overflow-hidden shadow-sm">
          {loading ? <LoadingState what={t('creditNotesView.vendorCredits')} /> : vendorCredits.length === 0 ? (
            <EmptyState
              title={t('creditNotesView.noVendorCredits')}
              description={t('creditNotesView.recordRebatesReturnedGoodsPrice')}
              actionLabel={t('creditNotesView.newVendorCredit')}
              onAction={() => setShowCreateModal(true)}
            />
          ) : (
            <div role="region" aria-label={t('creditNotesView.scrollableCredits')} tabIndex={0} className="overflow-x-auto">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
              <TanStackDataGrid
caption={t('creditNotesView.vendorCredits2')}
data={vendorCredits.map((vc) => { const attachmentKey = `vendorCredits:${vc.id}`;
                    const label = t('creditNotesView.vendorCredit2', { number: vc.number || vc.id });
return { vc, attachmentKey, label }; })}
getRowId={({ attachmentKey }) => attachmentKey}
columnScope="credit-notes-vendor"
columnLabel={t('creditNotesView.vendorCredits2')}
rowHeaderColumn="number"
hidePaginationOnSinglePage
getRowProps={() => ({ className: "hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)]/50" })}
renderDetail={({ vc, attachmentKey, label }) => (filesOpen(attachmentKey) && (<AttachmentsPanel target={{ collection: 'vendorCredits', id: vc.id, label }} />))}
columns={[
{ id: 'number', header: reportText('r.number', 'Number'), accessorFn: ({ vc }) => vc.number, cell: ({ row: { original: { vc, label: _label } } }) => (<InlineEdit value={vc.number} label={t('creditNotesView.numberVendorCredit', { number: vc.number || '' }).trim()} canEdit={canEdit}
                          validate={x => duplicateNumber(vendorCredits, vc.id, String(x))}
                          onSave={x => updateEntity('vendorCredits', vc.id, { number: String(x) }, t('creditNotesView.vendorCreditNumberSaved'))} />) },
{ id: 'vendor', header: reportText('r.vendor', 'Vendor'), accessorFn: ({ vc }) => vc.vendorName, cell: ({ row: { original: { vc } } }) => (vc.vendorName) },
{ id: 'date', header: reportText('r.rov.col.date', 'Date'), accessorFn: ({ vc }) => vc.date, cell: ({ row: { original: { vc, label: _label } } }) => (<InlineEdit kind="date" value={vc.date?.slice(0, 10)} label={t('creditNotesView.dateVendorCredit', { number: String(vc.number) })} canEdit={canEdit && creditDateEditable(vc)}
                          onSave={x => updateEntity('vendorCredits', vc.id, { date: String(x) }, t('creditNotesView.dateSaved'))} />) },
{ id: 'reason', header: reportText('r.reason', 'Reason'), accessorFn: ({ vc }) => vc.reason, cell: ({ row: { original: { vc, label: _label } } }) => (<InlineEdit value={vc.reason} label={t('creditNotesView.reasonVendorCredit', { number: String(vc.number) })} placeholder={t('creditNotesView.addReason')} canEdit={canEdit} suggestions={reasonSuggestions}
                          onSave={x => updateEntity('vendorCredits', vc.id, { reason: String(x) }, t('creditNotesView.reasonSaved'))} />) },
{ id: 'cost-account', header: reportText('r.account', 'Account'), accessorFn: ({ vc }) => costAccountName(vc.accountId) ?? '', cell: ({ row: { original: { vc } } }) => (<InlineEdit kind="select" value={vc.accountId || ''} label={t('creditNotesView.accountVendorCredit', { number: String(vc.number) })} canEdit={canEdit && vc.status !== 'void'}
                          options={[{ value: '', label: t(vc.billId ? 'creditNotesView.accountsOfBill' : 'creditNotesView.usualCostAccount') }, ...costAccountsFor(vc.billId).filter(a => !a.archived || a.value === vc.accountId)]}
                          display={costAccountName(vc.accountId) ?? t(vc.billId ? 'creditNotesView.accountsOfBill' : 'creditNotesView.usualCostAccount')}
                          onSave={x => updateEntity('vendorCredits', vc.id, { accountId: String(x) }, t('creditNotesView.accountSaved'))} />) },
{ id: 'amount', header: reportText('r.amount', 'Amount'), accessorFn: ({ vc }) => vc.amountCents, cell: ({ row: { original: { vc } } }) => (<div className="text-end tabular-nums">{<Money cents={vc.amountCents} currency={vc.currency} colored />}</div>) },
{ id: 'remaining-credit', header: reportText('r.col-remaining-credit', 'Remaining Credit'), accessorFn: ({ vc }) => vc.remainingCents, cell: ({ row: { original: { vc } } }) => (<div className="text-end tabular-nums">{<Money cents={vc.remainingCents} currency={vc.currency} colored />}</div>) },
{ id: 'status', header: reportText('r.status', 'Status'), accessorFn: ({ vc }) => vc.status, cell: ({ row: { original: { vc } } }) => (<span className="px-2 py-1 text-xs rounded-full bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] font-semibold">
                          {stateWord(vc.status).toUpperCase()}
                        </span>) },
{ id: 'actions', header: reportText('r.actions', 'Actions'), enableSorting: false, cell: ({ row: { original: { vc, attachmentKey, label: _label } } }) => (<div className="text-end tabular-nums">{<div className="flex items-center justify-end gap-1.5">
                          <button type="button" aria-expanded={filesOpen(attachmentKey)} aria-label={t('creditNotesView.manageFilesVendorCredit', { number: vc.number || '' }).trim()}
                            onClick={() => toggleFiles(attachmentKey)}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--brass-text)] focus-visible:outline focus-visible:outline-2" title={t('creditNotesView.files')}>
                            <Paperclip className="w-4 h-4" aria-hidden="true" />
                          </button>
                          {canEdit && usable(vc) && (<>
                            <button type="button" onClick={() => setCreditAction({ kind: 'vendor', mode: 'apply', id: vc.id, number: vc.number, partyId: vc.vendorId, partyName: vc.vendorName, remainingCents: vc.remainingCents, currency: vc.currency })} className="rounded-md border border-[var(--line)] px-2 py-1 text-xs font-bold hover:border-[var(--brass-line)]">{t('creditNotesView.apply')}</button>
                            <button type="button" onClick={() => setCreditAction({ kind: 'vendor', mode: 'refund', id: vc.id, number: vc.number, partyId: vc.vendorId, partyName: vc.vendorName, remainingCents: vc.remainingCents, currency: vc.currency })} className="rounded-md border border-[var(--line)] px-2 py-1 text-xs font-bold hover:border-[var(--brass-line)]">{t('creditNotesView.refund')}</button>
                          </>)}
                          <button type="button" onClick={() => setPreviewCreditNoteKey(`vendorCredit:${vc.id}`)} aria-label={t('creditNotesView.pdfVendorCredit', { number: vc.number || '' }).trim()} className="rounded-md border border-[var(--line)] px-2 py-1 text-xs font-bold hover:border-[var(--brass-line)]">{t('creditNotesView.pdf')}</button>
                        </div>}</div>) }
]}
/>
            </div>
          )}
        </div>
      )}

      {creditAction && <CreditActionDialog target={creditAction} onClose={() => setCreditAction(null)} />}

      {/* Create Modal */}
      {showCreateModal && (
        <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-xl p-6 w-full max-w-lg shadow-xl space-y-4">
            <h2 id={titleId} className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-[var(--brass-text)]" />
              {activeTab === 'customer' ? t('creditNotesView.issueCustomerCreditNote') : t('creditNotesView.recordVendorCredit')}
            </h2>

            <form onSubmit={once(activeTab === 'customer' ? handleCreateCustomerCreditNote : handleCreateVendorCredit)} className="space-y-4">
              {activeTab === 'customer' ? (
                <div>
                  <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.selectCustomer')}>
                    <select
                      value={customerId}
                      onChange={(e) => { setCustomerId(e.target.value); setInvoiceId(''); setInvoiceLineId(''); setReturned({}); }}
                      required
                      className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                    >
                      <option value="">{t('creditNotesView.chooseCustomer')}</option>
                      {customers.map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </Labelled>
                  {/* BF-06: the invoice the credit is for, and the goods that came back from it */}
                  {customerId && (
                    <div className="mt-3 space-y-3">
                      <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.invoiceOptional')}>
                        <select value={invoiceId} onChange={(e) => { setInvoiceId(e.target.value); setInvoiceLineId(''); setReturned({}); }}
                          className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]">
                          <option value="">{t('creditNotesView.notOneInvoice')}</option>
                          {invoices.filter(i => i.customerId === customerId && !['draft', 'void', 'cancelled'].includes(String(i.status))).map(i => (
                            <option key={i.id} value={i.id}>{i.number || i.id} · {formatDate(i.date)}</option>
                          ))}
                        </select>
                      </Labelled>
                      {invoiceId && (() => {
                        const invoice = invoices.find(i => i.id === invoiceId);
                        return invoice ? (<>
                          {(invoice.items?.length ?? 0) > 0 && (
                            <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.creditedLine')}>
                              <select className="input-field w-full" value={invoiceLineId} onChange={e => setInvoiceLineId(e.target.value)}>
                                <option value="">{t('creditNotesView.chooseCreditedLine')}</option>
                                {(invoice.items || []).map((item, index) => {
                                  const lineId = creditInvoiceLineId(item, index);
                                  return (
                                    <option key={lineId} value={lineId}>
                                      {item.description || lineId} · {formatDecimal(item.amountCents, invoice.currency || workspaceCurrency)}
                                    </option>
                                  );
                                })}
                              </select>
                            </Labelled>
                          )}
                          <OlderEntriesNote read={older} />
                          <ReturnedGoodsFields lines={returnableLines(invoice, transactions)} value={returned} onChange={setReturned}
                            currency={invoice.currency || workspaceCurrency} onUsePrice={cents => setAmountStr(formatDecimal(cents, invoice.currency || workspaceCurrency))} />
                        </>) : null;
                      })()}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.selectVendor')}>
                    <select
                      value={vendorId}
                      onChange={(e) => { setVendorId(e.target.value); setBillId(''); setSentBack({}); setCostAccountId(''); }}
                      required
                      className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                    >
                      <option value="">{t('creditNotesView.chooseVendor')}</option>
                      {vendors.map(v => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                  </Labelled>
                  {vendorId && (
                    <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mt-3 mb-1" label={t('creditNotesView.creditedBillOptional')}>
                      <select value={billId} onChange={e => { setBillId(e.target.value); setSentBack({}); setCostAccountId(''); }}
                        className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]">
                        <option value="">{t('creditNotesView.none')}</option>
                        {bills.filter(b => b.vendorId === vendorId && !['void', 'draft', 'cancelled', 'rejected'].includes(String(b.status))).map(b => (
                          <option key={b.id} value={b.id}>{b.number || b.id} · {formatDate(b.date) || ''}</option>
                        ))}
                      </select>
                    </Labelled>
                  )}
                  {billId && (() => {
                    const bill = bills.find(b => b.id === billId);
                    return bill ? (
                      <div className="mt-3">
                        <VendorReturnFields lines={returnableBillLines(bill, vendorCredits)} value={sentBack} onChange={setSentBack}
                          currency={bill.currency || workspaceCurrency} onUseCost={cents => setAmountStr(formatDecimal(cents, bill.currency || workspaceCurrency))} />
                      </div>
                    ) : null;
                  })()}
                  {vendorId && (
                    <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mt-3 mb-1" label={t('creditNotesView.costAccountOptional')}>
                      <select value={costAccountId} onChange={e => setCostAccountId(e.target.value)}
                        className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]">
                        <option value="">{t(billId ? 'creditNotesView.accountsOfBill' : 'creditNotesView.usualCostAccount')}</option>
                        {costAccountsFor(billId).filter(a => !a.archived).map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
                      </select>
                    </Labelled>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.amount', { creditCurrency })}>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={amountStr}
                      onChange={(e) => setAmountStr(e.target.value)}
                      placeholder={formatDecimal(0, creditCurrency)}
                      required
                      className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                    />
                  </Labelled>
                </div>
                <div>
                  <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditActionDialog.date')}>
                    <input
                      type="date"
                      value={dateStr}
                      onChange={(e) => setDateStr(e.target.value)}
                      required
                      className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                    />
                  </Labelled>
                </div>
              </div>

              <div>
                <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-1" label={t('creditNotesView.reasonDescription')}>
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={activeTab === 'customer' ? t('creditNotesView.eGReturnedMerchandisePrice') : t('creditNotesView.eGVolumeDiscountRebate')}
                    className="input-field w-full p-2.5 bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                  />
                </Labelled>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  disabled={saving}
                  aria-busy={saving}
                  className="px-4 py-2 text-sm text-[var(--muted)] dark:text-[var(--faint)] hover:text-[var(--text)] disabled:opacity-50"
                >
                  {t('accountRegisterView.cancel')}
                </button>
                {activeTab === 'customer' && (
                  <button
                    type="button"
                    disabled={saving}
                    aria-busy={saving}
                    onClick={e => void once(async () => submitCustomerCreditNote('draft'))(e as unknown as React.FormEvent)}
                    className="px-4 py-2 border border-[var(--line)] dark:border-[var(--line)] text-[var(--text)] dark:text-[var(--faint)] font-medium text-sm rounded-lg hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)] transition disabled:opacity-50"
                  >
                    {saving ? t('creditActionDialog.saving') : t('creditNotesView.saveAsDraft')}
                  </button>
                )}
                <button
                  type="submit" disabled={saving} aria-busy={saving}
                  className="px-4 py-2 btn-tonal font-medium text-sm rounded-lg transition disabled:opacity-50"
                >
                  {saving ? t('creditActionDialog.saving') : t('creditNotesView.savePost')}
                </button>
              </div>
              {/* F-8: a save that never reached the server keeps the form and offers Retry */}
              <SaveRetryBanner
                failure={lastSaveFailure}
                busy={saving}
                onRetry={async () => {
                  if (saving) return;
                  setSaving(true);
                  try {
                    const saved = await retryLastSave();
                    if (saved) resetForm();
                  } finally {
                    setSaving(false);
                  }
                }}
                onDismiss={dismissSaveFailure}
              />
            </form>
          </div>
        </div>
      )}

      {previewCreditNote && (
        <PdfPreviewModal
          isOpen={!!previewCreditNote}
          onClose={() => setPreviewCreditNoteKey(null)}
          title={`${previewCreditNote.pdfKind === 'vendorCredit' ? 'Vendor Credit' : 'Credit Note'} ${previewCreditNote.number || previewCreditNote.id}`}
          documentType={previewCreditNote.pdfKind === 'vendorCredit' ? 'vendorCredit' : 'creditNote'}
          documentId={previewCreditNote.id}
          workspaceId={currentWorkspaceId || 'default'}
          filename={`${previewCreditNote.pdfKind === 'vendorCredit' ? 'vendor_credit' : 'credit_note'}_${previewCreditNote.number || previewCreditNote.id}.pdf`}
        />
      )}
    </div>
  );
}

export default function CreditNotesViewScreen() {
  return <LinkedRecordBoundary types={['creditNote', 'vendorCredit']}><CreditNotesView /></LinkedRecordBoundary>;
}
