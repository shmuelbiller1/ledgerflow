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
import { documentInCurrency, linesInCurrency, mustAskForRate, NO_CURRENCY, rateMissing, rateWasTyped } from '../../lib/documentCurrencyChange';
import { latestDocumentFor } from '../../lib/repeatDocument';
import { isArchivedParty } from '../../lib/contacts';
import { SaveRetryBanner } from '../ui/SaveRetryBanner';
import type { SaveFailure } from '../../lib/saveRetry';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useFormDraft } from '../../hooks/useFormDraft';
import { X, CreditCard } from 'lucide-react';
import { motion } from 'motion/react';
import { Bill, Vendor, ChartAccount } from '../../types';
import { format } from 'date-fns/format';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { applyRule, suggestRule } from '../../lib/allocationRules';
import { billItemProblem } from '../../lib/billStock';
import { useAuthStore } from '../../stores/useAuthStore';
import { nextDocumentNumber } from '../../services/documentNumbers';
import ExchangeRateInput from '../common/ExchangeRateInput';
import { billLimitFor, mayDecideHeldBills } from '../../lib/billApproval';
import { TaxCodeSuggestionPanel } from '../transactions/TaxCodeSuggestionPanel';
import { addComment } from '../../lib/commentService';
import { customRateCode, documentTotals, effectiveRate, taxCodeFromRate, taxPercentShown, taxPercentStored, TAX_TREATMENTS } from '../../areas/tax/domain/taxCodes';
import { billInputTaxProblem, defaultBillTaxAccount } from '../../areas/purchases/domain/billInputTax';
import { purchaseTaxClaimable } from '../../lib/tax/purchaseTax';
import { isPurchaseTaxAccount } from '../../lib/accountUtils';
import { MoneyInput } from '../ui/MoneyInput';
import { formatCurrency, getLocalDateISO, safeConfirm } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { usePartyRanking } from '../../hooks/useBestFirst';
import AttachmentsPanel from '../common/AttachmentsPanel';
import CustomFieldInputs from '../ui/CustomFieldInputs';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../lib/customFields';
import StagedAttachmentsField from '../common/StagedAttachmentsField';
import DocumentLineEditor, { type BillEditorLine } from '../common/DocumentLineEditor';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { billAccounts } from '../../areas/purchases/domain/billAccounts';
import { billDecision, billToSave, copyBillLine } from '../../areas/purchases/domain/billEntry';
import BillFooter from '../../areas/purchases/ui/BillFooter';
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
  /** EASE P-8: a list to type many bills in, instead of this one; offered while nothing is typed here. */
  onSeveral?: () => void;
}

