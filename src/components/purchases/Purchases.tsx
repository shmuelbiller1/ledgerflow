import { useKeptState } from '../../hooks/useKeptState';
import { useNewRecord } from '../../hooks/useNewRecord';
import { PartyDetailButton } from '../common/PartyDetailButton';
import { PageHeader } from '../ui/PageHeader';
import { useDetailReturnFocus } from '../../hooks/useDetailReturnFocus';
import React, { useCallback, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import InlineEdit from '../ui/InlineEdit';
import InlineAdd from '../ui/InlineAdd';
import { suggestionsFrom } from '../../lib/inlineEdit';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { ShoppingBag, Plus, DollarSign } from 'lucide-react';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import DocumentBulkBar from '../ui/DocumentBulkBar';
import ListSavedFiltersMenu from '../ui/ListSavedFiltersMenu';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { identityScope } from '../../lib/serverAction';
import { db } from '../../firebase';
import { doc, getDoc } from '../../lib/db/firestore';
import type { Bill, Vendor } from '../../types';
import { useRecordFocus, recordElementId } from '../../hooks/useRecordFocus';
import { formatCurrency, safeConfirm } from '../../lib/utils';
import { undoSpreadRequest } from '../../services/spreadActions';
import SpreadBillDialog from './SpreadBillDialog';
import PaymentRunDialog from './PaymentRunDialog';
import ExpenseClaims, { type NewClaim } from './ExpenseClaims';
import { claimBill, claimDecision, claimOf } from '../../lib/expenseClaims';
import { calculateAmountDue } from '../../lib/documentMath';
import BillModal from './BillModal';
import VendorModal from './VendorModal';
import TagFilter from '../common/TagFilter';
import DocumentTotalsFoot from '../ui/DocumentTotalsFoot';
import { recurringBillSchedule } from '../../lib/recurringBills';
import type { BillDraft } from './BillModal';
import { allTags, hasTag, isArchivedParty } from '../../lib/contacts';
import PartyRowActions, { ArchivedBadge, ShowArchivedToggle } from '../common/PartyRowActions';
import VendorRecordPage from './VendorRecordPage';
import BillRecordPage from './BillRecordPage';
import { buildBillColumns } from './billColumns';
import { useOwnFieldColumns } from '../../hooks/useOwnFieldColumns';
import { ownFieldText } from '../../lib/customFields';
import { billApprovalInbox, billHeldForApproval, mayDecideHeldBills } from '../../lib/billApproval';
import BillApprovalsInbox from './BillApprovalsInbox';
import VendorUploadsInbox from './VendorUploadsInbox';
import { billMayBeVoided } from './billVoidEligibility';
import ReceivePaymentModal from '../sales/ReceivePaymentModal';
import { toast } from 'sonner';
import { attachFiles, attachSummary } from '../../services/attachmentActions';
import { ensureBillDimensionNodes } from '../../lib/dimensionNodeActions';
import OpeningDocumentsDialog from '../common/OpeningDocumentsDialog';
import { deleteWithUndo } from '../../lib/undoableDelete';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { LoadingState } from '../ui/LoadingState';
import { EmptyState } from '../ui/EmptyState';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { billListExport, vendorListExport } from '../../lib/listCsvExports';
import ExpectedBills from './ExpectedBills';
import type { ExpectedBill } from '../../lib/expectedBills';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { useUIStore } from '../../stores/useUIStore';
import { inBackground } from '../../lib/inBackground';
import { ReceiptFollowUpInbox } from './ReceiptFollowUpInbox';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useVendorBalances } from '../../hooks/usePartyBalances';

const NO_VENDORS: Vendor[] = [];
const NO_BILLS: Bill[] = [];

