import { directionOf } from '../../lib/i18n/uiLanguage';
import { useKeptState } from '../../hooks/useKeptState';
import { useNewRecord } from '../../hooks/useNewRecord';
import { continuing } from '../../lib/formDrafts';
import { PartyDetailButton } from '../common/PartyDetailButton';
import { PageHeader } from '../ui/PageHeader';
import { useDetailReturnFocus } from '../../hooks/useDetailReturnFocus';
import React, { useCallback, useMemo, useState } from 'react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import { toast } from 'sonner';
import type { Customer, Invoice } from '../../types';
import { Plus, AlertCircle, Activity, ShieldCheck, TrendingUp } from 'lucide-react';
import { cn, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { daysOverdue } from '../../lib/aging';
import { isOpenInvoice } from '../../lib/txFilters';
import { calculateAmountDue } from '../../lib/documentMath';
import { customerListExport, invoiceListExport } from '../../lib/listCsvExports';
import { motion } from 'motion/react';
import InvoiceModal from './InvoiceModal';
import { useRecordFocus, recordElementId } from '../../hooks/useRecordFocus';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import CustomerModal from './CustomerModal';
import TagFilter from '../common/TagFilter';
import { allTags, hasTag, isArchivedParty, matchPartyByName } from '../../lib/contacts';
import PartyRowActions, { ArchivedBadge, ShowArchivedToggle } from '../common/PartyRowActions';
import EmailStatementsButton from './EmailStatementsButton';
import DocumentTotalsFoot from '../ui/DocumentTotalsFoot';
import WriteOffModal from './WriteOffModal';
import SpreadDialog from '../common/SpreadDialog';
import { undoSpreadRequest } from '../../services/spreadActions';
import { recordReceiptPayment } from '../../services/receiptActions';
import { attachFiles, attachSummary } from '../../services/attachmentActions';
import OpeningDocumentsDialog from '../common/OpeningDocumentsDialog';
import type { ReceiptPayment } from './InvoiceModal';
import InvoiceEmailDialog from './InvoiceEmailDialog';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { ensureInvoiceDimensionNodes } from '../../lib/dimensionNodeActions';
import ReceivePaymentModal from './ReceivePaymentModal';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { clearFreeInvoice, readFreeInvoice } from '../../lib/freeInvoice';
import FreeInvoiceDraftBanner from './FreeInvoiceDraftBanner';
import { usePartySettlements } from '../../hooks/usePartySettlements';
import { computeCustomerBalanceSummary, toBaseCents } from '../../server/reports/partyReports';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useRegisterRecurringInvoice } from './useRegisterRecurringInvoice';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { isModuleOn } from '../../lib/modules';
import InlineEdit from '../ui/InlineEdit';
import InlineAdd from '../ui/InlineAdd';
import DocumentBulkBar from '../ui/DocumentBulkBar';
import ListSavedFiltersMenu from '../ui/ListSavedFiltersMenu';
import CustomerRecordPage from './CustomerRecordPage';
import InvoiceRecordPage from './InvoiceRecordPage';
import { showSavedToast } from '../common/NextStepToast';
import { invoiceSavedSteps } from '../../lib/nextSteps';
import { approvalDecision, isApproverRole } from '../../lib/invoiceApproval';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { inBackground } from '../../lib/inBackground';
import { buildCustomerColumns, buildInvoiceColumns } from './salesColumns';
import { useOwnFieldColumns } from '../../hooks/useOwnFieldColumns';
import { ownFieldText } from '../../lib/customFields';
import SalesSubTabs, { type SalesSubTab } from './SalesSubTabs';
import { runCommand } from '../../lib/runCommand';
import { confirmUnsavedLeave } from '../../hooks/useDialog';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
// #1333 P0.1: Keep the existing EstimatesView in Sales; lazy-load it to preserve the Sales chunk.
const EstimatesTab = lazy(() => import('./EstimatesView'));

/** EU-I3: the maker's "Bill to" becomes an existing customer of that name, or a new one the form creates on save. */
function withCustomer(draft: Partial<Invoice>, customers: Customer[]): Partial<Invoice> {
  // the shared resolver: an exact name wins, a loose match counts only when it is the only one
  const { party, ambiguous } = matchPartyByName(customers, (draft.customerName || '').trim());
  if (party) return { ...draft, customerId: party.id, customerName: party.name };
  // two customers fit the name: leave the choice to the person instead of guessing one
  if (ambiguous) return { ...draft, customerId: undefined };
  return { ...draft, customerId: `new-${crypto.randomUUID()}` };
}