/** Modal form for creating or editing a vendor bill and its line-level accounts, stock items, and dimension labels. */
export default function BillModal({ isOpen, onClose, onSave, vendors = [], accounts = [], initialBill, saveFailure, onRetrySave, onDismissSaveFailure, onSeveral }: BillModalProps) {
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
  const safeAccounts = billAccounts(Array.isArray(accounts) ? accounts : [], initialBill?.splits?.map(split => split.accountId));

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
  // F-11: a typed supplier tax amount overrides the tax code calculation until the code or rate changes.
  const [taxAmountOverride, setTaxAmountOverride] = useState<number | null>(null);
  const [customTax, setCustomTax] = useState(false);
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
    setCustomTax(!initialBill.taxCodeId && Number(initialBill.taxRate) > 0);
    setTaxAmountOverride(initialBill.taxVersion === 2 && Number.isSafeInteger(initialBill.taxAmountCents)
      && (initialBill.taxCodeId || Number(initialBill.taxRate) > 0 || Number(initialBill.taxAmountCents) > 0)
      ? Number(initialBill.taxAmountCents) : null);
    const openingDays = !initialBill.id && !givenDue && initialBill.vendorId ? usualDueDaysForVendor(storeBills, initialBill.vendorId) : null;
    setBill(prev => {
      const next = { ...prev, ...NO_CURRENCY, ...defaultTax, ...fields };
      return openingDays === null || !/^\d{4}-\d{2}-\d{2}$/.test(next.date || '') ? next : { ...next, dueDate: addCalendarDays(next.date!, openingDays) };
    });
    const savedMemo = initialBill.metadata?.memo;
    setMemo(typeof savedMemo === 'string' ? savedMemo : '');
    if (initialSplits?.length) setSplits(initialSplits.map(s => defaults.fill(copyBillLine(s), hints)));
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
  const taxChoice = bill.taxCodeId || (customTax || Number(bill.taxRate) > 0 ? 'custom' : '');
  const taxCode = taxChoice === 'custom' ? customRateCode(Number(bill.taxRate) || 0) : purchaseCodes.find(c => c.id === taxChoice) || null;
  const pricesIncludeTax = bill.pricesIncludeTax ?? true;
  const taxRounding = useAuthStore(s => s.getCurrentWorkspace()?.taxRounding) || 'half_up';
  const computedTotals = documentTotals(total, 0, taxCode, pricesIncludeTax, taxRounding);
  const taxOverride = taxAmountOverride !== null && Number.isFinite(taxAmountOverride) && taxAmountOverride >= 0 ? Math.round(taxAmountOverride) : null;
  const totals = (() => {
    if (taxOverride === null || taxOverride === computedTotals.taxCents) return computedTotals;
    const components = computedTotals.components.length === 1
      ? [{ ...computedTotals.components[0], taxCents: taxOverride }]
      : [{ name: taxCode?.name || 'Tax', rate: taxCode ? Math.round(effectiveRate(taxCode.components) * 100000) / 1000 : Math.round(Number(bill.taxRate) || 0), taxCents: taxOverride }];
    const amountCents = pricesIncludeTax ? computedTotals.amountCents : computedTotals.amountCents - computedTotals.taxCents + taxOverride;
    return { ...computedTotals, taxCents: taxOverride, netCents: Math.max(0, amountCents - taxOverride), amountCents, components };
  })();
  const billCurrency = bill.currency || workspaceCurrency;
  const taxAccountId = bill.taxAccountId ?? defaultBillTaxAccount(safeAccounts, currentWorkspace?.defaultAccountMappings as Record<string, string | undefined> | undefined)?.id ?? '';
  const taxAccount = safeAccounts.find(a => a.id === taxAccountId);
  const computedTaxRate = taxCode ? taxPercentStored(Math.round(effectiveRate(taxCode.components) * 100000) / 1000) : (Number(bill.taxRate) || 0);
  const recoverable = bill.taxRecoverable ?? purchaseTaxClaimable(currentWorkspace, { ...bill, date: bill.date, amountCents: totals.amountCents, taxAmountCents: totals.taxCents, taxRate: computedTaxRate, taxCodeId: taxCode?.id, taxRateName: taxCode?.name });
  const taxActive = totals.taxCents > 0 || Boolean(taxChoice);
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
    setSplits(lastForVendor.splits.map(s => copyBillLine(s, false)));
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
    // F-11: input tax refusals appear under the tax field or the tax account they are about
    const taxProblem = billInputTaxProblem({ taxCents: totals.taxCents, totalCents: totals.amountCents, splits, taxAccountId, accounts: safeAccounts });
    if (taxProblem) {
      const message = taxProblem === 'taxAboveTotal' ? t('billModal.taxAboveBillTotal') : taxProblem === 'taxAccountNotTax' ? t('billModal.taxAccountNotTaxAccount') : t('billModal.taxNeedsExpenseLine');
      showFieldError(taxProblem === 'taxAccountNotTax' ? 'bill-tax-account' : 'bill-tax-amount', message);
      return;
    }

    const decision = billDecision({
      asked: actionStatus, bill: { ...bill, currency: billCurrency, amountCents: totals.amountCents }, saved: initialBill, home: workspaceCurrency,
      invoiceApproval: workspace?.invoiceApproval, lockedToPending: statusLockedToPending,
    });
    if (decision.notTheirs) toast.info(t('billModal.billHeldApprovalOwnerAccountant'));
    if (decision.overLimit) {
      toast.info(t('billModal.billAmountExceedsApprovalLimit', { amount: formatCurrency(billLimitFor(initialBill, workspace?.invoiceApproval), workspaceCurrency) }));
      addComment({
        workspaceId: useAuthStore.getState().currentWorkspaceId || 'default',
        entityType: 'bill',
        entityId: bill.number || 'bill_new',
        authorEmail: useAuthStore.getState().user?.email || 'user',
        comment: 'Bill held for dual approval threshold.'
      });
    }

    setIsSubmitting(true);
    try {
      await onSave({
        ...billToSave({
          bill, saved: initialBill, lines: splits, decision, currency: billCurrency, home: workspaceCurrency, totals, taxCode, pricesIncludeTax,
          taxRecoverable: recoverable, taxAccountId: taxAccountId || undefined, taxRateName: taxCode?.name || undefined, taxRate: computedTaxRate,
          customFields: billCustomValues, memo, labels: useLedgerStore.getState().dimensionNodes || [],
        }),
        ...(repeat ? { recurringInterval: repeat } : {}),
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
    if (isSubmitting) return;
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
          <button aria-label={t('billModal.close')} title={t('billModal.close')} onClick={requestClose} disabled={isSubmitting} aria-busy={isSubmitting} className="min-h-11 min-w-11 flex items-center justify-center p-2 hover:bg-[var(--elevated)] rounded-full transition-colors text-[var(--muted)] disabled:opacity-50"><X size={24} /></button>
        </div>

        {draft.banner}
        <div role="region" aria-labelledby={titleId} tabIndex={0} aria-busy={isSubmitting} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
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
        }} className="p-4 md:p-8 space-y-8">
          {!bill.id && <div className="flex flex-wrap items-center justify-end gap-2">
            {onSeveral && !dirty && !initialBill && <button type="button" onClick={onSeveral} className="btn-quiet">{t('manyBills.title')}</button>}
            <ReceiptEmailInboxLauncher />
          </div>}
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
              <select id="bill-tax-code" aria-invalid={Boolean(fieldErrors['bill-tax-code'])} aria-describedby={fieldErrors['bill-tax-code'] ? 'bill-tax-code-error' : undefined}
                value={taxChoice}
                onChange={(e) => { defaults.markTax(); const value = e.target.value; setCustomTax(value === 'custom'); setTaxAmountOverride(null); setBill({ ...bill, taxCodeId: value === 'custom' || value === '' ? undefined : value, taxRate: value === 'custom' ? (Number(bill.taxRate) || 0) : 0 }); }}
                className="input-field w-full px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-bold">
                <option value="">{t('billModal.noTax')}</option>
                {purchaseCodes.map(c => <option key={c.id} value={c.id}>{c.name}{c.treatment !== 'standard' ? ` (${TAX_TREATMENTS[c.treatment]})` : ''}</option>)}
                <option value="custom">{t('billModal.otherTaxRate')}</option>
              </select>{fieldError('bill-tax-code')}
              {purchaseCodes.length === 0 && <p className="text-xs text-[var(--muted)]">{t('billModal.addTaxCodesTaxes')}</p>}
              {taxChoice === 'custom' && (
                <input id="bill-custom-tax-rate" aria-invalid={Boolean(fieldErrors['bill-custom-tax-rate'])} aria-describedby={fieldErrors['bill-custom-tax-rate'] ? 'bill-custom-tax-rate-error' : undefined}
                  aria-label={t('billModal.taxRate')} type="number" step="0.001" min="0" max="100" value={taxPercentShown(Number(bill.taxRate) || 0)}
                  onChange={(e) => { setTaxAmountOverride(null); setBill({ ...bill, taxRate: taxPercentStored(Number.parseFloat(e.target.value || '0')) }); }}
                  className="input-field w-full min-h-11 px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-mono"
                />
              )}
              {fieldError('bill-custom-tax-rate')}
              {/* C-46: what the saved bills suggest for this vendor and item — the person accepts. */}
              <TaxCodeSuggestionPanel contactId={bill.vendorId} itemId={splits[0]?.itemId} currentTaxCodeId={bill.taxCodeId} codes={purchaseCodes}
                onAccept={id => { defaults.markTax(); setCustomTax(false); setTaxAmountOverride(null); setBill({ ...bill, taxCodeId: id, taxRate: 0 }); }} />
            </div>
            <div className="space-y-2 flex flex-col justify-end pb-3">
              <label htmlFor="bill-prices-include-tax" className="flex items-center gap-2 cursor-pointer">
                <input id="bill-prices-include-tax" type="checkbox" checked={pricesIncludeTax} onChange={e => setBill({ ...bill, pricesIncludeTax: e.target.checked })} className="w-5 h-5 rounded" />
                <span className="text-sm font-bold text-[var(--text)]">{t('billModal.amountsIncludeTaxAsVendors')}</span>
              </label>
              <div className="space-y-1">
                <label htmlFor="bill-tax-amount" className="micro-label">{t('billModal.taxAmount', { currency: billCurrency })}</label>
                <MoneyInput id="bill-tax-amount" ariaLabel={t('billModal.taxAmount', { currency: billCurrency })} currency={billCurrency} min={0}
                  invalid={Boolean(fieldErrors['bill-tax-amount'])} ariaDescribedBy={fieldErrors['bill-tax-amount'] ? 'bill-tax-amount-error' : undefined}
                  value={taxOverride ?? computedTotals.taxCents}
                  onChange={cents => { setTaxAmountOverride(cents); setBill(prev => ({ ...prev, taxRate: prev.taxRate ?? 0 })); }} />
                {fieldError('bill-tax-amount')}
              </div>
            </div>
          </div>

          {taxActive && (
            <div className="space-y-3" data-testid="bill-input-tax-details">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="space-y-2">
                  <label htmlFor="bill-tax-account" className="micro-label">{t('billModal.taxAccount')}</label>
                  <select id="bill-tax-account" aria-invalid={Boolean(fieldErrors['bill-tax-account'])} aria-describedby={fieldErrors['bill-tax-account'] ? 'bill-tax-account-error' : undefined}
                    value={taxAccountId}
                    onChange={e => setBill({ ...bill, taxAccountId: e.target.value || undefined })}
                    className="input-field w-full px-5 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-bold">
                    <option value="">{t('billModal.selectTaxAccount')}</option>
                    {safeAccounts.filter(isPurchaseTaxAccount).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    {taxAccount && !isPurchaseTaxAccount(taxAccount) && <option value={taxAccount.id}>{taxAccount.name}</option>}
                  </select>{fieldError('bill-tax-account')}
                </div>
                <div className="space-y-1">
                  <label htmlFor="bill-tax-recoverable" className="flex items-center gap-2 cursor-pointer">
                    <input id="bill-tax-recoverable" type="checkbox" checked={recoverable} onChange={e => setBill({ ...bill, taxRecoverable: e.target.checked })} className="w-5 h-5 rounded" />
                    <span className="text-sm font-bold text-[var(--text)]">{t('billModal.taxRecoverable')}</span>
                  </label>
                  <p className="text-xs text-[var(--muted)]">{t('billModal.taxRecoverableHint')}</p>
                </div>
              </div>
              {totals.taxCents > 0 && (
                <p role="status" data-testid="bill-tax-preview" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm">
                  {recoverable
                    ? t('billModal.taxPreviewRecoverable', { net: formatCurrency(totals.netCents, billCurrency), tax: formatCurrency(totals.taxCents, billCurrency), account: taxAccount?.name || t('billModal.taxAccount'), total: formatCurrency(totals.amountCents, billCurrency) })
                    : t('billModal.taxPreviewNotRecoverable', { tax: formatCurrency(totals.taxCents, billCurrency), total: formatCurrency(totals.amountCents, billCurrency) })}
                </p>
              )}
            </div>
          )}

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
        </div>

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

        <BillFooter totals={totals} currency={billCurrency} pricesIncludeTax={pricesIncludeTax} mayApprove={mayApproveBill} busy={isSubmitting} onCancel={requestClose} onSave={handleAction} />
      </motion.div>
    </div>
  );
}
