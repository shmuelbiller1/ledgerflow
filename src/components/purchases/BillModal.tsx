import { useDocumentDefaults } from '../../hooks/useDocumentDefaults';
import { useStartingCurrency } from '../../hooks/useStartingCurrency';
import CurrencyDefaultNote from '../common/CurrencyDefaultNote';
import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import { addCalendarDays, documentDefaultsOf, usualDueDaysForVendor, vendorHistoryDefaults } from '../../lib/documentDefaults';
import { ReceiptEmailInboxLauncher } from './ReceiptEmailInboxLauncher';
import AddPartyInline from '../common/AddPartyInline';
import DocumentMoreOptions from '../common/DocumentMoreOptions';
import { hasBillOptions } from '../../lib/documentOptions';
import { useDialog } from '../../hooks/useDialog';
import { useSuggestedRate } from '../../hooks/useSuggestedRate';
import { documentCurrencies } from '../../lib/exchangeRates';
import { documentInCurrency, linesInCurrency, mustAskForRate, NO_CURRENCY, rateMissing, rateWasTyped, takenAway } from '../../lib/documentCurrencyChange';
import { latestDocumentFor } from '../../lib/repeatDocument';
import { isArchivedParty } from '../../lib/contacts';
import { SaveRetryBanner } from '../ui/SaveRetryBanner';
import type { SaveFailure } from '../../lib/saveRetry';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useFormDraft } from '../../hooks/useFormDraft';
import { X, Save, CreditCard } from 'lucide-react';
import { motion } from 'motion/react';
import { Bill, Vendor, ChartAccount } from '../../types';
import { format } from 'date-fns/format';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { applyRule, suggestRule } from '../../lib/allocationRules';
import { billItemProblem } from '../../lib/billStock';
import { useAuthStore } from '../../stores/useAuthStore';
import { nextDocumentNumber } from '../../services/documentNumbers';
import AsyncButton from '../ui/AsyncButton';
import ExchangeRateInput from '../common/ExchangeRateInput';
import { evaluateApprovalRequirement } from '../../lib/approvalWorkflow';
import { billBookCents, billLimitCents, mayDecideHeldBills } from '../../lib/billApproval';
import { TaxCodeSuggestionPanel } from '../transactions/TaxCodeSuggestionPanel';
import { addComment } from '../../lib/commentService';
import { documentTotals, taxCodeFromRate, TAX_TREATMENTS } from '../../lib/taxCodes';
import { formatCurrency, getLocalDateISO, safeConfirm } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { usePartyRanking } from '../../hooks/useBestFirst';
import AttachmentsPanel from '../common/AttachmentsPanel';
import CustomFieldInputs from '../ui/CustomFieldInputs';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../lib/customFields';
import StagedAttachmentsField from '../common/StagedAttachmentsField';
import DocumentLineEditor, { type BillEditorLine } from '../common/DocumentLineEditor';
import { normalizeDimensionsMap } from '../../lib/dimensionNodeActions';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { purchases } from '../../locales/areas/purchases';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** What the dialog saves: the bill, and for a new one whether it repeats (BE-08; never stored on the bill). */
export type BillDraft = Partial<Bill> & { recurringInterval?: 'weekly' | 'monthly' | 'quarterly' | 'yearly'; attachmentFiles?: File[] };

interface BillModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (bill: BillDraft) => void;
  vendors: Vendor[];
  accounts: ChartAccount[];
  /** Pre-filled bill, e.g. from a purchase order (BE-11). */
  initialBill?: Partial<Bill>;
  /** F-8: the last save that failed on the way out, offered again from this form. */
  saveFailure?: SaveFailure | null;
  onRetrySave?: () => void | Promise<unknown>;
  onDismissSaveFailure?: () => void;
}

/** A bill line as the dialog edits it: everything it carries (labels, J-08 stock item and units, BA-03 landed cost). */
const copyLine = (s: NonNullable<Bill['splits']>[number], keepOrder = true) => ({
  id: crypto.randomUUID(), amountCents: s.amountCents, accountId: s.accountId || '', description: s.description || '',
  ...(s.dimensions ? { dimensions: { ...s.dimensions } } : {}),
  ...(s.itemId ? { itemId: s.itemId, ...(s.quantity !== undefined ? { quantity: s.quantity } : {}) } : {}),
  ...(s.landedCost ? { landedCost: true } : {}),
  // CB-17: the order line it bills stays with the bill (not with a copy for a new bill)
  ...(keepOrder && s.orderLine !== undefined ? { orderLine: s.orderLine, ...(s.orderQuantity !== undefined ? { orderQuantity: s.orderQuantity } : {}) } : {}),
});