/** Accounts receivable workspace screen for customer invoices, receipts, payments, and credit notes. */
export default function Sales() {
  const t = useArea(salesWords);
  const language = useUIStore(s => s.language);
  const openRecord = useUIStore(s => s.openRecord);
  const clearFocusRecord = useUIStore(s => s.clearFocusRecord);
  const salesText = useCallback((key: string, fallback: string) => translateScreenString('sales', key, language, fallback), [language]);
  const user = useAuthStore(s => s.user);
  const invoices = useLedgerStore(s => s.invoices);
  const customers = useLedgerStore(s => s.customers);
  const accounts = useLedgerStore(s => s.accounts);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const homeCurrency = useBookCurrency();
  const approvalSettings = useAuthStore(s => s.getCurrentWorkspace()?.invoiceApproval);
  const canDecideApproval = isApproverRole(useCurrentRole());
  const { loading } = useLedgerCollections('creditNotes', 'customers', 'invoices', 'payments');
  const dataHealth = useScreenDataHealth(['creditNotes', 'customers', 'invoices', 'payments', 'accounts']);
  const { addEntity, updateEntity, lastSaveFailure, retryLastSave, dismissSaveFailure } = useEntityOperations();
  const registerRecurringInvoice = useRegisterRecurringInvoice(addEntity, updateEntity);
  const canEditContacts = useCurrentRole() !== 'viewer';
  const [spreadingInvoice, setSpreadingInvoice] = useState<Invoice | null>(null);
  const [pickedInvoices, setPickedInvoices] = useState<Set<string>>(() => new Set());
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const detailOpenerId = useDetailReturnFocus(selectedCustomerId);
  const [activeSubTab, setActiveSubTab] = useState<'invoices' | 'customers' | 'estimates'>('invoices');
  // Keep Estimates behind its module switch; read through to Invoices if disabled mid-session.
  const workspaceModules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const estimatesModuleOn = isModuleOn(workspaceModules, 'estimates');
  // Module turned off mid-session: read through to invoices rather than keeping a sub-tab
  // that no longer exists (no effect, no cascading render — eslint's setState rule).
  const subTab = activeSubTab === 'estimates' && !estimatesModuleOn ? 'invoices' : activeSubTab;
  const selectSubTab = (next: SalesSubTab) => {
    if (next === activeSubTab || !confirmUnsavedLeave()) return;
    setActiveSubTab(next);
  };
  // EU-I3: a draft from the free maker opens in the sample company or in the signed-in workspace that stashed it
  const sampleSession = useAuthStore(st => st.isGuest && !st.user);
  const signedInUid = useAuthStore(st => st.user?.uid);
  const workspaceIdNow = useAuthStore(st => st.currentWorkspaceId);
  const currentFreeSessionKey = `${sampleSession}:${signedInUid || ''}:${workspaceIdNow || ''}`;
  const [freeDraftSessionKey, setFreeDraftSessionKey] = useState(currentFreeSessionKey);
  const [freeDraftDismissed, setFreeDraftDismissed] = useState(false);
  const [freeDraft, setFreeDraft] = useState<Partial<Invoice> | null>(() => (
    typeof window === 'undefined' || (!sampleSession && !signedInUid)
      ? null
      : readFreeInvoice(window.localStorage, { sample: sampleSession, uid: signedInUid, workspaceId: workspaceIdNow || undefined })
  ));
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(Boolean(freeDraft));
  const [openingOpen, setOpeningOpen] = useState(false);
  const [receiptMode, setReceiptMode] = useState(false);
  const [newInvoiceFor, setNewInvoiceFor] = useState<Partial<Invoice> | undefined>(() => (freeDraft ? withCustomer(freeDraft, customers) : undefined));
  if (currentFreeSessionKey !== freeDraftSessionKey) {
    setFreeDraftSessionKey(currentFreeSessionKey);
    if (!freeDraft && !freeDraftDismissed && typeof window !== 'undefined' && (sampleSession || (signedInUid && workspaceIdNow))) {
      const loaded = readFreeInvoice(window.localStorage, { sample: sampleSession, uid: signedInUid, workspaceId: workspaceIdNow || undefined });
      if (loaded) {
        setFreeDraft(loaded);
        setNewInvoiceFor(withCustomer(loaded, customers));
        setIsInvoiceModalOpen(true);
      }
    }
  }
  // A free-maker draft whose customer was only typed ('new-…') takes the real customer once the list
  // has it. The result is written back into state once, so the modal's initial invoice keeps one
  // reference and a later customers update never refills the form over the person's edits.
  if (newInvoiceFor?.metadata?.source === 'free-invoice-maker' && typeof newInvoiceFor.customerId === 'string'
    && newInvoiceFor.customerId.startsWith('new-') && customers.length > 0) {
    const resolved = withCustomer(newInvoiceFor, customers);
    if (typeof resolved.customerId === 'string' && !resolved.customerId.startsWith('new-')) {
      setNewInvoiceFor({ ...newInvoiceFor, customerId: resolved.customerId, customerName: resolved.customerName });
    }
  }
  const modalInitialInvoice = newInvoiceFor;
  const finishFreeDraft = () => {
    setFreeDraftDismissed(true);
    if (freeDraft) clearFreeInvoice(window.localStorage);
  };
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [customerTag, setCustomerTag] = useState<string | null>(null);
  const [showArchivedCustomers, setShowArchivedCustomers] = useState(false);
  const [paymentDocumentId, setPaymentDocumentId] = useState<string | null>(null);
  const [paymentContactId, setPaymentContactId] = useState<string | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isWriteOffOpen, setIsWriteOffOpen] = useState(false);
  const [selectedInvoiceForWriteOff, setSelectedInvoiceForWriteOff] = useState<Invoice | null>(null);
  const [previewPdfInvoice, setPreviewPdfInvoice] = useState<Invoice | null>(null);
  const [emailInvoice, setEmailInvoice] = useState<Invoice | null>(null);
  const [searchTerm, setSearchTerm] = useKeptState('sales.search', '');
  const [customerSearchTerm, setCustomerSearchTerm] = useKeptState('customers.search', '');
  const settled = usePartySettlements(homeCurrency, creditNotes || [], payments || []);
  const customerBalances = useMemo(() => {
    const rows = computeCustomerBalanceSummary(customers || [], invoices || [], payments || [], creditNotes || [], homeCurrency, undefined, undefined, undefined, settled);
    return Object.fromEntries(rows.map(row => [row.customerId, row.balanceCents])) as Record<string, number>;
  }, [customers, invoices, payments, creditNotes, homeCurrency, settled]);

  // J-15: the lists' "Export CSV" — shown rows in the shown order, hidden columns left out, money in its currency's decimals
  const invoiceExport = useMemo(() => invoiceListExport(homeCurrency, salesText('action.exportCsv', 'Export CSV')), [homeCurrency, salesText]);
  const customerExport = useMemo(() => customerListExport(customerBalances, homeCurrency, salesText('action.exportCsv', 'Export CSV')), [customerBalances, homeCurrency, salesText]);

  const customerTags = useMemo(() => allTags(customers), [customers]);
  const archivedCustomers = useMemo(() => customers.filter(isArchivedParty).length, [customers]);
  const shownCustomers = useMemo(() => customers.filter(c => hasTag(c, customerTag) && (showArchivedCustomers || !isArchivedParty(c))), [customers, customerTag, showArchivedCustomers]);

  const openPaymentForInvoice = useCallback((inv: Invoice) => {
    if (inv.customerId) {
      setPaymentContactId(inv.customerId);
      setPaymentDocumentId(inv.id);
      setIsPaymentModalOpen(true);
    } else {
      toast.error(salesWords.t('sales.invoiceMissingCustomer'));
    }
  }, []);

  /**
   * F-8: the steps that follow a successful invoice create — the receipt payment, the attachment
   * uploads, the recurring schedule. Both a first save and a Retry of a failed save run them, so a
   * retry resumes the whole workflow instead of closing the form with the work half done. The entity
   * write itself is not repeated here: the retry already re-sent it (idempotently, with the same
   * document ID and idempotency key) and passes the saved document in.
   */
  const afterInvoiceCreated = useCallback(async (
    savedInvoice: Invoice,
    input: Partial<Invoice> & { receiptPayment?: ReceiptPayment; attachmentFiles?: File[] },
  ) => {
    const { receiptPayment, attachmentFiles } = input;
    if (receiptPayment) {
      await recordReceiptPayment(currentWorkspaceId || '', savedInvoice, receiptPayment);
    } else {
      showSavedToast({
        message: t('sales.invoiceSaved', { number: savedInvoice.number || savedInvoice.id }),
        what: t('invoiceEmailDialog.invoice'),
        workspaceId: currentWorkspaceId,
        steps: invoiceSavedSteps(savedInvoice),
        run: action => {
          if (action === 'send') setEmailInvoice(savedInvoice);
          else if (action === 'payment') openPaymentForInvoice(savedInvoice);
          else setIsInvoiceModalOpen(true);
        },
      });
    }
    const uid = useAuthStore.getState().user?.uid;
    if (uid && Array.isArray(attachmentFiles) && attachmentFiles.length) {
      const { ok, message } = attachSummary(await attachFiles(currentWorkspaceId || '', uid, { collection: 'invoices', id: savedInvoice.id, label: `Invoice ${savedInvoice.number || ''}`.trim() }, attachmentFiles));
      if (ok) toast.success(message); else toast.error(message);
    }
  }, [currentWorkspaceId, openPaymentForInvoice, t]);

  // F-8: the input of the save that is being retried, so the retry can resume the whole workflow
  // (receipt, attachments, recurring) after the entity write is re-sent. addEntity is idempotent
  // across the retry (same document ID and idempotency key), so re-running is safe.
  const [pendingInvoiceInput, setPendingInvoiceInput] = useState<Partial<Invoice> & { receiptPayment?: ReceiptPayment; attachmentFiles?: File[] } | null>(null);

  const onAddInvoice = useCallback(async (input: Partial<Invoice> & { receiptPayment?: ReceiptPayment; attachmentFiles?: File[] }) => {
    setPendingInvoiceInput(input);
    const { receiptPayment: _rp, attachmentFiles: _af, ...rest } = input;
    let data = rest;
    if (typeof data.customerId === 'string' && data.customerId.startsWith('new-')) {
      const name = String(data.customerName || '').trim();
      if (!name) {
        toast.error(t('sales.pickCustomerTypeNewCustomers'));
        throw new Error(t('sales.noCustomerName'));
      }
      // a customer of that name may already exist (typed with other capitals or spaces, or added a moment ago):
      // use it instead of refusing the invoice; several near-identical names: ask, never add another
      const { party: existing, ambiguous } = matchPartyByName(useLedgerStore.getState().customers, name);
      if (ambiguous) {
        toast.error(t('sales.moreThanOneCustomerCalled', { name }));
        throw new Error(t('sales.ambiguousCustomerName'));
      }
      if (existing) {
        data = { ...data, customerId: existing.id, customerName: existing.name };
      } else {
        const created = await addEntity('customers', { name, status: 'active' }, t('sales.customerAdded', { name }));
        if (!created) throw new Error(t('sales.customerNotSaved'));
        data = { ...data, customerId: created.id };
      }
    }
    // the box keeps what was typed ("acme "); the invoice is saved with the customer's own name
    if (typeof data.customerId === 'string' && !data.customerId.startsWith('new-')) {
      const chosen = useLedgerStore.getState().customers.find(c => c.id === data.customerId);
      if (chosen?.name) data = { ...data, customerName: chosen.name };
    }
    try { data = await ensureInvoiceDimensionNodes(data); }
    catch (err) { toast.error(err instanceof Error && err.message ? err.message : t('sales.couldNotSaveDimensionLabel')); throw err; }
    let res;
    if (data.id) {
      const { id, ...updates } = data;
      res = await updateEntity('invoices', id, { ...updates, ...(newInvoiceFor?.id === id ? { openedAs: newInvoiceFor } : {}) });
      if (!res) throw new Error(t('sales.invoiceNotSaved'));
    } else {
      res = await addEntity('invoices', data);
      if (!res) throw new Error(t('sales.invoiceNotSaved'));
      const savedInvoice = { ...data, id: res.id } as Invoice;
      await afterInvoiceCreated(savedInvoice, input);
    }

    if (data.type === 'recurring') {
      await registerRecurringInvoice({ ...data, id: data.id || (res as { id?: string })?.id } as Invoice, data.id ? newInvoiceFor : undefined);
    }
    return res;
  }, [addEntity, updateEntity, afterInvoiceCreated, registerRecurringInvoice, setPendingInvoiceInput, newInvoiceFor, t]);

  const onAddCustomer = (data: Partial<Customer>) => {
    if (data.id) {
      const { id, ...updates } = data;
      return updateEntity('customers', id, updates);
    }
    return addEntity('customers', data);
  };

  useNewRecord('invoice', canEditContacts, () => {
    setActiveSubTab('invoices'); setSelectedCustomerId(null); setNewInvoiceFor(undefined); setReceiptMode(continuing('sale-receipt')); setIsInvoiceModalOpen(true);
  });
  useNewRecord('customer', canEditContacts, () => { setActiveSubTab('customers'); setSelectedCustomerId(null); setIsCustomerModalOpen(true); });

  const focusedInvoiceId = useRecordFocus('invoice', {
    ready: invoices.length > 0,
    onFocus: () => { setActiveSubTab('invoices'); setSelectedCustomerId(null); setSearchTerm(''); },
  });
  const invoiceOpenerId = useDetailReturnFocus(focusedInvoiceId);
  const focusedCustomerId = useRecordFocus('customer', { ready: false, onFocus: () => { setActiveSubTab('customers'); setSelectedCustomerId(null); setSearchTerm(''); } });

  const reverseWriteOff = useCallback(async (inv: Invoice) => {
    if (!currentWorkspaceId) return;
    try {
      // the write-off reversal answers with the invoice; the screen shows its own success line
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}/invoices/${encodeURIComponent(inv.id)}/write-off/reverse`, method: 'POST', body: { reason: 'Customer paid after all' } });
      toast.success(salesWords.t('sales.writeOffReversedDueAgain', { amount: formatCurrency(inv.writtenOffCents || 0, inv.currency || homeCurrency) }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : salesWords.t('sales.writeOffCouldNotBe'));
    }
  }, [currentWorkspaceId, homeCurrency]);

  const agingBuckets = useMemo(() => {
    const owedInBase = (i: Invoice) => toBaseCents(calculateAmountDue(i), i.exchangeRate, i.currency, homeCurrency);
    // whole days, so an invoice due today is still due soon; it is overdue from tomorrow
    const today = getLocalDateISO();
    const isLate = (i: Invoice) => i.status === 'overdue' || daysOverdue(i, today) > 0;
    return {
      overdue: invoices.filter(i => isOpenInvoice(i) && isLate(i)).reduce((sum, i) => sum + owedInBase(i), 0),
      dueSoon: invoices.filter(i => isOpenInvoice(i) && i.status !== 'draft' && !isLate(i) && daysOverdue(i, today) >= -30).reduce((sum, i) => sum + owedInBase(i), 0),
      total: invoices.filter(isOpenInvoice).reduce((sum, i) => sum + owedInBase(i), 0),
    };
  }, [invoices, homeCurrency]);

  const filteredInvoices = useMemo(() => {
    const term = searchTerm.toLowerCase();
    if (!term) return invoices;
    return invoices.filter((i: Invoice) => {
      const customer = customers?.find(c => c.id === i.customerId);
      const searchStr = `${i.customerName || ''} ${i.number || ''} ${i.metadata ? JSON.stringify(i.metadata) : ''} ${i.tags?.join(' ') || ''} ${customer?.tags?.join(' ') || ''} ${customer?.metadata ? JSON.stringify(customer.metadata) : ''}`.toLowerCase();
      return searchStr.includes(term);
    });
  }, [invoices, customers, searchTerm]);

  const filteredCustomers = useMemo(() => {
    const term = customerSearchTerm.trim().toLowerCase();
    if (!term) return shownCustomers;
    return shownCustomers.filter(c => `${c.name || ''} ${c.email || ''} ${c.phone || ''} ${ownFieldText(c)}`.toLowerCase().includes(term));
  }, [shownCustomers, customerSearchTerm]);

  const decideApproval = useCallback((inv: Invoice, decision: 'approved' | 'rejected') => {
    let note: string | undefined;
    if (decision === 'rejected') {
      const asked = window.prompt(salesWords.t('sales.whatShouldBeChangedInvoice', { number: inv.number || '' }));
      if (asked === null) return;
      note = asked;
    }
    inBackground(updateEntity('invoices', inv.id, {
      approval: approvalDecision(approvalSettings, decision, { uid: user?.uid, note }),
    }, decision === 'approved' ? salesWords.t('sales.approvedInvoiceCanBeEmailed') : salesWords.t('sales.sentBackChanges')));
  }, [approvalSettings, updateEntity, user?.uid]);

  const voidInvoice = useCallback(async (inv: Invoice) => {
    if (inv.revenueSchedule && !(await undoSpreadRequest('invoice', currentWorkspaceId || '', inv.id))) return;
    inBackground(onAddInvoice({ id: inv.id, status: 'void' }));
  }, [currentWorkspaceId, onAddInvoice]);

  const invoiceColumns = useMemo(() => buildInvoiceColumns({
    salesText,
    canEditContacts,
    payments,
    currentWorkspaceId,
    approvalSettings,
    homeCurrency,
    canDecideApproval,
    openRecord,
    invoiceOpenerId,
    updateEntity,
    onEditInvoice: inv => { setNewInvoiceFor(inv); setIsInvoiceModalOpen(true); },
    onDuplicateInvoice: draft => { setNewInvoiceFor(draft); setIsInvoiceModalOpen(true); },
    onOpenPayment: openPaymentForInvoice,
    onSpreadInvoice: inv => setSpreadingInvoice(inv),
    onReverseWriteOff: inv => { void reverseWriteOff(inv); },
    onWriteOffInvoice: inv => { setSelectedInvoiceForWriteOff(inv); setIsWriteOffOpen(true); },
    onEmailInvoice: inv => setEmailInvoice(inv),
    onPreviewPdf: inv => setPreviewPdfInvoice(inv),
    onDecideApproval: decideApproval,
    onVoidInvoice: voidInvoice,
  }), [
    salesText, canEditContacts, payments, currentWorkspaceId, approvalSettings, homeCurrency,
    canDecideApproval, openRecord, invoiceOpenerId, updateEntity, openPaymentForInvoice, reverseWriteOff, decideApproval, voidInvoice,
  ]);

  const customerColumns = useMemo(() => buildCustomerColumns({
    salesText,
    canEditContacts,
    customerBalances, homeCurrency,
    detailOpenerId,
    updateEntity,
    onSelectCustomer: setSelectedCustomerId,
    onEnterInvoice: cust => { setNewInvoiceFor({ customerId: cust.id, customerName: cust.name }); setIsInvoiceModalOpen(true); },
  }), [salesText, canEditContacts, customerBalances, detailOpenerId, updateEntity, homeCurrency]);

  // the owner's own fields are columns of the list, of its chooser and of its file
  const invoiceList = useOwnFieldColumns('invoice', {
    columns: invoiceColumns, exportConfig: invoiceExport,
    columnNames: [salesText('table.selection', 'Selection'), salesText('table.number', 'Number'), salesText('table.customer', 'Customer'),
      salesText('table.date', 'Date'), salesText('table.due', 'Due'), salesText('table.amount', 'Amount'), salesText('table.state', 'State'), salesText('table.actions', 'Actions')],
  });
  const customerList = useOwnFieldColumns('customer', {
    columns: customerColumns, exportConfig: customerExport,
    columnNames: [salesText('customer.table.profile', 'Customer Profile'), salesText('customer.table.contact', 'Contact'), salesText('customer.table.receivable', 'Net Receivable'), salesText('table.actions', 'Actions')],
  });

  const closeInvoiceModal = () => { dismissSaveFailure(); setPendingInvoiceInput(null); finishFreeDraft(); setIsInvoiceModalOpen(false); setNewInvoiceFor(undefined); setReceiptMode(false); };
  const modals = (
    <>
      {openingOpen && <OpeningDocumentsDialog side="customer" onClose={() => setOpeningOpen(false)} />}
      {isInvoiceModalOpen && (
        <InvoiceModal key={`${newInvoiceFor?.id || 'new'}${receiptMode ? '-receipt' : ''}`} isOpen={isInvoiceModalOpen} receipt={receiptMode}
          onClose={closeInvoiceModal}
          onSave={async (inv) => { await onAddInvoice(inv); closeInvoiceModal(); }}
          customers={customers} accounts={accounts} initialInvoice={modalInitialInvoice}
          saveFailure={lastSaveFailure}
          onRetrySave={async () => {
            const failed = lastSaveFailure;
            const saved = await retryLastSave();
            if (!saved) return;
            const input = pendingInvoiceInput;
            if (failed?.path === 'customers' && input && typeof saved === 'object' && 'id' in saved) {
              await onAddInvoice({ ...input, customerId: (saved as { id: string }).id });
            } else if (failed?.path === 'invoices' && failed.operation === 'create' && input && typeof saved === 'object' && 'id' in saved) {
              const savedInvoice = { ...input, id: (saved as { id: string }).id } as Invoice;
              await afterInvoiceCreated(savedInvoice, input);
              if (input.type === 'recurring') await registerRecurringInvoice(savedInvoice);
            }
            closeInvoiceModal();
          }}
          onDismissSaveFailure={dismissSaveFailure} />
      )}
      <CustomerModal isOpen={isCustomerModalOpen} onClose={() => { dismissSaveFailure(); setIsCustomerModalOpen(false); }}
        onSave={async (cust) => {
          const saved = await onAddCustomer(cust);
          if (!saved) return false;
          setIsCustomerModalOpen(false);
          return true;
        }}
        saveFailure={lastSaveFailure}
        onRetrySave={async () => {
          const saved = await retryLastSave();
          if (saved) setIsCustomerModalOpen(false);
        }}
        onDismissSaveFailure={dismissSaveFailure} />
      {isPaymentModalOpen && paymentDocumentId && paymentContactId && (
        <ReceivePaymentModal isOpen={isPaymentModalOpen} onClose={() => setIsPaymentModalOpen(false)}
          defaultDirection="received" defaultDocumentId={paymentDocumentId} defaultContactId={paymentContactId} />
      )}
      {emailInvoice && <InvoiceEmailDialog invoice={emailInvoice} onClose={() => setEmailInvoice(null)} />}
      {spreadingInvoice && <SpreadDialog kind="invoice" document={spreadingInvoice} onClose={() => setSpreadingInvoice(null)} />}
      {isWriteOffOpen && selectedInvoiceForWriteOff && (
        <WriteOffModal isOpen={isWriteOffOpen} onClose={() => { setIsWriteOffOpen(false); setSelectedInvoiceForWriteOff(null); }} invoice={selectedInvoiceForWriteOff} />
      )}
      {previewPdfInvoice && (
        <PdfPreviewModal isOpen={!!previewPdfInvoice} onClose={() => setPreviewPdfInvoice(null)}
          title={t('invoiceModal.invoice2', { number: previewPdfInvoice.number || previewPdfInvoice.id })} documentType="invoice"
          documentId={previewPdfInvoice.id} workspaceId={currentWorkspaceId || 'default'}
          filename={`invoice_${previewPdfInvoice.number || previewPdfInvoice.id}.pdf`} />
      )}
    </>
  );

  if (selectedCustomerId && !focusedCustomerId && !focusedInvoiceId) {
    return (
      <>
        <CustomerRecordPage customerId={selectedCustomerId} onBack={() => setSelectedCustomerId(null)}
          onNewInvoice={customer => {
            setSelectedCustomerId(null);
            setNewInvoiceFor({ customerId: customer.id, customerName: customer.name });
            setIsInvoiceModalOpen(true);
          }} />
        {modals}
      </>
    );
  }

  if (focusedCustomerId) {
    return <><CustomerRecordPage customerId={focusedCustomerId} scopedLink onBack={clearFocusRecord}
              onNewInvoice={canEditContacts ? customer => { clearFocusRecord(); setNewInvoiceFor({ customerId: customer.id, customerName: customer.name }); setIsInvoiceModalOpen(true); } : undefined} />{modals}</>;
  }

  if (focusedInvoiceId) {
    return (
      <>
        <InvoiceRecordPage
          invoiceId={focusedInvoiceId}
          scopedLink
          onBack={() => clearFocusRecord()}
          onEdit={inv => { setNewInvoiceFor(inv); setIsInvoiceModalOpen(true); }}
          onSendEmail={inv => setEmailInvoice(inv)}
          onReceivePayment={openPaymentForInvoice}
          onPreviewPdf={inv => setPreviewPdfInvoice(inv)}
          onDownloadPdf={inv => downloadDocumentPdf('invoice', inv.id, currentWorkspaceId || 'default', `invoice_${inv.number || inv.id}.pdf`)}
          onVoid={inv => void voidInvoice(inv)}
          onOpenCustomer={customerId => { clearFocusRecord(); setSelectedCustomerId(customerId); }}
        />
        {modals}
      </>
    );
  }

  return (
    <div dir={directionOf(language)} lang={language} className="w-full space-y-6 p-4 sm:p-6 lg:p-8">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('sales.screen')} />
      <FreeInvoiceDraftBanner uid={sampleSession ? undefined : signedInUid} workspaceId={sampleSession ? undefined : workspaceIdNow || undefined} language={language} hidden={Boolean(freeDraft) || freeDraftDismissed} onClaimed={draft => { setFreeDraft(draft); setNewInvoiceFor(withCustomer(draft, customers)); setIsInvoiceModalOpen(true); }} />
      {loading && (invoices.length > 0 || customers.length > 0) && (
        <p role="status" className="text-xs text-[var(--muted)] px-1">{salesText('status.refreshing', 'Refreshing this screen…')}</p>
      )}

      <PageHeader icon={<TrendingUp className="w-6 h-6 text-[var(--pos)]" aria-hidden="true" />} title={salesText('title', 'Sales')}
        description={salesText('description', 'Invoices you send and the money customers owe you.')}>
        <SalesSubTabs
          active={subTab}
          estimatesModuleOn={estimatesModuleOn}
          labels={{
            invoices: salesText('tab.invoices', 'Invoices'),
            estimates: salesText('tab.estimates', 'Estimates'),
            customers: salesText('tab.customers', 'Customers'),
          }}
          onSelect={selectSubTab}
        />
        {subTab === 'invoices' && canEditContacts && (
          <button
            type="button"
            onClick={() => { setReceiptMode(true); setIsInvoiceModalOpen(true); }}
            title={t('sales.salePaidSpotInvoiceIts')}
            className="flex items-center gap-1.5 px-4 py-2 border border-[var(--line)] text-[var(--text)] rounded-xl text-xs font-bold hover:bg-[var(--ink)] transition-all cursor-pointer"
          >
            <Plus aria-hidden="true" size={15} />
            {salesText('action.saleReceipt', 'Sale receipt')}
          </button>
        )}
        {subTab === 'invoices' && canEditContacts && (
          <button
            type="button"
            onClick={() => setOpeningOpen(true)}
            title={t('sales.invoicesStillUnpaidWhenYou')}
            className="px-3 py-2 text-[var(--muted)] rounded-xl text-xs font-semibold hover:text-[var(--text)] hover:underline"
          >
            {salesText('action.openingInvoices', 'Opening invoices')}
          </button>
        )}
        {/* The estimates view carries its own "New Estimate" action in its own header. */}
        {subTab !== 'estimates' && canEditContacts && (
          <button
            type="button"
            onClick={() => (subTab === 'invoices' ? setIsInvoiceModalOpen(true) : setIsCustomerModalOpen(true))}
            className="flex items-center gap-1.5 px-4 py-2 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl text-xs font-bold hover:bg-[var(--brass-hover)] transition-all shadow-md hover:shadow-lg cursor-pointer active:scale-95"
          >
            <Plus aria-hidden="true" size={15} />
            {subTab === 'invoices' ? salesText('action.addInvoice', 'Add Invoice') : salesText('action.addCustomer', 'Add Customer')}
          </button>
        )}
      </PageHeader>

      {subTab !== 'estimates' && (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <motion.div
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] shadow-sm relative overflow-hidden"
        >
          <p className={cn('text-xs font-mono uppercase tracking-widest font-semibold mb-3', agingBuckets.overdue > 0 ? 'text-[var(--neg)]' : 'text-[var(--muted)]')}>
            {salesText('summary.overdue', 'Overdue')}
          </p>
          <p className={cn('text-2xl sm:text-3xl font-mono font-bold tracking-tight tabular-nums', agingBuckets.overdue > 0 ? 'text-[var(--neg)]' : 'text-[var(--muted)]')}>
            {formatCurrency(agingBuckets.overdue, homeCurrency)}
          </p>
          <div className="mt-3 flex items-center gap-2 text-xs font-mono text-[var(--muted)]">
            <AlertCircle aria-hidden="true" size={12} />
            {salesText('summary.pastDue', 'Past the due date')}
          </div>
        </motion.div>

        <motion.div
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] shadow-sm relative overflow-hidden"
        >
          <p className={cn('text-xs font-mono uppercase tracking-widest font-semibold mb-3', agingBuckets.dueSoon > 0 ? 'text-[var(--warn)] dark:text-[var(--warn)]' : 'text-[var(--muted)]')}>
            {salesText('summary.dueSoon', 'Due in the next 30 days')}
          </p>
          <p className={cn('text-2xl sm:text-3xl font-mono font-bold tracking-tight tabular-nums', agingBuckets.dueSoon > 0 ? 'text-[var(--warn)] dark:text-[var(--warn)]' : 'text-[var(--muted)]')}>
            {formatCurrency(agingBuckets.dueSoon, homeCurrency)}
          </p>
          <div className="mt-3 flex items-center gap-2 text-xs font-mono text-[var(--muted)]">
            <Activity aria-hidden="true" size={12} />
            {salesText('summary.notDue', 'Not yet due')}
          </div>
        </motion.div>

        <motion.div
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] shadow-sm relative overflow-hidden"
        >
          <p className="text-xs font-mono uppercase tracking-widest text-[var(--muted)] font-semibold mb-3">
            {salesText('summary.totalOwed', 'Total owed to you')}
          </p>
          <p className="text-2xl sm:text-3xl font-mono font-bold text-[var(--text)] tracking-tight tabular-nums">
            {formatCurrency(agingBuckets.total, homeCurrency)}
          </p>
          <div className="mt-3 flex items-center gap-2 text-xs font-mono text-[var(--muted)]">
            <ShieldCheck aria-hidden="true" size={12} className="text-[var(--brass-text)]" />
            {salesText('summary.unpaid', 'Unpaid invoices, all customers')}
          </div>
        </motion.div>
      </div>
      )}

      {subTab === 'invoices' && (
        <div className="ledger-card p-3 sm:p-4 rounded-xl overflow-hidden">
          <TanStackDataGrid
            dir={directionOf(language)}
            caption={salesText('tab.invoices', 'Invoices')}
            data={filteredInvoices}
            columns={invoiceList.columns} columnNames={invoiceList.columnNames} exportConfig={invoiceList.exportConfig}
            totalCount={invoices.length}
            loading={loading}
            loadingWhat={t('sales.invoices')}
            loadingState={<LoadingState what={t('sales.invoices')} />}
            searchValue={searchTerm}
            onSearchChange={setSearchTerm}
            manualFilter
            searchPlaceholder={salesText('search.invoices', 'Search invoices by customer or number...')}
            pageSize={100}
            hidePaginationOnSinglePage
            toolbarExtra={
              <ListSavedFiltersMenu
                listId="invoices"
                current={{ search: searchTerm }}
                onApply={payload => setSearchTerm(payload.search || '')}
              />
            }
            columnScope="sales-invoices"
            columnLabel={t('sales.invoices2')}
            selectable
            selectedIds={pickedInvoices}
            onSelectionChange={setPickedInvoices}
            selectAllLabel={salesText('table.selectAll', 'Select all invoices shown')}
            selectRowLabel={inv => t('sales.selectInvoice', { number: inv.number || '' }).trim()}
            bulkActions={currentWorkspaceId ? (
              <DocumentBulkBar
                type="invoice"
                noun="invoice"
                ids={[...pickedInvoices].filter(id => filteredInvoices.some(i => i.id === id))}
                documents={filteredInvoices.filter(i => pickedInvoices.has(i.id))}
                workspaceId={currentWorkspaceId}
                onClear={() => setPickedInvoices(new Set())}
              />
            ) : undefined}
            mobileLayout="table"
            getRowProps={inv => ({
              id: recordElementId('invoice', inv.id),
              'data-record-id': inv.id,
              className: cn('group', focusedInvoiceId === inv.id && 'ring-2 ring-inset ring-[var(--focus)]'),
            })}
            footerContent={<DocumentTotalsFoot docs={filteredInvoices} homeCurrency={homeCurrency} colSpan={8 + invoiceList.ownCount} noun="invoice" />}
            emptyState={(
              <EmptyState
                title={salesText('empty.noInvoices', 'No invoices yet')}
                description={salesText('empty.createFirstInvoice', 'Create your first invoice to bill a customer.')}
                actionLabel={canEditContacts ? salesText('empty.createInvoice', 'Create invoice') : undefined}
                onAction={canEditContacts ? () => setIsInvoiceModalOpen(true) : undefined}
              />
            )}
            filteredEmptyState={(
              <EmptyState
                title={salesText('empty.noInvoiceMatches', 'No invoices match your search')}
                description={salesText('empty.tryAnotherSearch', 'Try another name or number.')}
              />
            )}
          />
        </div>
      )}

      {subTab === 'customers' && (
        <div className="ledger-card p-3 sm:p-4 rounded-xl overflow-hidden space-y-4">
          {customers.length > 0 && (
            <div className="space-y-2">
              <TagFilter tags={customerTags} value={customerTag} onChange={setCustomerTag} label={t('sales.showCustomersTag')} />
              <div className="flex flex-wrap items-center gap-2">
                <EmailStatementsButton className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[var(--line)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50" />
                <ShowArchivedToggle count={archivedCustomers} on={showArchivedCustomers} onChange={setShowArchivedCustomers} noun="customer" />
              </div>
            </div>
          )}
          {canEditContacts && (
            <InlineAdd
              label={t('sales.newCustomerName')}
              placeholder={t('sales.addCustomerTypeNamePress')}
              existing={customers.map(c => c.name)}
              onAdd={name => addEntity('customers', { name, status: 'active' }, t('sales.customerAdded', { name }))}
            />
          )}
          <TanStackDataGrid
            dir={directionOf(language)}
            caption={salesText('tab.customers', 'Customers')}
            data={filteredCustomers}
            columns={customerList.columns} columnNames={customerList.columnNames} exportConfig={customerList.exportConfig}
            totalCount={customers.length}
            loading={loading}
            loadingWhat={t('sales.customers')}
            loadingState={<LoadingState what={t('sales.customers')} />}
            searchValue={customerSearchTerm}
            onSearchChange={setCustomerSearchTerm}
            manualFilter
            searchPlaceholder={salesText('search.customers', 'Search customers by name or email...')}
            pageSize={50}
            hidePaginationOnSinglePage
            columnScope="sales-customers"
            columnLabel={t('sales.customers2')}
            mobileLayout="cards"
            renderCard={cust => (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <InlineEdit
                      value={cust.name}
                      label={t('sales.name', { name: cust.name })}
                      canEdit={canEditContacts}
                      validate={v => (String(v) ? null : t('sales.customerNeedsName'))}
                      onSave={v => updateEntity('customers', cust.id, { name: v }, t('sales.nameSaved'))}
                      className="font-bold text-[var(--text)] text-base"
                    />
                    <ArchivedBadge party={cust} />
                    <p className="text-xs text-[var(--muted)] truncate">{cust.email || cust.phone || '—'}</p>
                  </div>
                  <span className="font-mono font-bold text-sm tabular-nums text-[var(--text)] shrink-0">
                    {formatCurrency(customerBalances[cust.id] ?? 0, homeCurrency)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]">
                  <PartyDetailButton id={detailOpenerId(cust.id)} side="customer" name={cust.name} onOpen={() => setSelectedCustomerId(cust.id)} />
                  <div className="flex items-center gap-1">
                    {canEditContacts && (
                      <button
                        type="button"
                        onClick={() => {
                          setNewInvoiceFor({ customerId: cust.id, customerName: cust.name });
                          setIsInvoiceModalOpen(true);
                        }}
                        className="inline-flex items-center justify-center min-h-11 min-w-11 p-2 text-[var(--pos)] hover:bg-[var(--pos)]/10 rounded"
                        title={t('sales.enterInvoice')}
                        aria-label={t('sales.enterInvoice2', { name: cust.name })}
                      >
                        <Plus aria-hidden="true" size={16} />
                      </button>
                    )}
                    {canEditContacts && <PartyRowActions side="customer" party={cust} />}
                  </div>
                </div>
              </div>
            )}
            getRowProps={() => ({ className: 'group' })}
            emptyState={(
              <EmptyState
                title={salesText('empty.noCustomers', 'No customers yet')}
                description={salesText('empty.addCustomerFirst', 'Add a customer before creating their first invoice.')}
                actionLabel={canEditContacts ? salesText('empty.addFirstCustomer', 'Add first customer') : undefined}
                onAction={canEditContacts ? () => setIsCustomerModalOpen(true) : undefined}
              />
            )}
            filteredEmptyState={(
              <EmptyState
                title={salesText('empty.noCustomerMatches', 'No customers match these filters')}
                description={salesText('empty.changeCustomerFilters', 'Choose another tag or show archived customers.')}
              />
            )}
          />
        </div>
      )}

      {estimatesModuleOn && subTab === 'estimates' && (
        <React.Suspense fallback={<LoadingState what={t('sales.estimates')} />}>
          <EstimatesTab />
        </React.Suspense>
      )}

      {modals}
    </div>
  );
}