/** Accounts payable workspace screen for vendor bills, recurring schedules, and vendor management. */
export default function Purchases() {
  const t = useArea(purchases);
  // EU-G1: visible text goes through the EN/HE table (src/lib/i18n/screenTranslations.ts)
  const language = useUIStore(s => s.language);
  const purchasesText = useCallback((key: string, fallback: string) => translateScreenString('purchases', key, language, fallback), [language]);
  const vendors = useLedgerStore(s => s.vendors) ?? NO_VENDORS;
  const bills = useLedgerStore(s => s.bills) ?? NO_BILLS;
  const accounts = useLedgerStore(s => s.accounts) || [];
  const { loading } = useLedgerCollections('bills', 'vendors');
  const schedules = useLedgerStore(s => s.recurring) || [];
  useLedgerCollections('recurring');
  // A-235: the same notice every screen uses when its data could not be loaded
  const dataHealth = useScreenDataHealth(['bills', 'vendors', 'recurring', 'accounts']);
  const { addEntity, updateEntity, deleteEntity, lastSaveFailure, retryLastSave, dismissSaveFailure } = useEntityOperations();
  const currentRole = useCurrentRole();
  const canEditContacts = currentRole !== 'viewer';
  const openRecord = useUIStore(s => s.openRecord);
  const clearFocusRecord = useUIStore(s => s.clearFocusRecord);
  const [activeSubTab, setActiveSubTab] = useState<'bills' | 'vendors'>('bills');
  const [selectedVendorId, setSelectedVendorId] = useState<string | null>(null);
  const detailOpenerId = useDetailReturnFocus(selectedVendorId);
  const [searchTerm, setSearchTerm] = useKeptState('purchases.search', '');
  const [isBillModalOpen, setIsBillModalOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<Partial<Bill> | undefined>(undefined);
  const [previewBill, setPreviewBill] = useState<Bill | null>(null);
  const [spreadingBill, setSpreadingBill] = useState<Bill | null>(null);
  const [paymentRunOpen, setPaymentRunOpen] = useState(false);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [pickedBills, setPickedBills] = useState<Set<string>>(() => new Set());
  const pdfWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const homeCurrency = useBookCurrency();
  // J-15: the lists' "Export CSV" — shown rows in the shown order, hidden columns left out, money in its currency's decimals
  const billExport = useMemo(() => billListExport(homeCurrency, purchasesText('action.exportCsv', 'Export CSV')), [homeCurrency, purchasesText]);
  const vendorBalances = useVendorBalances(homeCurrency);
  const vendorExport = useMemo(() => vendorListExport(vendorBalances, homeCurrency, purchasesText('action.exportCsv', 'Export CSV')), [vendorBalances, homeCurrency, purchasesText]);
  // A record link (#purchases/bill/<id>, e.g. from Data Health) opens this bill's record page.
  const focusedBillId = useRecordFocus('bill', { ready: bills.length > 0, onFocus: () => { setActiveSubTab('bills'); setSelectedVendorId(null); setSearchTerm(''); } });
  const billOpenerId = useDetailReturnFocus(focusedBillId);
  const focusedVendorId = useRecordFocus('vendor', { ready: false, onFocus: () => { setActiveSubTab('vendors'); setSelectedVendorId(null); setSearchTerm(''); } });
  const [isVendorModalOpen, setIsVendorModalOpen] = useState(false);
  useNewRecord('bill', canEditContacts, () => {
    setActiveSubTab('bills'); setSelectedVendorId(null); setEditingBill(undefined); setIsBillModalOpen(true);
  });
  useNewRecord('vendor', canEditContacts, () => {
    setActiveSubTab('vendors'); setSelectedVendorId(null); setIsVendorModalOpen(true);
  });

  // the claims stand above the bills; the panel itself opens the form
  const claimAsked = useUIStore(s => s.newRecord === 'expenseClaim');
  if (claimAsked && (activeSubTab !== 'bills' || selectedVendorId)) { setActiveSubTab('bills'); setSelectedVendorId(null); }

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentDocumentId, setPaymentDocumentId] = useState<string | null>(null);
  const [paymentContactId, setPaymentContactId] = useState<string | null>(null);

  // P-3: bills held for approval (pending and over the limit), with a filter to see only those
  const approvalSettings = useAuthStore(s => s.getCurrentWorkspace()?.invoiceApproval);
  const isHeld = useCallback((b: Bill) => billHeldForApproval(b, homeCurrency, approvalSettings), [homeCurrency, approvalSettings]);
  const heldCount = useMemo(() => bills.filter(isHeld).length, [bills, isHeld]);
  const [heldOnly, setHeldOnly] = useState(false);
  // P-2: the approvals inbox, for whoever may decide a held bill (owners, accountants, an active delegate)
  const inboxRows = useMemo(() => billApprovalInbox(bills, homeCurrency, approvalSettings), [bills, homeCurrency, approvalSettings]);
  const inboxActor = useAuthStore(s => s.user);
  const inboxGuest = useAuthStore(s => s.isGuest && !s.user);
  const inboxWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  // nobody signed in (the guest sample) sees the inbox only when something is waiting: an empty state is for approvers
  const showInbox = canEditContacts && mayDecideHeldBills(inboxWorkspace, inboxActor?.uid, new Date().toISOString(), inboxGuest)
    && (inboxRows.length > 0 || Boolean(inboxActor?.uid));
  // G-17: files vendors sent through their upload links, for the people who may accept or reject them
  const showVendorUploads = Boolean(inboxActor?.uid) && !inboxGuest && Boolean(pdfWorkspaceId)
    && (currentRole === 'owner' || currentRole === 'accountant' || currentRole === 'bookkeeper');
  const filteredBills = useMemo(() => {
    return bills.filter(b => {
      if (heldOnly && !isHeld(b)) return false;
      const matchText = `${b.vendorName || ''} ${b.number || ''} ${ownFieldText(b)}`.toLowerCase();
      return matchText.includes(searchTerm.toLowerCase());
    });
  }, [bills, searchTerm, heldOnly, isHeld]);

  const [billLimit, setBillLimit] = useState(100);
  /**
   * The focused bill (a `#purchases/bill/<id>` link) is moved to the front, not appended as row 101: the grid
   * pages at `billLimit`, so an appended row would sit on a page nobody turns to and the link would scroll to
   * nothing. Front keeps it on the first page, where the link lands.
   */
  const visibleBills = useMemo(() => {
    const focused = focusedBillId ? filteredBills.find(b => b.id === focusedBillId) : undefined;
    const rest = focused ? filteredBills.filter(b => b.id !== focused.id) : filteredBills;
    const sliced = rest.slice(0, Math.max(billLimit - (focused ? 1 : 0), 0));
    return focused ? [focused, ...sliced] : sliced;
  }, [filteredBills, billLimit, focusedBillId]);

  const [vendorTag, setVendorTag] = useState<string | null>(null);
  const vendorTags = useMemo(() => allTags(vendors), [vendors]);
  const vendorCategories = useMemo(() => suggestionsFrom(vendors, v => v.category), [vendors]);
  const [showArchivedVendors, setShowArchivedVendors] = useState(false);
  const archivedVendors = useMemo(() => vendors.filter(isArchivedParty).length, [vendors]);
  const filteredVendors = useMemo(() => {
    return vendors.filter(v => {
      const matchText = `${v.name} ${v.email || ''} ${v.phone || ''} ${v.category || ''} ${(v.tags || []).join(' ')} ${ownFieldText(v)}`.toLowerCase();
      return matchText.includes(searchTerm.toLowerCase()) && hasTag(v, vendorTag) && (showArchivedVendors || !isArchivedParty(v));
    });
  }, [vendors, searchTerm, vendorTag, showArchivedVendors]);

  const handleAddVendor = async (data: Partial<Vendor>) => {
    const created = await addEntity('vendors', data, t('purchases.vendorSuccessfullyCreated'));
    if (!created) return false;
    setIsVendorModalOpen(false);
    return true;
  };

  // F-8: the bill input of the save being retried, so the retry can resume the post-save steps
  // (attachments, recurring) after the entity write is re-sent idempotently.
  const [pendingBillInput, setPendingBillInput] = useState<BillDraft | null>(null);

  /** Ensures bill dimension labels exist in the workspace, then creates or updates the bill and its attachments. */
  const handleAddBill = async (input: BillDraft) => {
    setPendingBillInput(input);
    const { recurringInterval: _ri, attachmentFiles: _af, ...rawData } = input;
    let data: typeof rawData;
    try {
      data = await ensureBillDimensionNodes(rawData);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('purchases.couldNotSaveDimensionLabel'));
      throw err;
    }
    if (data.id) {
      const { id, ...updates } = data;
      if (!await updateEntity('bills', id, { ...updates, ...(editingBill?.id === id ? { openedAs: editingBill } : {}) }, t('purchases.billUpdated'))) throw new Error(t('purchases.billUpdateWasNotSaved'));
    } else {
      const created = await addEntity('bills', data, t('purchases.billSuccessfullyRecorded'));
      if (!created) throw new Error(t('purchases.billWasNotSaved'));
      await finishBillSave(created, input);
    }
    setIsBillModalOpen(false);
    setEditingBill(undefined);
  };

  /** F-8: the post-save steps of a new bill — attachments and the recurring schedule. A Retry of a
   *  failed save runs them with the saved bill, so the workflow resumes instead of closing half done. */
  const finishBillSave = useCallback(async (created: { id: string }, input: BillDraft) => {
    const { recurringInterval, attachmentFiles, ...data } = input;
    const uid = useAuthStore.getState().user?.uid;
    if (uid && attachmentFiles?.length) {
      const { ok, message } = attachSummary(await attachFiles(useAuthStore.getState().currentWorkspaceId || '', uid, { collection: 'bills', id: created.id, label: `Bill ${data.number || ''}`.trim() }, attachmentFiles));
      if (ok) toast.success(message); else toast.error(message);
    }
    if (recurringInterval) await addEntity('recurring', recurringBillSchedule(data, recurringInterval), purchases.t('purchases.recurringBillScheduled'));
  }, [addEntity]);

  const recordExpected = (e: ExpectedBill) => {
    const last = bills.find(b => b.id === e.lastBillId);
    const { id: _id, number: _number, date: _date, dueDate: _due, status: _status, amountPaidCents: _paid, settledByRecordsCents: _settled,
      createdAt: _created, updatedAt: _updated, metadata: _metadata, ...copy } = (last || {}) as Bill;
    setEditingBill({ ...copy, vendorId: e.vendorId, vendorName: e.vendorName });
    setIsBillModalOpen(true);
  };
  const stopExpecting = (e: ExpectedBill) =>
    updateEntity('vendors', e.vendorId, { billsExpected: false }, t('purchases.billsFromNoLongerExpected', { vendorName: e.vendorName }));

  const currentUser = useAuthStore(s => s.user);
  const submitClaim = async (c: NewClaim) => {
    let payee: { id: string; name: string } | undefined = vendors.find(v => v.name.trim().toLowerCase() === c.payeeName.toLowerCase());
    if (!payee) {
      const created = await addEntity('vendors', { name: c.payeeName, type: 'employee', category: 'Employee', status: 'active' }, t('purchases.addedAsSomeonePayBack', { payeeName: c.payeeName }));
      if (!created) return false;
      payee = { id: created.id, name: c.payeeName };
    }
    // G-18: a receipt the person already snapped is this claim, not a second copy of it. Answering
    // "who paid" is what turns the draft into a submitted claim; the same photo stays linked to it.
    const snapped = c.receiptDocId ? bills.find(b => b.metadata?.expenseClaim && claimOf(b)?.state === 'draft' && b.metadata?.receiptDocId === c.receiptDocId) : undefined;
    if (snapped) {
      const submitted = claimBill({
        payee, date: c.date, lines: c.lines, note: c.note, currency: homeCurrency, now: new Date().toISOString(),
        submittedBy: currentUser?.uid || '', submittedByName: currentUser?.displayName || currentUser?.email || undefined,
      });
      return await updateEntity('bills', snapped.id, {
        vendorId: submitted.vendorId, vendorName: submitted.vendorName, date: submitted.date, dueDate: submitted.dueDate,
        status: submitted.status, amountCents: submitted.amountCents, splits: submitted.splits,
        metadata: { ...(snapped.metadata || {}), ...submitted.metadata, receiptDocId: snapped.metadata?.receiptDocId },
      }, t('purchases.expenseClaimSubmittedApproval'));
    }
    return Boolean(await addEntity('bills', claimBill({
      payee, date: c.date, lines: c.lines, note: c.note, currency: homeCurrency, now: new Date().toISOString(),
      submittedBy: currentUser?.uid || '', submittedByName: currentUser?.displayName || currentUser?.email || undefined,
    }), t('purchases.expenseClaimSubmittedApproval')));
  };
  const decideClaim = (b: Bill, approve: boolean, reason?: string) =>
    updateEntity('bills', b.id, claimDecision(b, approve, currentUser?.uid || '', new Date().toISOString(), reason), approve ? t('purchases.claimApprovedNowBillPay') : t('purchases.claimRejected'));

  const describeBill = (b: Bill) => {
    const values = { vendorName: b.vendorName || purchases.t('purchases.thisVendor'), amount: formatCurrency(b.amountCents || 0, b.currency) };
    return b.number ? purchases.t('purchases.billNamed', { ...values, number: b.number }) : purchases.t('purchases.billUnnumbered', values);
  };

  const handleDeleteBill = useCallback(async (b: Bill) => {
    const at = useLedgerStore.getState().bills.findIndex(x => x.id === b.id);
    deleteWithUndo({
      key: `bills/${b.id}`,
      label: purchases.t('purchases.draft', { describeBill: describeBill(b) }),
      hide: () => useLedgerStore.setState(s => ({ bills: s.bills.filter(x => x.id !== b.id) })),
      restore: () => useLedgerStore.setState(s => {
        const rows = s.bills.filter(x => x.id !== b.id);
        rows.splice(at < 0 ? rows.length : Math.min(at, rows.length), 0, b);
        return { bills: rows };
      }),
      commit: async () => { await deleteEntity('bills', b.id); },
    });
  }, [deleteEntity]);

  const undoSpread = useCallback((b: Bill) => undoSpreadRequest('bill', b.workspaceId, b.id), []);

  const handleUndoSpread = useCallback(async (b: Bill) => {
    if (safeConfirm(purchases.t('purchases.undoSpreadItsMonthlyEntries', { describeBill: describeBill(b) })) && await undoSpread(b)) {
      toast.success(purchases.t('purchases.spreadUndone'));
    }
  }, [undoSpread]);

  const handleVoidBill = useCallback(async (b: Bill) => {
    // The row/page may be stale by the time the confirmation is answered. The server also
    // checks settlements, but do not start a reversal from a now-paid or submitted bill.
    const workspaceId = useAuthStore.getState().currentWorkspaceId;
    if (!canEditContacts || !workspaceId || b.workspaceId !== workspaceId) return;
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    const readCurrent = async (): Promise<Bill | undefined> => {
      const snapshot = await getDoc(doc(db, 'bills', b.id));
      const data = snapshot.data();
      return scope.isCurrent() && data?.workspaceId === workspaceId ? { ...data, id: b.id } as Bill : undefined;
    };
    let current: Bill | undefined;
    try { current = await readCurrent(); } catch { toast.error(t('purchases.couldNotCheckBillTry')); return; }
    if (!scope.isCurrent() || !current || !billMayBeVoided(current)) {
      toast.error(t('purchases.billHasChangedHasPayment'));
      return;
    }
    const spread = current.prepaidSchedule ? ` ${t('purchases.itsSpreadOverMonthsUndone')}` : '';
    if (safeConfirm(t('purchases.voidStaysRecordAsVoid', { describeBill: describeBill(current), spread }))) {
      if (current.prepaidSchedule && !(await undoSpread(current))) return;
      let latest: Bill | undefined;
      try { latest = await readCurrent(); } catch { toast.error(t('purchases.couldNotCheckBillTry')); return; }
      if (!scope.isCurrent() || !latest || !billMayBeVoided(latest)) {
        toast.error(t('purchases.billHasChangedHasPayment'));
        return;
      }
      await updateEntity('bills', latest.id, { status: 'void' }, t('purchases.billVoided'));
    }
  }, [canEditContacts, undoSpread, updateEntity, t]);

  const openBillPayment = useCallback((bill: Bill) => {
    if (!bill.vendorId || !['approved', 'unpaid', 'overdue', 'partially_paid'].includes(bill.status) ||
        calculateAmountDue(bill) <= 0 || claimOf(bill)?.state === 'submitted') {
      toast.error(purchases.t('purchases.approveBillCheckWhatStill'));
      return;
    }
    setPaymentDocumentId(bill.id);
    setPaymentContactId(bill.vendorId);
    setIsPaymentModalOpen(true);
  }, []);
  const openBillEditor = useCallback((bill: Bill) => {
    setEditingBill(bill);
    setIsBillModalOpen(true);
  }, []);

  const billColumns = useMemo(() => buildBillColumns({
    purchasesText, canEditContacts, updateEntity, billOpenerId, openRecord,
    onPreviewPdf: setPreviewBill,
    onEdit: openBillEditor,
    onUndoSpread: handleUndoSpread,
    onSpread: setSpreadingBill,
    onPay: openBillPayment,
    onVoid: handleVoidBill,
    onDelete: handleDeleteBill,
    isHeld,
  }), [purchasesText, canEditContacts, updateEntity, billOpenerId, openRecord, openBillEditor, handleUndoSpread, openBillPayment, handleVoidBill, handleDeleteBill, isHeld]);

  const vendorColumns = useMemo<ColumnDef<Vendor, unknown>[]>(() => {
    const base: ColumnDef<Vendor, unknown>[] = [
      {
        accessorKey: 'name',
        header: purchasesText('col.vendorName', 'Vendor Name'),
        cell: ({ row }) => {
          const v = row.original;
          return (
            <div>
              <InlineEdit
                value={v.name}
                label={`${purchasesText('label.nameOf', 'Name of')} ${v.name}`}
                canEdit={canEditContacts}
                validate={x => (String(x) ? null : t('purchases.vendorNeedsName'))}
                onSave={x => updateEntity('vendors', v.id, { name: x }, t('purchases.nameSaved'))}
                className="font-semibold text-[var(--text)]"
              />
              <ArchivedBadge party={v} />
              <PartyDetailButton id={detailOpenerId(v.id)} side="vendor" name={v.name} onOpen={() => setSelectedVendorId(v.id)} />
            </div>
          );
        },
      },
      {
        accessorKey: 'category',
        header: purchasesText('col.category', 'Category'),
        cell: ({ row }) => {
          const v = row.original;
          return (
            <InlineEdit
              value={v.category}
              label={`${purchasesText('label.categoryOf', 'Category of')} ${v.name}`}
              placeholder={purchasesText('fallback.standard', 'Standard')}
              canEdit={canEditContacts}
              suggestions={vendorCategories}
              onSave={x => updateEntity('vendors', v.id, { category: x }, t('purchases.categorySaved'))}
            />
          );
        },
      },
      {
        accessorKey: 'email',
        header: purchasesText('col.email', 'Email'),
        cell: ({ row }) => {
          const v = row.original;
          return (
            <InlineEdit
              kind="email"
              value={v.email}
              label={`${purchasesText('label.emailOf', 'Email of')} ${v.name}`}
              placeholder={purchasesText('placeholder.email', 'Add email')}
              canEdit={canEditContacts}
              onSave={x => updateEntity('vendors', v.id, { email: x }, t('purchases.emailSaved'))}
            />
          );
        },
      },
      {
        accessorKey: 'phone',
        header: purchasesText('col.phone', 'Phone'),
        cell: ({ row }) => {
          const v = row.original;
          return (
            <InlineEdit
              kind="tel"
              value={v.phone}
              label={`${purchasesText('label.phoneOf', 'Phone of')} ${v.name}`}
              placeholder={purchasesText('placeholder.phone', 'Add phone')}
              canEdit={canEditContacts}
              onSave={x => updateEntity('vendors', v.id, { phone: x }, t('purchases.phoneSaved'))}
            />
          );
        },
      },
      {
        id: 'balanceCents', accessorFn: v => vendorBalances[v.id] ?? 0,
        header: purchasesText('col.outstanding', 'Outstanding balance'),
        cell: ({ row }) => (
          <span className="block text-right font-mono font-bold text-[var(--text)] tabular-nums">
            {formatCurrency(vendorBalances[row.original.id] ?? 0, homeCurrency)}
          </span>
        ),
      },
    ];
    const actionsCol: ColumnDef<Vendor, unknown> = {
      id: 'actions',
      enableSorting: false,
      header: () => <span className="sr-only">{purchasesText('col.actions', 'Actions')}</span>,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <PartyRowActions side="vendor" party={row.original} />
        </div>
      ),
    };
    return canEditContacts ? [...base, actionsCol] : base;
  }, [purchasesText, canEditContacts, detailOpenerId, vendorCategories, updateEntity, vendorBalances, homeCurrency, t]);
  // the owner's own fields are columns of the list, of its chooser and of its file
  const billList = useOwnFieldColumns('bill', { columns: billColumns, exportConfig: billExport,
    columnNames: [t('purchases.selection'), t('billModal.vendor'), t('purchases.bill'), t('purchases.date'), t('billModal.dueDate'), t('billModal.status'), t('purchases.amount'), t('purchases.actions')] });
  const vendorList = useOwnFieldColumns('vendor', { columns: vendorColumns, exportConfig: vendorExport,
    columnNames: [t('purchases.vendorName'), t('purchases.category'), t('purchases.email'), t('purchases.phone'), t('purchases.outstandingBalance'), ...(canEditContacts ? ['Actions'] : [])] }, canEditContacts);

  const modals = (
    <>
      {isBillModalOpen && (
        <BillModal
          key={editingBill?.id || 'new'}
          isOpen={isBillModalOpen}
          onClose={() => { dismissSaveFailure(); setPendingBillInput(null); setIsBillModalOpen(false); setEditingBill(undefined); }}
          onSave={handleAddBill}
          vendors={vendors}
          accounts={accounts}
          initialBill={editingBill}
          saveFailure={lastSaveFailure}
          onRetrySave={async () => {
            const failed = lastSaveFailure;
            const saved = await retryLastSave();
            if (!saved) return;
            if (failed?.path === 'bills' && failed.operation === 'create' && pendingBillInput && typeof saved === 'object' && 'id' in saved) {
              await finishBillSave(saved as { id: string }, pendingBillInput);
            }
            dismissSaveFailure();
            setPendingBillInput(null);
            setIsBillModalOpen(false);
            setEditingBill(undefined);
          }}
          onDismissSaveFailure={dismissSaveFailure}
        />
      )}

      <VendorModal
        isOpen={isVendorModalOpen}
        onClose={() => { dismissSaveFailure(); setIsVendorModalOpen(false); }}
        onSave={handleAddVendor}
        saveFailure={lastSaveFailure}
        onRetrySave={async () => {
          const saved = await retryLastSave();
          if (saved) setIsVendorModalOpen(false);
        }}
        onDismissSaveFailure={dismissSaveFailure}
      />

      {spreadingBill && <SpreadBillDialog bill={spreadingBill} onClose={() => setSpreadingBill(null)} />}
      {paymentRunOpen && <PaymentRunDialog bills={bills} vendors={vendors} onClose={() => setPaymentRunOpen(false)} />}
      {openingOpen && <OpeningDocumentsDialog side="vendor" onClose={() => setOpeningOpen(false)} />}
      {isPaymentModalOpen && paymentDocumentId && paymentContactId && (
        <ReceivePaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          defaultDirection="made"
          defaultDocumentId={paymentDocumentId}
          defaultContactId={paymentContactId}
        />
      )}
      {previewBill && pdfWorkspaceId && (
        <PdfPreviewModal isOpen onClose={() => setPreviewBill(null)} title={`${purchasesText('title.bill', 'Bill')} ${previewBill.number || previewBill.id}`}
          documentType="bill" documentId={previewBill.id} workspaceId={pdfWorkspaceId} filename={`bill_${previewBill.number || previewBill.id}.pdf`} />
      )}
    </>
  );

  if (selectedVendorId && !focusedVendorId && !focusedBillId) {
    return <>
      <VendorRecordPage vendorId={selectedVendorId} onBack={() => setSelectedVendorId(null)}
        onNewBill={vendor => {
          setSelectedVendorId(null);
          setEditingBill({ vendorId: vendor.id, vendorName: vendor.name });
          setIsBillModalOpen(true);
        }} />
      {modals}
    </>;
  }

  if (focusedVendorId) {
    return <><VendorRecordPage vendorId={focusedVendorId} scopedLink onBack={clearFocusRecord}
      onNewBill={vendor => { clearFocusRecord(); setEditingBill({ vendorId: vendor.id, vendorName: vendor.name }); setIsBillModalOpen(true); }} />{modals}</>;
  }

  if (focusedBillId) {
    return <>
      <BillRecordPage billId={focusedBillId} scopedLink onBack={clearFocusRecord}
        onEdit={openBillEditor}
        onPay={openBillPayment}
        onPreviewPdf={bill => setPreviewBill(bill)}
        onVoid={bill => { void handleVoidBill(bill); }}
        onOpenVendor={id => { clearFocusRecord(); setSelectedVendorId(id); }}
        onApproveClaim={bill => { inBackground(decideClaim(bill, true)); }}
      />
      {modals}
    </>;
  }

  return (
    <div className="w-full space-y-6 p-4 sm:p-6 lg:p-8">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={purchasesText('what.screen', 'this screen')} />
      <PageHeader
        icon={<ShoppingBag className="w-6 h-6 text-[var(--pos)]" aria-hidden="true" />}
        title={purchasesText('page.title', 'Purchases')}
        description={purchasesText('page.description', 'Bills from vendors, the vendors themselves and what you owe them.')}
      >
        {activeSubTab === 'bills' && <ReceiptFollowUpInbox />}
        {activeSubTab === 'bills' && canEditContacts && (
          <button
            type="button"
            onClick={() => setPaymentRunOpen(true)}
            title={purchasesText('title.payRun', 'Pay every bill due by a date and download the bank file')}
            className="px-4 py-2 bg-[var(--surface)] hover:bg-[var(--elevated)] dark:bg-[var(--surface)] dark:hover:bg-[var(--surface)] text-[var(--text)] font-semibold rounded-lg flex items-center gap-2 text-sm shadow-sm transition-colors border border-[var(--line)]"
          >
            <DollarSign className="w-4 h-4" aria-hidden="true" />
            {purchasesText('action.paymentRun', 'Payment run')}
          </button>
        )}
        {activeSubTab === 'bills' && canEditContacts && (
          <button
            type="button"
            onClick={() => setOpeningOpen(true)}
            title={purchasesText('title.openBills', 'The bills still unpaid when you started: paste them from a spreadsheet')}
            className="px-3 py-2 text-[var(--muted)] text-sm font-semibold hover:underline"
          >
            {purchasesText('action.openingBills', 'Opening bills')}
          </button>
        )}
        {canEditContacts && <button
          type="button"
          onClick={() => {
            if (activeSubTab === 'bills') {
              setEditingBill(undefined);
              setIsBillModalOpen(true);
            } else {
              setIsVendorModalOpen(true);
            }
          }}
          className="px-4 py-2 bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] font-semibold rounded-lg flex items-center gap-2 text-sm shadow-sm transition-colors"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          {activeSubTab === 'bills' ? purchasesText('action.recordBill', 'Record Bill') : purchasesText('action.addVendor', 'Add Vendor')}
        </button>}
      </PageHeader>

      <div className="border-b border-[var(--line)] flex items-center gap-6">
        <button
          type="button"
          onClick={() => { setActiveSubTab('bills'); setSearchTerm(''); }}
          className={`pb-3 text-sm font-bold border-b-2 transition-all ${
            activeSubTab === 'bills'
              ? 'border-[var(--pos)]/30 text-[var(--pos)] dark:text-[var(--pos)]'
              : 'border-transparent text-[var(--muted)] dark:text-[var(--faint)] hover:text-[var(--text)]'
          }`}
        >
          {purchasesText('tab.bills', 'Bills')} ({bills.length})
        </button>
        <button
          type="button"
          onClick={() => { setActiveSubTab('vendors'); setSearchTerm(''); }}
          className={`pb-3 text-sm font-bold border-b-2 transition-all ${
            activeSubTab === 'vendors'
              ? 'border-[var(--pos)]/30 text-[var(--pos)] dark:text-[var(--pos)]'
              : 'border-transparent text-[var(--muted)] dark:text-[var(--faint)] hover:text-[var(--text)]'
          }`}
        >
          {purchasesText('tab.vendors', 'Vendors')} ({vendors.length})
        </button>
      </div>

      {activeSubTab === 'bills' && (
        <>
          {showInbox && <BillApprovalsInbox rows={inboxRows} purchasesText={purchasesText}
            actorUid={inboxActor?.uid || ''} actorEmail={inboxActor?.email || ''}
            onOpen={id => openRecord({ type: 'bill', id })} />}
          {showVendorUploads && pdfWorkspaceId && <VendorUploadsInbox key={pdfWorkspaceId} workspaceId={pdfWorkspaceId} vendors={vendors} purchasesText={purchasesText}
            onOpenBill={id => openRecord({ type: 'bill', id })} />}
          <ExpectedBills bills={bills} vendors={vendors} schedules={schedules} canEdit={canEditContacts} onRecord={recordExpected} onDismiss={stopExpecting} />
          <ExpenseClaims bills={bills} vendors={vendors} accounts={accounts} userRole={currentRole} uid={currentUser?.uid || ''} currency={homeCurrency}
            onSubmit={submitClaim} onDecide={decideClaim} />
        </>
      )}

      <div className="bg-[var(--panel)] rounded-xl border border-[var(--line)] p-3 sm:p-4 overflow-hidden">
        {activeSubTab === 'bills' ? (
          <TanStackDataGrid
            caption={purchasesText('tab.bills', 'Bills')}
            data={visibleBills}
            columns={billList.columns} columnNames={billList.columnNames} exportConfig={billList.exportConfig}
            totalCount={bills.length}
            matchingCount={filteredBills.length}
            loading={loading}
            loadingWhat={t('purchases.bills')}
            loadingState={<LoadingState what={purchasesText('what.bills', 'bills')} />}
            searchValue={searchTerm}
            onSearchChange={setSearchTerm}
            manualFilter
            searchPlaceholder={t('purchases.searchBills')}
            pageSize={billLimit}
            hidePaginationOnSinglePage
            columnScope="purchase-bills"
            columnLabel={t('purchases.bills2')}
            selectable
            selectedIds={pickedBills}
            onSelectionChange={setPickedBills}
            selectAllLabel={purchasesText('aria.selectAll', 'Select all bills shown')}
            selectRowLabel={b => purchasesText('aria.selectBill', 'Select bill {n}').replace('{n}', b.number || '').trim()}
            bulkActions={pdfWorkspaceId ? (
              <DocumentBulkBar
                type="bill"
                noun="bill"
                ids={[...pickedBills].filter(id => filteredBills.some(b => b.id === id))}
                documents={filteredBills.filter(b => pickedBills.has(b.id))}
                workspaceId={pdfWorkspaceId}
                onClear={() => setPickedBills(new Set())}
              />
            ) : undefined}
            toolbarExtra={
              <>
                {heldCount > 0 || heldOnly ? (
                  <button type="button" aria-pressed={heldOnly} onClick={() => setHeldOnly(on => !on)}
                    className={`option-state min-h-11 px-3 py-2 rounded-xl border text-xs font-semibold ${heldOnly
                      ? ''
                      : 'border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]'}`}>
                    {purchasesText('filter.waitingApproval', 'Waiting for approval only')} ({heldCount})
                  </button>
                ) : null}
                <ListSavedFiltersMenu
                  listId="bills"
                  current={{ search: searchTerm, ...(heldOnly ? { heldOnly: 'true' } : {}) }}
                  onApply={payload => {
                    setSearchTerm(payload.search || '');
                    setHeldOnly(payload.heldOnly === 'true');
                  }}
                />
              </>
            }
            mobileLayout="table"
            getRowProps={b => ({
              id: recordElementId('bill', b.id),
              'aria-current': focusedBillId === b.id ? 'true' : undefined,
              className: focusedBillId === b.id ? 'ring-2 ring-inset ring-[var(--focus)]' : undefined,
            })}
            footerContent={<DocumentTotalsFoot docs={filteredBills} homeCurrency={homeCurrency} colSpan={8 + billList.ownCount} noun="bill" />}
            afterTable={filteredBills.length > visibleBills.length ? (
              <div className="p-4 text-center">
                <button
                  type="button"
                  onClick={() => setBillLimit(n => n + 200)}
                  className="min-h-11 px-4 py-2 text-xs font-bold text-[var(--text)] bg-[var(--surface)] border border-[var(--line)] rounded-xl hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)] transition-all"
                >
                  {purchasesText('list.showMore', 'Show more bills')} ({visibleBills.length} {purchasesText('list.of', 'of')} {filteredBills.length})
                </button>
              </div>
            ) : undefined}
            emptyState={(
              <EmptyState
                title={purchasesText('empty.noBills', 'No bills yet')}
                description={purchasesText('empty.noBillsHint', 'Record your first bill to track what the business owes.')}
                actionLabel={canEditContacts ? purchasesText('action.recordFirstBill', 'Record first bill') : undefined}
                onAction={canEditContacts ? () => setIsBillModalOpen(true) : undefined}
              />
            )}
            filteredEmptyState={(
              <EmptyState
                title={purchasesText('empty.noBillMatch', 'No bills match your search')}
                description={purchasesText('empty.noBillMatchHint', 'Try another vendor, number, or clear the search.')}
                actionLabel={purchasesText('action.clearSearch', 'Clear search')}
                onAction={() => { setSearchTerm(''); setHeldOnly(false); }}
              />
            )}
          />
        ) : (
          <div className="space-y-3">
            {vendors.length > 0 && (
              <div className="space-y-2">
                <TagFilter tags={vendorTags} value={vendorTag} onChange={setVendorTag} label={purchasesText('label.vendorTag', 'Show vendors with the tag')} />
                <ShowArchivedToggle count={archivedVendors} on={showArchivedVendors} onChange={setShowArchivedVendors} noun="vendor" />
              </div>
            )}
            {canEditContacts && (
              <InlineAdd
                label={purchasesText('label.newVendor', 'New vendor name')}
                placeholder={purchasesText('placeholder.newVendor', 'Add a vendor: type a name and press Enter')}
                existing={vendors.map(v => v.name)}
                onAdd={name => addEntity('vendors', { name }, t('purchases.vendorAdded', { name }))}
              />
            )}
            <TanStackDataGrid
              caption={purchasesText('tab.vendors', 'Vendors')}
              data={filteredVendors}
              columns={vendorList.columns} columnNames={vendorList.columnNames} exportConfig={vendorList.exportConfig}
              totalCount={vendors.length}
              loading={loading}
              loadingWhat={t('purchases.vendors')}
              loadingState={<LoadingState what={purchasesText('what.vendors', 'vendors')} />}
              searchValue={searchTerm}
              onSearchChange={setSearchTerm}
              manualFilter
              searchPlaceholder={t('purchases.searchVendors')}
              pageSize={50}
              hidePaginationOnSinglePage
              columnScope="purchase-vendors"
              columnLabel={t('purchases.vendors2')}
              mobileLayout="cards"
              renderCard={v => (
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <InlineEdit
                        value={v.name}
                        label={`${purchasesText('label.nameOf', 'Name of')} ${v.name}`}
                        canEdit={canEditContacts}
                        validate={x => (String(x) ? null : t('purchases.vendorNeedsName'))}
                        onSave={x => updateEntity('vendors', v.id, { name: x }, t('purchases.nameSaved'))}
                        className="font-semibold text-[var(--text)]"
                      />
                      <ArchivedBadge party={v} />
                      <p className="text-xs text-[var(--muted)] truncate">{v.email || v.phone || v.category || purchasesText('fallback.standard', 'Standard')}</p>
                    </div>
                    <span className="font-mono font-bold text-sm tabular-nums text-[var(--text)] shrink-0">
                      {formatCurrency(vendorBalances[v.id] ?? 0, homeCurrency)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]">
                    <PartyDetailButton id={detailOpenerId(v.id)} side="vendor" name={v.name} onOpen={() => setSelectedVendorId(v.id)} />
                    {canEditContacts && <PartyRowActions side="vendor" party={v} />}
                  </div>
                </div>
              )}
              emptyState={(
                <EmptyState
                  title={purchasesText('empty.noVendors', 'No vendors yet')}
                  description={purchasesText('empty.noVendorsHint', 'Add a vendor before recording their first bill.')}
                  actionLabel={canEditContacts ? purchasesText('action.addFirstVendor', 'Add first vendor') : undefined}
                  onAction={canEditContacts ? () => setIsVendorModalOpen(true) : undefined}
                />
              )}
              filteredEmptyState={(
                <EmptyState
                  title={purchasesText('empty.noVendorMatch', 'No vendors match your search')}
                  description={purchasesText('empty.noVendorMatchHint', 'Try another name or clear the search.')}
                  actionLabel={purchasesText('action.clearSearch', 'Clear search')}
                  onAction={() => setSearchTerm('')}
                />
              )}
            />
          </div>
        )}
      </div>

      {modals}
    </div>
  );
}