/** Modal form for creating or editing a vendor bill and its line-level accounts, stock items, and dimension labels. */
export default function BillModal({ isOpen, onClose, onSave, vendors = [], accounts = [], initialBill, saveFailure, onRetrySave, onDismissSaveFailure }: BillModalProps) {
  const t = useArea(purchases);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  // Payables parity with invoices (BE-04/A8-034): only an owner or an accountant signs a bill off, plus
  // whoever an approver named to act in their place until a date (BG-07). The server does not enforce this
  // for bills yet (A8-029), so the dialog must not offer the decision to a role that may not make it.
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  // Nobody signed in (demo, guest, fixture) has no role to judge: keep the button as it was and let the
  // server decide. A signed-in member is held to the approver roles, or a delegation made to them that is
  // still running on the workspace's own day (its time zone, as the server checks it — not the browser's).
  const mayApproveBill = mayDecideHeldBills(workspace, uid, new Date().toISOString(), isGuest);
  // a non-approver may open a held bill (to look at it or to fix its details) but must not be able to
  // move it out of review by picking another status and saving
  const statusLockedToPending = initialBill?.status === 'pending' && !mayApproveBill;
  // Ensure we have arrays even if props were passed as null
  // archived contacts aren't offered for new documents; one already on this document stays (I-22)
  const safeVendors = (Array.isArray(vendors) ? vendors : []).filter(c => !isArchivedParty(c) || c.id === initialBill?.vendorId);
  const safeAccounts = Array.isArray(accounts) ? accounts.filter(a => a?.type === 'expense' || a?.type === 'cost_of_goods' || a?.type === 'asset') : [];

  const defaults = useDocumentDefaults(initialBill?.id, isOpen, safeAccounts);
  const storeBills = useLedgerStore(s => s.bills) || [];
  useLedgerCollections('bills');
  const rankedVendors = usePartyRanking(safeVendors, storeBills, b => b.vendorId); // KBD-2: billed most (and most recently) first

  const [bill, setBill] = useState<Partial<Bill>>(() => ({
    number: `BILL-${Date.now().toString().slice(-6)}`,
    date: format(new Date(), 'yyyy-MM-dd'),
    dueDate: format(new Date(), 'yyyy-MM-dd'),
    status: 'pending',
    amountCents: 0
  }));

  const editingExisting = Boolean(initialBill?.id);
  // I-23: true once a due date was chosen on purpose (typed, given by the caller, or restored from a draft)
  const [dueTyped, setDueTyped] = useState(false);
  // the rate fills itself in for another currency until the person types one (BA-06, I-23)
  const [rateTyped, setRateTyped] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [repeat, setRepeat] = useState<'' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'>('');
  useEffect(() => {
    // an existing bill keeps its number; only a new one gets the next number in the series
    if (isOpen && !editingExisting) {
      const fetchNextNumber = async () => {
        try {
          const wsId = useAuthStore.getState().currentWorkspaceId;
          if (!wsId) return;
          const number = await nextDocumentNumber(wsId, 'bill');
          setBill(prev => ({ ...prev, number }));
          setFieldErrors(({ 'bill-number': _stale, ...rest }) => rest);
        } catch (e) {
          console.error('Failed to fetch next bill number', e);
          // OPEN-188: say so under the number instead of keeping a made-up one silently
          setFieldErrors(prev => ({ ...prev, 'bill-number': purchases.t('billModal.nextNumberYourSeriesCould') }));
        }
      };
      void fetchNextNumber();
    }
  }, [isOpen, editingExisting]);

  const [splits, setSplits] = useState<BillEditorLine[]>([
    { id: crypto.randomUUID(), amountCents: 0, accountId: '', description: '' }
  ]);

  const [memo, setMemo] = useState('');
  const [attachments, setAttachments] = useState<File[]>([]);
  // labels stay above their field and a refusal shows under the field that caused it (D-87, as D-86)
  const formRef = useRef<HTMLFormElement>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fieldError = (id: string) => fieldErrors[id]
    ? <p id={`${id}-error`} role="alert" className="text-xs text-[var(--neg)] mt-1">{fieldErrors[id]}</p>
    : null;
  const showFieldError = (id: string, message: string) => {
    setFieldErrors(prev => ({ ...prev, [id]: message }));
    const field = document.getElementById(id);
    const options = field?.closest('details');
    if (options) options.open = true;
    field?.focus();
  };

  const taxRates = useLedgerStore(s => s.taxRates || []);
  const purchaseCodes = useMemo(() => taxRates.filter(r => r.type === 'Sales' && r.appliesTo !== 'sales').map(taxCodeFromRate), [taxRates]);

  const [filledFrom, setFilledFrom] = useState<Partial<Bill> | undefined>(undefined);
  if (isOpen && initialBill && initialBill !== filledFrom) {
    // copy the pre-filled bill into the form once per opening (adjusting state during render)
    setFilledFrom(initialBill);
    const { splits: initialSplits, ...fields } = initialBill;
    const hints = !initialBill.id ? documentDefaultsOf(safeVendors.find(v => v.id === initialBill.vendorId)) : {};
    const taxGiven = Object.hasOwn(initialBill, 'taxCodeId');
    // a tax choice the caller made (including "no tax") is kept when the vendor is picked again
    if (taxGiven && !initialBill.id) defaults.markTax();
    const defaultTax = !taxGiven && purchaseCodes.some(c => c.id === hints.taxCodeId) ? { taxCodeId: hints.taxCodeId } : {};
    // a new bill for a known vendor opens already due like their latest bill (Codex on #1165); a due date the
    // caller gave counts as chosen, so a date change does not move it. Set on every opening: the purchase-order
    // screen keeps this dialog mounted, and a due date typed on the last bill is not a choice for this one.
    const givenDue = typeof initialBill.dueDate === 'string' && initialBill.dueDate !== '';
    setDueTyped(givenDue);
    // nor are the last bill's currency and rate this one's
    setRateTyped(false);
    const openingDays = !initialBill.id && !givenDue && initialBill.vendorId ? usualDueDaysForVendor(storeBills, initialBill.vendorId) : null;
    setBill(prev => {
      const next = { ...prev, ...NO_CURRENCY, ...defaultTax, ...fields };
      return openingDays === null || !/^\d{4}-\d{2}-\d{2}$/.test(next.date || '') ? next : { ...next, dueDate: addCalendarDays(next.date!, openingDays) };
    });
    const savedMemo = initialBill.metadata?.memo;
    setMemo(typeof savedMemo === 'string' ? savedMemo : '');
    if (initialSplits?.length) setSplits(initialSplits.map(s => defaults.fill(copyLine(s), hints)));
    else if (!initialBill.id) setSplits(prev => prev.map(line => defaults.fill(line, hints)));
  }

  const total = splits.reduce((sum, split) => sum + split.amountCents, 0);

  // Tax: a purchase tax code (Settings → Tax); reverse charge means the vendor charges none
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceCurrency = currentWorkspace?.currency || openBooksCurrency();
  const billCustomFields = (currentWorkspace?.customFields || []) as CustomFieldDef[];
  const billCustomValues = ((bill.metadata as Record<string, unknown> | undefined)?.customFields || {}) as Record<string, unknown>;
  // Q-05: a saved split rule whose text the vendor or a line contains is suggested, with why; applying it
  // only changes the lines here (each line split by the rule's shares, in whole cents)
  const allocationRules = useAuthStore(s => s.getCurrentWorkspace()?.allocationRules);
  useLedgerCollections('inventory');
  // BF-01: services are not bought into stock
  const stockItems = (useLedgerStore(s => s.inventory) || []).filter(i => i.itemType !== 'service');
  const [ruleApplied, setRuleApplied] = useState('');
  const suggested = suggestRule(allocationRules, { vendorName: bill.vendorName, description: splits.map(sp => sp.description).join(' ') });
  const canSplit = Boolean(suggested && suggested.rule.id !== ruleApplied && splits.some(sp => sp.amountCents));
  const taxCode = purchaseCodes.find(c => c.id === bill.taxCodeId) || null;
  const pricesIncludeTax = bill.pricesIncludeTax ?? true;
  const taxRounding = useAuthStore(s => s.getCurrentWorkspace()?.taxRounding) || 'half_up';
  const totals = documentTotals(total, 0, taxCode, pricesIncludeTax, taxRounding);
  const billCurrency = bill.currency || workspaceCurrency;
  const currencyText = useArea(currencyDefaultText);
  const currencyParty = safeVendors.find(v => v.id === bill.vendorId);
  const savedCurrency = initialBill?.currency || workspaceCurrency;
  const starting = useStartingCurrency({
    isOpen, isNew: !editingExisting && !initialBill?.currency, party: currencyParty, lines: splits, home: workspaceCurrency, current: billCurrency,
    untouched: [...splits, ...(initialBill?.splits || [])].every(sp => !sp.amountCents),
    saved: editingExisting ? { currency: savedCurrency, rate: initialBill?.exchangeRate ?? 1, used: initialBill?.metadata?.rateUsed as Record<string, unknown> | undefined } : undefined,
    onChange: (code, known, kept) => {
      const change = { from: billCurrency, to: code, kept }, keep = {};
      setBill(prev => documentInCurrency(prev, change, known));
      setSplits(prev => linesInCurrency(prev, change));
      setRateTyped(Boolean(known));
      documentInCurrency(bill, { ...change, keep }); linesInCurrency(splits, { ...change, keep });
      return keep;
    },
  });
  // I-23: a new bill for a vendor can copy the lines of their latest bill (amounts included)
  const lastForVendor = !editingExisting && bill.vendorId
    ? latestDocumentFor(storeBills, b => b.vendorId === bill.vendorId, b => b.splits) : null;
  // (picking the vendor may already fill the first line's account and description, not its amount)
  const historyHints = !editingExisting && bill.vendorId ? vendorHistoryDefaults(storeBills, bill.vendorId) : null;
  const splitsEmpty = splits.every(sp => !sp.amountCents);
  const repeatLast = () => {
    if (!lastForVendor?.splits) return;
    // the copied amounts are in that bill's currency
    starting.follow(lastForVendor.currency || workspaceCurrency);
    setSplits(lastForVendor.splits.map(s => copyLine(s, false)));
    setBill(prev => ({
      ...prev,
      ...(lastForVendor.taxCodeId ? { taxCodeId: lastForVendor.taxCodeId } : {}),
      ...(lastForVendor.pricesIncludeTax !== undefined ? { pricesIncludeTax: lastForVendor.pricesIncludeTax } : {}),
    }));
  };
  const rateNote = useSuggestedRate({
    currency: billCurrency, homeCurrency: workspaceCurrency, enabled: (!editingExisting || billCurrency !== savedCurrency) && !rateTyped, docs: storeBills, date: bill.date,
    // BM-06: where the rate came from, kept with the bill
    onRate: (rate, from) => setBill(prev => ({ ...prev, exchangeRate: rate, metadata: { ...prev.metadata, rateUsed: { rate, ...from } } })),
  });
  const money = (cents: number) => formatCurrency(cents, billCurrency);

  // I-23: a new bill falls due as many days after its date as this vendor's latest bill did, until the
  // person types a due date themselves; changing the bill date then moves the due date with it
  const usualDueDays = !editingExisting && bill.vendorId ? usualDueDaysForVendor(storeBills, bill.vendorId) : null;
  const followedDue = (date: string, days: number | null) => (days === null || dueTyped || editingExisting || !/^\d{4}-\d{2}-\d{2}$/.test(date) ? {} : { dueDate: addCalendarDays(date, days) });

  const handleVendorSelect = (vendorId: string) => {
    const vend = safeVendors.find(v => v.id === vendorId);
    setBill(prev => ({ ...prev, vendorId, vendorName: vend?.name, ...followedDue(prev.date || '', vend ? usualDueDaysForVendor(storeBills, vend.id) : null) }));
    // a new bill starts in the vendor's currency (Y-22); an existing one keeps its own
    starting.partyChanged(vend);

    if (!vend || editingExisting) return;
    const hints = documentDefaultsOf(vend);
    setSplits(prev => prev.map(line => defaults.fill(line, hints)));
    if (defaults.taxAvailable() && purchaseCodes.some(c => c.id === hints.taxCodeId)) setBill(prev => prev.taxCodeId ? prev : { ...prev, taxCodeId: hints.taxCodeId });

  };

  /** Validates bill fields, stock quantities, and approval thresholds, normalizes line labels, and submits to `onSave`. */
  const handleAction = async (e: React.FormEvent, actionStatus: Bill['status']) => {
    e.preventDefault();
    if (isSubmitting) return;
    // the browser's own required-field messages show under the field that caused them
    if (!formRef.current?.reportValidity()) return;
    const customProblem = customFieldRequiredProblem(billCustomFields, 'bill', billCustomValues);
    if (customProblem) { toast.error(customProblem); return; }
    if (!bill.vendorId) {
      showFieldError('bill-vendor', t('billModal.pleaseSelectVendor'));
      return;
    }
    if (mustAskForRate({ document: bill, currency: billCurrency, home: workspaceCurrency, savingAs: actionStatus || 'pending', saved: initialBill })) {
      showFieldError('bill-exchange-rate', currencyText('rateNeeded', { currency: billCurrency, home: workspaceCurrency }));
      return;
    }
    // a stock line needs its units and what they cost before it can post (J-08); the refusal
    // appears under the field it is about (the units, or the line's amount)
    const stockProblemLine = splits.findIndex(sp => billItemProblem(sp));
    if (stockProblemLine >= 0) {
      const problem = String(billItemProblem(splits[stockProblemLine]));
      showFieldError(/cost/i.test(problem) ? `bill-split-amount-${stockProblemLine}` : `bill-split-units-${stockProblemLine}`, problem);
      return;
    }

    const wsId = useAuthStore.getState().currentWorkspaceId || 'default';
    const billLimit = billLimitCents(workspace?.invoiceApproval);
    const userEmail = useAuthStore.getState().user?.email || 'user';
    // G-19: a bill already held for approval (status 'pending') is being *decided* by the reviewer,
    // not submitted again — re-applying the submission threshold there loops the decision back to
    // 'pending' forever, so the reviewer can never finish. But 'pending' is also how an ordinary new
    // bill is first saved (Save & Close), so status alone does not prove a hold: only a bill whose
    // amount has not grown since it was saved is being decided. Raising the amount re-applies the
    // threshold (Gitar review on #911), so a bill cannot be pushed over the limit and approved in one go.
    const savedTotalCents = initialBill
      ? Number(initialBill.amountCents ?? (initialBill.splits || []).reduce((sum, line) => sum + (Number(line.amountCents) || 0), 0))
      : 0;
    const isReviewingPending = initialBill?.status === 'pending' && total > 0 && total <= savedTotalCents;
    const approval = evaluateApprovalRequirement(
      { ...bill, amountCents: billBookCents({ ...bill, amountCents: total }, workspace?.currency || openBooksCurrency()) } as Bill,
      'bill',
      { id: 'rule_1', workspaceId: wsId, entityType: 'bill', thresholdCents: billLimit, approverRoles: ['owner', 'accountant'], autoApproveBelowThreshold: true }
    );

    let finalStatus = actionStatus;
    if (statusLockedToPending && !['pending', 'draft', 'void', 'rejected', 'cancelled'].includes(actionStatus)) {
      finalStatus = 'pending';
      toast.info(t('billModal.billHeldApprovalOwnerAccountant'));
    }
    const heldForApproval = !isReviewingPending && approval.requiresApproval && actionStatus === 'approved';
    if (heldForApproval) {
      finalStatus = 'pending';
      toast.info(t('billModal.billAmountExceedsApprovalLimit', { amount: formatCurrency(billLimit, workspace?.currency || openBooksCurrency()) }));
      addComment({
        workspaceId: wsId,
        entityType: 'bill',
        entityId: bill.number || 'bill_new',
        authorEmail: userEmail,
        comment: 'Bill held for dual approval threshold.'
      });
    }

    setIsSubmitting(true);
    try {
      await onSave({
        ...bill,
        ...(repeat ? { recurringInterval: repeat } : {}),
        currency: billCurrency,
        exchangeRate: billCurrency === workspaceCurrency ? 1 : (bill.exchangeRate || 1),
        status: finalStatus,
        // the total owed (tax included) and the tax, explicitly (taxCodes.ts)
        amountCents: totals.amountCents,
        lineSumCents: totals.subtotalCents,
        taxAmountCents: totals.taxCents,
        taxInclusive: true,
        taxVersion: 2,
        pricesIncludeTax,
        taxCodeId: taxCode?.id,
        taxTreatment: taxCode?.treatment,
        taxBreakdown: totals.components,
        selfAssessedTaxCents: totals.selfAssessedCents || undefined,
        splits: splits.map(split => {
          const normalized = normalizeDimensionsMap(split.dimensions, useLedgerStore.getState().dimensionNodes || []);
          return normalized !== split.dimensions ? { ...split, dimensions: normalized } : split;
        }),
        metadata: {
          ...(bill.metadata || {}),
          ...takenAway({ rateUsed: initialBill?.metadata?.rateUsed }, { rateUsed: bill.metadata?.rateUsed }),
          customFields: billCustomValues,
          memo,
          // keep the hold with the bill so a reviewer (and the audit trail) can see it was held, and
          // clear it once the decision is taken
          ...(heldForApproval ? { approvalHeld: true } : {}),
          ...(!heldForApproval && isReviewingPending && initialBill?.metadata?.approvalHeld ? { approvalHeld: false } : {}),
        },
        // files picked for a new bill are kept with it once it has an id (Purchases.tsx)
        ...(attachments.length > 0 && !bill.id ? { attachmentFiles: attachments } : {}),
      });
      draft.clear();
      markSaved(); // the bill is saved: nothing unsaved to protect, and no leave-site prompt after
      return true;
    } catch (err) {
      // PREV-5: the save already said why it failed (its own message); the dialog stays open with
      // the draft, and the caller is told it was not saved
      console.warn('Bill not saved:', err);
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => handleAction(e, bill.status || 'pending');

  // I-07: closing with unsaved edits asks first
  const [dirty, setDirty] = useState(false);
  // F-9/P2-63: refresh, back and closing the tab cannot be intercepted by the dialog, so they ask here
  // Gitar #1033: BillModal stays mounted in PurchaseOrdersView while closed (`isOpen={!!billingPO}`),
  // and nothing cleared `dirty` after a save/discard, so the leave-site prompt fired on a page with
  // no unsaved work. Arm it only for an open, edited form.
  useUnsavedChangesGuard(dirty, t('billModal.youHaveUnsavedChangesBill'), isOpen);
  // the flag lives for the form itself: a save or a discard marks it clean, and reopening an edited
  // bill sets it again, so nothing has to reset it here (and a setState-in-effect would be a warning)
  const markSaved = () => setDirty(false);
  // EU-B3: the open form is kept in this browser until it is saved or discarded (files are not kept)
  const draftValue = { bill, splits, memo, repeat, dueTyped, currencyPicked: starting.picked };
  const restoreDraft = (kept: typeof draftValue) => {
    setBill(kept.bill); setSplits(kept.splits); setMemo(kept.memo); setRepeat(kept.repeat || ''); setDirty(true);
    // a draft from before the flag existed: its due date is treated as chosen (Codex on #1165)
    setDueTyped(kept.dueTyped ?? true);
    // the rate typed and the currency chosen before stay the person's own (a draft from before this was kept: chosen)
    const typed = rateWasTyped(kept.bill);
    setRateTyped(typed);
    starting.restored(kept.bill.currency || workspaceCurrency, kept.currencyPicked ?? true,
      typed ? { rate: kept.bill.exchangeRate ?? 1, used: kept.bill.metadata?.rateUsed as Record<string, unknown> } : undefined);
  };
  const draft = useFormDraft({
    form: 'bill', workspaceId: useAuthStore.getState().currentWorkspaceId, documentId: initialBill?.id, open: isOpen, dirty,
    value: draftValue, restore: restoreDraft,
    valid: (v: unknown): v is typeof draftValue => typeof v === 'object' && v !== null && typeof (v as { bill?: unknown }).bill === 'object' && (v as { bill?: unknown }).bill !== null && Array.isArray((v as { splits?: unknown }).splits),
  });
  const requestClose = () => {
    if (!dirty || safeConfirm(t('billModal.discardYourChangesBill'))) { draft.clear(); markSaved(); onClose(); }
  };

  const { dialogProps, titleId } = useDialog(requestClose, isOpen);
  if (!isOpen) return null;

  return (
    <div {...dialogProps} className="fixed inset-0 z-[600] flex items-center justify-center p-2 sm:p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={requestClose}
        className="absolute inset-0 bg-[var(--surface)]/40 backdrop-blur-sm"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        className="relative w-full max-w-4xl bg-[var(--surface)] rounded-2xl sm:rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col max-h-[96dvh] sm:max-h-[90dvh]"
      >
        <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center shadow-xl shadow-zinc-900/20">
              <CreditCard size={24} />
            </div>
            <div>
              <h2 id={titleId} className="text-2xl font-black text-[var(--text)] tracking-tight">{editingExisting ? t('billModal.editBill', { number: bill.number || '' }).trim() : t('billModal.recordNewBill')}</h2>
              <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest">{t('billModal.purchasesPayables')}</p>
            </div>
          </div>
          <button aria-label={t('billModal.close')} title={t('billModal.close')} onClick={requestClose} className="min-h-11 min-w-11 flex items-center justify-center p-2 hover:bg-[var(--elevated)] rounded-full transition-colors text-[var(--muted)]"><X size={24} /></button>
        </div>

        {draft.banner}
        <form ref={formRef} onSubmit={handleSubmit} onInvalid={e => {
          const field = e.target as unknown as HTMLInputElement;
          if (field.id) setFieldErrors(prev => ({ ...prev, [field.id]: field.validationMessage }));
        }} onChange={e => {
          setDirty(true);
          const field = e.target as unknown as HTMLInputElement;
          // typing in a field clears its refusal; a stock line clears with its units or amount
          const keys = field.id ? [field.id, field.id.replace(/^bill-split-(units|amount)-(\d+)$/, 'bill-split-units-$2')] : [];
          setFieldErrors(prev => {
            if (!keys.some(k => prev[k])) return prev;
            const next = { ...prev };
            for (const k of keys) delete next[k];
            return next;
          });
        }} className="flex-1 min-h-0 overflow-y-auto p-4 md:p-8 space-y-8 custom-scrollbar">
          {!bill.id && <div className="flex items-center justify-end"><ReceiptEmailInboxLauncher /></div>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="bill-vendor" className="micro-label">{t('billModal.vendor')}</label>

              </div>
              <select
                id="bill-vendor"
                required
                aria-invalid={Boolean(fieldErrors['bill-vendor'])}
                aria-describedby={fieldErrors['bill-vendor'] ? 'bill-vendor-error' : undefined}
                value={bill.vendorId || ''}
                onChange={(e) => handleVendorSelect(e.target.value)}
                className="input-field w-full min-h-11 px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
              >
                <option value="">{t('billModal.selectVendor')}</option>
                {rankedVendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>{fieldError('bill-vendor')}
              {!editingExisting && <AddPartyInline collection="vendors" label={t('billModal.newVendorName')} placeholder={t('billModal.notListTypeName')}
                added={name => t('purchases.vendorAdded', { name })} several={name => t('billModal.severalVendorsCalled', { name })}
                onPick={party => { setBill(prev => ({ ...prev, vendorId: party.id, vendorName: party.name })); setDirty(true); }} />}
            </div>
            <div className="space-y-2">
              <label htmlFor="bill-date" className="micro-label">{t('billModal.billDate')}</label>
              <input
                id="bill-date"
                type="date"
                required
                aria-invalid={Boolean(fieldErrors['bill-date'])}
                aria-describedby={fieldErrors['bill-date'] ? 'bill-date-error' : undefined}
                value={bill.date}
                onChange={(e) => setBill({ ...bill, date: e.target.value, ...followedDue(e.target.value, usualDueDays) })}
                className="input-field w-full min-h-11 px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
              />{fieldError('bill-date')}
            </div>
            <div className="space-y-2">
              <label htmlFor="bill-due-date" className="micro-label">{t('billModal.dueDate')}</label>
              <input
                id="bill-due-date"
                type="date"
                required
                aria-invalid={Boolean(fieldErrors['bill-due-date'])}
                aria-describedby={fieldErrors['bill-due-date'] ? 'bill-due-date-error' : undefined}
                value={bill.dueDate}
                onChange={(e) => { setDueTyped(true); setBill({ ...bill, dueDate: e.target.value }); }}
                className="input-field w-full min-h-11 px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
              />{fieldError('bill-due-date')}
              {usualDueDays !== null && !dueTyped && bill.dueDate === addCalendarDays(bill.date || '', usualDueDays) && <p className="text-xs text-[var(--muted)]">{usualDueDays === 0 ? t('billModal.dueBillDateLikeVendors') : t('billModal.daysAfterBillDateLike', { usualDueDays })}</p>}
            </div>
          </div>

          <div className="space-y-4">
            {canSplit && suggested && (
              <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] px-3 py-2 text-xs text-[var(--text)]">
                <span>{t('billModal.splitRuleSuggested', { why: suggested.why, shares: suggested.rule.shares.map(sh => `${sh.percent}%`).join(' / ') })}</span>
                <button type="button" onClick={() => { setSplits(applyRule(suggested.rule, splits.filter(sp => sp.amountCents), () => crypto.randomUUID())); setRuleApplied(suggested.rule.id); }}
                  className="rounded-lg border border-[var(--line)] px-2.5 py-1 font-semibold hover:border-[var(--brass-line)]">
                  {t('billModal.apply', { name: suggested.rule.name })}
                </button>
              </div>
            )}
            {historyHints && <div className="rounded-xl border border-[var(--line)] p-3 text-xs space-y-2">
              <p>{historyHints.dimensions ? t('billModal.threeLatestLoadedBillsAgree', { name: safeAccounts.find(a => a.id === historyHints.accountId)?.name || t('billModal.labels'), entries: Object.entries(historyHints.dimensions).map(([key, value]) => `${key}: ${value}`).join(', ') }) : t('billModal.threeLatestLoadedBillsAgree2', { name: safeAccounts.find(a => a.id === historyHints.accountId)?.name || t('billModal.labels') })}</p>
              <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-3 font-semibold" onClick={() => setSplits(prev => prev.map(line => defaults.fill(line, historyHints)))}>{t('billModal.useSuggestedAccountLabels')}</button>
            </div>}
            <DocumentLineEditor
              side="bill"
              lines={splits}
              onChange={setSplits}
              createLine={() => defaults.fill({ id: crypto.randomUUID(), amountCents: 0, accountId: '', description: '' }, !editingExisting ? documentDefaultsOf(safeVendors.find(v => v.id === bill.vendorId)) : {})}
              fillDefaults={defaults.fill}
              onFieldEdit={defaults.mark}
              taxCodeIds={purchaseCodes.map(code => code.id)}
              onTaxCodeFill={taxCodeId => { if (defaults.taxAvailable()) setBill(prev => prev.taxCodeId ? prev : { ...prev, taxCodeId }); }}
              accounts={safeAccounts}
              currency={billCurrency}
              workspaceCurrency={workspaceCurrency}
              exchangeRate={bill.exchangeRate}
              documentId={bill.id}
              date={bill.date || ''}
              inventoryItems={stockItems}
              vendorId={bill.vendorId}
              fieldErrors={fieldErrors}
              repeatAction={lastForVendor && splitsEmpty ? (
                <button type="button" onClick={repeatLast}
                  className="ms-auto me-2 px-3 py-2 rounded-xl text-xs font-semibold uppercase tracking-wider border border-[var(--line)] text-[var(--text)] hover:border-[var(--brass-line)]">
                  {lastForVendor.splits?.length === 1 ? t('billModal.sameAsLastBill1') : t('billModal.sameAsLastBillLines', { count: lastForVendor.splits?.length ?? '' })}
                </button>
              ) : undefined}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-2">
              <label htmlFor="bill-tax-code" className="micro-label">{t('billModal.tax')}</label>
              <select id="bill-tax-code" value={bill.taxCodeId || ''} onChange={(e) => { defaults.markTax(); setBill({ ...bill, taxCodeId: e.target.value || undefined }); }}
                className="input-field w-full px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-bold">
                <option value="">{t('billModal.noTax')}</option>
                {purchaseCodes.map(c => <option key={c.id} value={c.id}>{c.name}{c.treatment !== 'standard' ? ` (${TAX_TREATMENTS[c.treatment]})` : ''}</option>)}
              </select>
              {purchaseCodes.length === 0 && <p className="text-xs text-[var(--muted)]">{t('billModal.addTaxCodesTaxes')}</p>}
              {/* C-46: what the saved bills suggest for this vendor and item — the person accepts. */}
              <TaxCodeSuggestionPanel contactId={bill.vendorId} itemId={splits[0]?.itemId} currentTaxCodeId={bill.taxCodeId} codes={purchaseCodes}
                onAccept={id => { defaults.markTax(); setBill({ ...bill, taxCodeId: id }); }} />
            </div>
            <div className="space-y-2 flex flex-col justify-end pb-3">
              <label htmlFor="bill-prices-include-tax" className="flex items-center gap-2 cursor-pointer">
                <input id="bill-prices-include-tax" type="checkbox" checked={pricesIncludeTax} onChange={e => setBill({ ...bill, pricesIncludeTax: e.target.checked })} className="w-5 h-5 rounded" />
                <span className="text-sm font-bold text-[var(--text)]">{t('billModal.amountsIncludeTaxAsVendors')}</span>
              </label>
            </div>
          </div>

          <CustomFieldInputs definitions={billCustomFields} entityType="bill" values={billCustomValues} onChange={values => setBill(prev => ({ ...prev, metadata: { ...prev.metadata, customFields: values } }))} />
          <DocumentMoreOptions kind="bill" documentKey={initialBill?.id || "new"} hasValues={hasBillOptions(bill, workspaceCurrency, { memo, repeat, attachments: attachments.length }) || Boolean(fieldErrors['bill-number'])}>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label htmlFor="bill-number" className="micro-label">{t('billModal.billNumber')}</label>
                <input
                  id="bill-number"
                  type="text"
                  required
                  aria-invalid={Boolean(fieldErrors['bill-number'])}
                  aria-describedby={fieldErrors['bill-number'] ? 'bill-number-error' : undefined}
                  value={bill.number}
                  onChange={(e) => setBill({ ...bill, number: e.target.value })}
                  className="input-field w-full min-h-11 px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono font-bold"
                />{fieldError('bill-number')}
              </div>
              <div className="space-y-2">
                <label htmlFor="bill-status" className="micro-label">{t('billModal.status')}</label>
                <select
                  id="bill-status"
                  aria-invalid={Boolean(fieldErrors['bill-status'])}
                  aria-describedby={fieldErrors['bill-status'] ? 'bill-status-error' : undefined}
                  value={statusLockedToPending ? 'pending' : bill.status}
                  disabled={statusLockedToPending || bill.status === 'paid'}
                  title={statusLockedToPending ? t('billModal.heldApprovalOwnerAccountantDecides') : undefined}
                  onChange={(e) => setBill({ ...bill, status: e.target.value as Bill['status'] })}
                  className="input-field w-full min-h-11 px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
                >
                  <option value="pending">{t('billModal.pending')}</option>
                  <option value="unpaid">{t('billModal.unpaid')}</option>
                  {bill.status === 'paid' && <option value="paid" disabled>{t('billModal.paidRecordedPayment')}</option>}
                  <option value="overdue">{t('billModal.overdue')}</option>
                </select>{fieldError('bill-status')}
                {bill.status !== 'paid' && <p className="text-xs text-[var(--muted)]">{t('billModal.recordPaymentMarkBillPaid')}</p>}
              </div>
            </div>

            {!editingExisting && (
              <div className="space-y-2 max-w-xs">
                <label htmlFor="bill-repeat" className="micro-label">{t('billModal.repeat')}</label>
                {/* BE-08: a draft copy of this bill is made on each date, to check and save */}
                <select id="bill-repeat" value={repeat} onChange={e => setRepeat(e.target.value as typeof repeat)}
                  className="input-field w-full px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold">
                  <option value="">{t('billModal.doesntRepeat')}</option>
                  <option value="weekly">{t('billModal.everyWeek')}</option>
                  <option value="monthly">{t('billModal.everyMonth')}</option>
                  <option value="quarterly">{t('billModal.everyQuarter')}</option>
                  <option value="yearly">{t('billModal.everyYear')}</option>
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-2">
                <label htmlFor="bill-currency" className="micro-label">{t('billModal.currency')}</label>
                <select id="bill-currency" value={billCurrency}
                  onChange={(e) => starting.pick(e.target.value)}
                  className="input-field w-full px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-bold">
                  {documentCurrencies(workspaceCurrency, billCurrency, [...storeBills, ...safeVendors]).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                {!editingExisting && <CurrencyDefaultNote current={billCurrency} home={workspaceCurrency} start={starting.start} labels={starting.labels}
                  party={currencyParty ? { id: currencyParty.id, name: currencyParty.name, collection: 'vendors' } : null} />}
              </div>
              {billCurrency !== workspaceCurrency && (
                <div className="space-y-2">
                  <label htmlFor="bill-exchange-rate" className="micro-label">1 {billCurrency} = ? {workspaceCurrency}</label>
                  <ExchangeRateInput key={billCurrency} id="bill-exchange-rate" rate={rateMissing(bill, billCurrency, workspaceCurrency) ? undefined : bill.exchangeRate ?? 1}
                    onRate={rate => {
                      const used = rate ? { rate, date: bill.date || getLocalDateISO(), source: 'typed' } : undefined;
                      setRateTyped(true); starting.rememberRate(rate ? { rate, used } : undefined);
                      setBill(prev => ({ ...prev, exchangeRate: rate ?? 1, metadata: { ...prev.metadata, rateUsed: used } }));
                    }}
                    errorId={fieldErrors['bill-exchange-rate'] ? 'bill-exchange-rate-error' : undefined}
                    size="px-5 py-3.5 font-bold" />
                  {fieldError('bill-exchange-rate')}
                  <p role="status" className="text-xs text-[var(--muted)] px-2">{rateNote ? `${rateNote}. ` : ''}{currencyText('rateIsEstimate')}</p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 border-t border-[var(--line)] pt-8 mt-8">
              <div className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="bill-memo" className="micro-label">{t('billModal.internalMemo')}</label>
                  <textarea
                    id="bill-memo"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value)}
                    placeholder={t('billModal.notesAboutBill')}
                    className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none resize-none h-24"
                  />
                </div>
              </div>
              <div className="space-y-4">
                {isGuest ? <p className="text-sm text-[var(--muted)]">{t('billModal.filesNotSavedSampleCompany')}</p> : bill.id ? (
                  <AttachmentsPanel target={{ collection: 'bills', id: bill.id, label: `Bill ${bill.number || ''}`.trim() }} />
                ) : (
                  <StagedAttachmentsField
                    inputId="bill-file-upload"
                    label={t('billModal.filesReceipts')}
                    recordNoun={t('billModal.bill')}
                    files={attachments}
                    setFiles={setAttachments}
                  />
                )}
              </div>
            </div>

          </DocumentMoreOptions>
        </form>

        {/* F-8: a save that never reached the server keeps the form and offers Retry */}
        <div className="px-3 md:px-6 pt-2">
          <SaveRetryBanner
            failure={saveFailure}
            busy={isSubmitting}
            onRetry={async () => {
              if (isSubmitting) return;
              setIsSubmitting(true);
              try {
                await onRetrySave?.();
              } finally {
                setIsSubmitting(false);
              }
            }}
            onDismiss={onDismissSaveFailure}
          />
        </div>

        <div id="bill-save-footer" className="shrink-0 p-3 md:p-6 border-t border-[var(--line)] bg-[var(--ink)]/50 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex flex-col w-full sm:w-auto min-w-0">
            <dl className="text-xs text-[var(--muted)] grid grid-cols-[auto_auto] gap-x-4 mb-1 tabular-nums" aria-label={t('billModal.billTotals')}>
              <dt>{t('billModal.lines')}</dt><dd className="text-right font-mono">{money(totals.subtotalCents)}</dd>
              {totals.components.map(c => <React.Fragment key={c.name}><dt>{totals.selfAssessedCents ? t('billModal.reverseChargeYouAccount', { name: c.name, rate: c.rate }) : pricesIncludeTax ? t('billModal.included', { name: c.name, rate: c.rate }) : `${c.name} ${c.rate}%`}</dt><dd className="text-right font-mono">{money(c.taxCents)}</dd></React.Fragment>)}
            </dl>
            <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('billModal.totalBillAmount')}</span>
            <span className="text-2xl sm:text-3xl font-black text-[var(--text)] font-mono tabular-nums">
              {money(totals.amountCents)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={requestClose}
              className="min-h-11 px-4 sm:px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium uppercase tracking-wider text-xs hover:bg-[var(--ink)] transition-all"
             aria-label={t('billApproval.cancel')}>
              {t('billApproval.cancel')}
            </button>
            <AsyncButton
              type="button"
              disabled={isSubmitting}
              onClick={(e) => handleAction(e, 'draft')}
              loadingText={t('billModal.saving')}
              className="min-h-11 px-4 sm:px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium uppercase tracking-wider text-xs hover:bg-[var(--elevated)] transition-all flex items-center justify-center gap-2"
            >
              {t('billModal.saveDraft')}
            </AsyncButton>
            <AsyncButton
              type="submit"
              disabled={isSubmitting}
              onClick={(e) => handleAction(e, 'pending')}
              loadingText={t('billModal.saving')}
              className="min-h-11 px-4 sm:px-6 py-3 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-medium uppercase tracking-wider text-xs hover:brightness-95 transition-all shadow-lg flex items-center justify-center gap-2"
            >
              <Save size={16} />
              {t('billModal.saveClose')}
            </AsyncButton>
            {mayApproveBill ? (
              <AsyncButton
                type="button"
                disabled={isSubmitting}
                onClick={(e) => handleAction(e, 'approved')}
                loadingText={t('billModal.approving')}
                className="min-h-11 px-4 sm:px-6 py-3 bg-transparent border border-[var(--pos)]/30 text-[var(--pos)] dark:text-[var(--pos)] rounded-xl font-medium uppercase tracking-wider text-xs hover:bg-[var(--pos)]/10 transition-all flex items-center justify-center gap-2"
              >
                {t('billModal.approveBill')}
              </AsyncButton>
            ) : (
              <p className="self-center text-xs font-medium text-[var(--muted)]">{t('billModal.ownerAccountantApprovesBill')}</p>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
