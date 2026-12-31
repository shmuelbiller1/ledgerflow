import { convertMinorUnits, currencyDigits, minorToMajor, minorUnitRate } from '../../lib/currencyMinorUnits';
import { useDialog } from '../../hooks/useDialog';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { operationIdFor } from '../../lib/serverAction';
import React, { useEffect, useRef, useState, useMemo } from 'react';
import { X, DollarSign, Sparkles } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { chosenKind } from '../../areas/accounting/domain/accountKind';
import { isUndepositedFundsAccount } from '../../lib/accountUtils';
import { fitsPaymentAccount, paymentModeAccountId } from '../../lib/accountDefaults';
import { normalizePaymentTypes } from '../../lib/paymentTypes';
import { useAuthStore } from '../../stores/useAuthStore';
import { amountStep, formatCurrency, formatDecimal, getLocalDateISO, formatDate } from '../../lib/utils';
import { keepRate } from '../../lib/rateFormat';
import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import { toast } from 'sonner';
import { calculateAmountDue } from '../../lib/documentMath';
import { possibleDuplicateBillPairs } from '../../areas/purchases/domain/billPayment';
import { describePaymentRefusal } from '../../lib/paymentRefusals';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { savedInOtherWorkspace, workspaceChangedSince } from '../../lib/saveWorkspace';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import type { Invoice, Bill } from '../../types';
import { useSuggestedRate } from '../../hooks/useSuggestedRate';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import WithholdingField, { type Withholding } from '../purchases/WithholdingField';
import { runCommand, ServerCommandError, writeWasAccepted } from '../../lib/runCommand';
import { UNDO_MS } from '../../lib/undoableChange';
import { salesWords } from '../../locales/areas/sales';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import type { BankLineMatch } from '../../areas/banking/domain/bankLineMatches';

const cn = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(' ');
const freshPaymentDraft = () => ({
  date: getLocalDateISO(),
  amountDollars: '',
  method: 'bank_transfer' as 'cash' | 'check' | 'bank_transfer' | 'card' | 'other',
  paymentTypeId: '',
  reference: '',
  depositAccountId: '',
  allocationsMap: {} as Record<string, string>,
  /** what the bank really received or charged, in the books' currency, as typed; null until the person types it */
  bankText: null as string | null,
  /** the payment the bank amount was typed for; it says nothing about another amount, currency or contact */
  bankFor: '',
  dayRate: null as number | null,
  dayRateSource: 'typed' as 'typed' | 'last-used' | 'live' | 'books-on-date',
  withholding: null as Withholding | null,
  rateTyped: false,
  /** the contact and currency `dayRate` is for (a suggested rate is for the currency alone) */
  rateFor: '',
  prefillSource: null as { documentId: string; documents: ReadonlyArray<{ id: string }> } | null,
});

interface ReceivePaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultDirection?: 'received' | 'made';
  defaultContactId?: string;
  defaultDocumentId?: string;
}

export default function ReceivePaymentModal({
  isOpen,
  onClose,
  defaultDirection = 'received',
  defaultContactId = '',
  defaultDocumentId = ''
}: ReceivePaymentModalProps) {
  const words = useArea(salesWords);
  const user = useAuthStore(s => s.user);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);

  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('bills', 'customers', 'invoices', 'vendors');

  // #114: the same payment retried after a lost reply is recorded once (server idempotency)
  const paymentOps = useRef(new Map<string, string>());
  const defaultsKey = JSON.stringify([defaultDirection, defaultContactId, defaultDocumentId, isOpen, currentWorkspaceId, user?.uid]);
  const [syncedKey, setSyncedKey] = useState(defaultsKey);
  const [dirty, setDirty] = usePageSyncedState<boolean>(defaultsKey, false, false);
  const [direction, setDirection] = usePageSyncedState<'received' | 'made'>(defaultsKey, defaultDirection, defaultDirection);
  const [contactId, setContactId] = usePageSyncedState(defaultsKey, defaultContactId, defaultContactId);
  const [draft, setDraft] = useState(freshPaymentDraft);
  const patchDraft = (patch: Partial<ReturnType<typeof freshPaymentDraft>>) => setDraft(prev => ({ ...prev, ...patch }));
  const { date, amountDollars, method, paymentTypeId, reference, depositAccountId, allocationsMap, bankText: typedBank, bankFor, dayRate: lastRate, dayRateSource, withholding, rateFor, prefillSource } = draft;
  // CC-09: one of the workspace's payment types, if chosen; its method is `method`
  const paymentTypes = normalizePaymentTypes(useAuthStore(s => s.getCurrentWorkspace()?.paymentTypes));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [bankLineMatch, setBankLineMatch] = useState<{ key: string; match: BankLineMatch } | null>(null);
  const homeCurrency = useBookCurrency();
  const currencyText = useArea(currencyDefaultText);

  const resetDraft = () => {
    setDirty(false);
    setDirection(defaultDirection);
    setContactId(defaultContactId);
    setDraft(freshPaymentDraft());
    setBankLineMatch(null);
  };
  if (syncedKey !== defaultsKey) {
    setSyncedKey(defaultsKey);
    resetDraft();
  }

  // Filter bank/cash accounts
  const cashAccounts = useMemo(() => {
    // Bank/cash accounts, plus Undeposited Funds (received now, taken to the bank later with "Make deposit")
    // CA-28: also every account Settings → Defaults offers for a payment method (the same rule), active ones only
    return (accounts || []).filter(a =>
      !a.isArchived && a.isActive !== false && (fitsPaymentAccount(a) || (
      !chosenKind(a) && a.type === 'asset' &&
      (a.category === 'Cash' || a.category === 'Bank' || a.name.toLowerCase().includes('bank') || a.name.toLowerCase().includes('cash') || a.name.toLowerCase().includes('checking') || isUndepositedFundsAccount(a))))
    );
  }, [accounts]);

  // CA-28: until the person picks an account, the one set for this payment method (Settings → Defaults)
  const accountMappings = useAuthStore(s => s.getCurrentWorkspace()?.defaultAccountMappings);
  // a picked account that has since been archived or deactivated is dropped, so the screen never submits an account it no longer lists
  const pickedAccount = cashAccounts.some(a => a.id === depositAccountId) ? depositAccountId : '';
  const selectedDepositAccountId = pickedAccount || paymentModeAccountId(method, cashAccounts, accountMappings);

  const defaultStillSelected = Boolean(defaultDocumentId && direction === defaultDirection && contactId === defaultContactId);
  const listedDefault = (direction === 'received' ? invoices : bills).find(d => d.id === defaultDocumentId && d.workspaceId === currentWorkspaceId);
  const directDocument = useScopedRecord<Invoice | Bill>({ enabled: Boolean(isOpen && user && currentWorkspaceId && defaultStillSelected && !listedDefault),
    collection: direction === 'received' ? 'invoices' : 'bills', id: defaultDocumentId, workspaceId: currentWorkspaceId, sessionKey: user?.uid || '' });

  // Filter target open documents
  // oldest first, so a payment settles the oldest invoices/bills first (the store lists newest first)
  const openDocs = useMemo(() => {
    const isReceived = direction === 'received';
    const availableInvoices = directDocument.record && isReceived && !listedDefault ? [...invoices, directDocument.record as Invoice] : invoices;
    const availableBills = directDocument.record && !isReceived && !listedDefault ? [...bills, directDocument.record as Bill] : bills;
    const raw = isReceived
      ? (availableInvoices || []).filter(inv => inv.workspaceId === currentWorkspaceId && (!contactId || inv.customerId === contactId) && calculateAmountDue(inv) > 0 && inv.status !== 'void' && inv.status !== 'draft' && inv.status !== 'rejected')
      : (availableBills || []).filter(b => b.workspaceId === currentWorkspaceId && (!contactId || b.vendorId === contactId) && calculateAmountDue(b) > 0 && b.status !== 'void' && b.status !== 'draft');
    return raw.map(d => ({
      id: d.id,
      number: d.number || d.id,
      date: d.date || ('dueDate' in d ? d.dueDate || '' : ''),
      totalCents: d.amountCents || 0,
      paidCents: d.amountPaidCents || 0,
      remainingCents: calculateAmountDue(d),
      currency: (d.currency || homeCurrency).toUpperCase(),
      rate: d.exchangeRate && d.exchangeRate > 0 ? d.exchangeRate : 1,
      type: (isReceived ? 'invoice' : 'bill') as 'invoice' | 'bill',
    })).sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
  }, [direction, contactId, invoices, bills, homeCurrency, directDocument.record, listedDefault, currentWorkspaceId]);
  const requestedDocumentUnavailable = defaultStillSelected && (directDocument.status === 'error' || !openDocs.some(doc => doc.id === defaultDocumentId));

  // Pre-fill the requested document once for each document list/default combination.
  if (defaultDocumentId && (prefillSource?.documentId !== defaultDocumentId || prefillSource.documents !== openDocs)) {
    const target = openDocs.find(d => d.id === defaultDocumentId);
    const own = target ? currencyDigits(target.currency) : 2;
    const val = target ? minorToMajor(target.remainingCents, target.currency).toFixed(own) : '';
    patchDraft({
      prefillSource: { documentId: defaultDocumentId, documents: openDocs },
      ...(target ? { amountDollars: val, allocationsMap: { [defaultDocumentId]: val } } : {}),
    });
  }

  // Step 10: when the bank screen already found one exact, clear bank line for this document, take the
  // line's own date, amount and bank account for the review form. The person still presses once to record.
  const bankLineKey = JSON.stringify([isOpen, defaultDocumentId, defaultStillSelected, currentWorkspaceId, direction]);
  const activeBankLineMatch = !dirty && bankLineMatch?.key === bankLineKey ? bankLineMatch.match : null;
  useEffect(() => {
    if (!isOpen || !defaultDocumentId || !defaultStillSelected || !currentWorkspaceId || !user || dirty) return;
    let live = true;
    void (async () => {
      const clearStale = () => { if (live) setBankLineMatch(prev => prev?.key === bankLineKey ? null : prev); };
      try {
        const found = await runCommand<{ matches?: BankLineMatch[] }>({ path: `/api/v1/transactions/bank-lines/matches?workspaceId=${encodeURIComponent(currentWorkspaceId)}` });
        if (!live) return;
        const match = (found?.matches ?? []).find(m => m.verdict === 'clear'
          && m.documents.length === 1
          && m.documents[0].id === defaultDocumentId
          && m.documents[0].kind === (direction === 'received' ? 'invoice' : 'bill')
          && !!m.line.accountId
          && (direction === 'received' ? m.line.amountCents > 0 : m.line.amountCents < 0));
        if (!match || dirty) { clearStale(); return; }
        const currency = (match.line.currency || homeCurrency).toUpperCase();
        const val = minorToMajor(Math.abs(match.line.amountCents), currency).toFixed(currencyDigits(currency));
        setBankLineMatch({ key: bankLineKey, match });
        patchDraft({ date: match.line.date.slice(0, 10), amountDollars: val, allocationsMap: { [defaultDocumentId]: val }, depositAccountId: match.line.accountId || '' });
      } catch {
        // No match list: the ordinary payment form still works with its safe defaults.
        clearStale();
      }
    })();
    return () => { live = false; };
  }, [bankLineKey, isOpen, defaultDocumentId, defaultStillSelected, currentWorkspaceId, user, dirty, direction, homeCurrency]);

  // the currency of what is being paid: the documents chosen (one payment is one currency)
  // money applied to no document is taken in the books' currency, as the server books it
  const payDoc = openDocs.find(d => Number.parseFloat(allocationsMap[d.id] || '') > 0);
  const payCurrency = payDoc?.currency || homeCurrency;
  // BM-04: amounts typed in the payment's currency, in its own decimals (whole yen, three-decimal dinars)
  const digits = currencyDigits(payCurrency);
  const minorIn = (text: string, places: number) => { const p = Number.parseFloat(text); return Number.isNaN(p) || p <= 0 ? 0 : Math.round(p * 10 ** places); };
  const toMinor = (text: string) => minorIn(text, digits);
  const paymentAmountCents = toMinor(amountDollars);
  // each document is read in its own currency; only the payment's currency is added to its totals
  const totalAllocatedCents = openDocs.reduce((sum, doc) => doc.currency === payCurrency ? sum + minorIn(allocationsMap[doc.id] || '', currencyDigits(doc.currency)) : sum, 0);

  const unappliedCents = Math.max(0, paymentAmountCents - totalAllocatedCents);

  // The bills this payment would settle: the ones with an amount applied to them. A bill is only
  // ever applied what it still owes (the input's max is its remaining due, and the server refuses more).
  const allocatedBills = direction === 'made'
    ? (bills || []).filter(b => minorIn(allocationsMap[b.id] || '', currencyDigits((b.currency || homeCurrency).toUpperCase())) > 0)
    : [];

  const isForeign = payCurrency !== homeCurrency;
  // applied to nothing, the amount is in the books' currency although the documents are not: say so by the amount
  const unappliedForeign = !payDoc && paymentAmountCents > 0 && openDocs.some(d => d.currency !== homeCurrency);
  // a rate typed for one contact's payment says nothing about another's, nor about another currency
  const typedFor = JSON.stringify([direction, contactId, payCurrency]);
  const rateTyped = draft.rateTyped && rateFor === typedFor;
  const filledRate = rateTyped || rateFor === payCurrency ? lastRate : null;
  const rateNote = useSuggestedRate({
    currency: payCurrency, homeCurrency, enabled: isForeign && !rateTyped,
    docs: [...(invoices || []), ...(bills || [])], onRate: (rate, from) => patchDraft({ dayRate: rate, dayRateSource: from.source, rateTyped: false, rateFor: payCurrency }), date,
  });
  // the real rate is what the bank did, not the day's market rate: the amount it received or charged decides it
  const homeDigits = currencyDigits(homeCurrency);
  const paymentKey = JSON.stringify([direction, contactId, payCurrency, paymentAmountCents]);
  const bankText = bankFor === paymentKey ? typedBank : null;
  const bankCents = Math.round((Number.parseFloat(bankText ?? '') || 0) * 10 ** homeDigits);
  const dayRate = isForeign && bankCents > 0 && paymentAmountCents > 0
    ? bankCents / paymentAmountCents / minorUnitRate(1, payCurrency, homeCurrency) : filledRate;
  const bookedCents = payDoc ? convertMinorUnits(paymentAmountCents, payDoc.rate, payCurrency, homeCurrency) : 0;
  const arrivedCents = dayRate ? convertMinorUnits(paymentAmountCents, dayRate, payCurrency, homeCurrency) : bookedCents;
  const fxCents = (direction === 'received' ? 1 : -1) * (arrivedCents - bookedCents);

  const handleAutoAllocate = () => {
    setDirty(true);
    // one payment is one currency: the one being paid, else the opened document's, else the oldest one's. The amount
    // typed is that many of it, also when nothing was applied yet and the form was in the books' currency
    const target = (payDoc ?? openDocs.find(d => d.id === defaultDocumentId) ?? openDocs[0])?.currency;
    if (!target) return;
    let remainingToDistribute = minorIn(amountDollars, currencyDigits(target));
    const nextMap: Record<string, string> = {};

    for (const docItem of openDocs.filter(d => d.currency === target)) {
      if (remainingToDistribute <= 0) break;
      const alloc = Math.min(docItem.remainingCents, remainingToDistribute);
      nextMap[docItem.id] = minorToMajor(alloc, target).toFixed(currencyDigits(target));
      remainingToDistribute -= alloc;
    }

    patchDraft({ allocationsMap: nextMap });
  };

  /** EU-B5: Undo of a just-recorded payment — void it on its own date (EG-2 step 4), never guess. */
  const undoRecordedPayment = async (paymentId: string, paymentDate: string) => {
    try {
      await runCommand({
        path: `/api/v1/payments/${encodeURIComponent(paymentId)}/void`,
        method: 'POST',
        body: { workspaceId: currentWorkspaceId, date: paymentDate, reason: 'Undo of the recorded payment' },
      });
      toast.success(words('receivePaymentModal.paymentUndoneWhatPaidDue'));
    } catch (err) {
      // Codex P2 on #1160: a cut-off answer means the void went through; only a refusal leaves the payment as it
      // was, and a dropped connection leaves it unknown — never say "it stands" without knowing
      if (writeWasAccepted(err)) {
        toast.success(words('receivePaymentModal.paymentUndoneWhatPaidDue'));
      } else if (err instanceof ServerCommandError) {
        toast.error(err.message || words('receivePaymentModal.paymentCouldNotBeUndone'), { description: words('receivePaymentModal.paymentStandsVoidFromIts') });
      } else {
        toast.error(words('receivePaymentModal.weCouldNotTellWhether'), { description: words('receivePaymentModal.openItsRecordCheckBefore') });
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!currentWorkspaceId || !user) {
      toast.error(words('receivePaymentModal.workspaceUserContextMissing'));
      return;
    }
    if (requestedDocumentUnavailable) {
      toast.error(words('receivePaymentModal.selectedDocumentNotAvailablePayment'));
      return;
    }
    if (paymentAmountCents <= 0) {
      toast.error(words('receivePaymentModal.paymentAmountMustBeGreater'));
      return;
    }
    if (!selectedDepositAccountId) {
      toast.error(words('receivePaymentModal.pleaseSelectBankCashAccount'));
      return;
    }
    if (!contactId) {
      toast.error(direction === 'received' ? words('receivePaymentModal.pleaseSelectCustomer') : words('receivePaymentModal.pleaseSelectVendor'));
      return;
    }
    // Two entries that could be the same bill are never both paid by one payment: stop and ask
    // which one is real. The amount is the bill's own (never more); this only stops a double pay.
    const duplicatePair = direction === 'made' ? possibleDuplicateBillPairs(allocatedBills, homeCurrency)[0] : undefined;
    if (duplicatePair) {
      const billName = (b: { id: string; number?: string }) => b.number || b.id;
      toast.error(words('receivePaymentModal.twoBillsCouldBeSameBill', { first: billName(duplicatePair[0]), second: billName(duplicatePair[1]) }), {
        description: words('receivePaymentModal.checkWhichBillRealBeforePaying'),
      });
      return;
    }
    // A document with an amount typed against it that left the open list (paid, voided or changed by a refresh)
    // must stop the send: silently dropping it would change the payment's intent, send money to nothing, or turn
    // a retry after a lost answer into a second payment. Keep every typed value so the person can check and re-enter.
    const hasStaleAllocation = Object.entries(allocationsMap).some(([documentId, value]) =>
      Number.parseFloat(value) > 0 && !openDocs.some(doc => doc.id === documentId));
    if (hasStaleAllocation) {
      toast.error(words('receivePaymentModal.documentChanged'), { description: words('receivePaymentModal.checkPaymentsListBeforeEntering') });
      return;
    }

    setIsSubmitting(true);
    try {
      const isReceived = direction === 'received';
      const contactName = (isReceived ? customers : vendors).find(p => p.id === contactId)?.name || 'Contact';
      const documentType: 'invoice' | 'bill' = isReceived ? 'invoice' : 'bill';
      // allocate each document in its own currency; a mixed-currency request is refused by the server
      const allocations = openDocs
        .map(doc => ({ documentId: doc.id, documentType, amountCents: minorIn(allocationsMap[doc.id] || '', currencyDigits(doc.currency)) }))
        .filter(a => a.amountCents > 0)
        .sort((a, b) => (a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0));

      const paymentBody = JSON.stringify({
          workspaceId: currentWorkspaceId,
          paymentDate: date,
          amountCents: paymentAmountCents,
          paymentMethod: method,
          ...(paymentTypeId ? { paymentTypeId } : {}),
          referenceNumber: reference || '',
          memo: '',
          customerId: isReceived ? contactId : undefined,
          vendorId: isReceived ? undefined : contactId,
          entityName: contactName,
          cashAccountId: selectedDepositAccountId,
          ...(isForeign && dayRate ? { paymentExchangeRate: dayRate, paymentRateSource: bankCents > 0 ? 'typed' : dayRateSource } : {}),
          ...(direction === 'made' && withholding ? { withheldCents: withholding.withheldCents, withholdingRatePercent: withholding.ratePercent, ...(withholding.certificate ? { withholdingCertificate: withholding.certificate } : {}) } : {}),
          allocations,
        });
      // One press records the payment and matches the bank line when the form still holds the clear line's own date, account and full amount. Any edit falls back to the ordinary payment request.
      const payFromLine = Boolean(activeBankLineMatch && activeBankLineMatch.line.accountId
        && date === activeBankLineMatch.line.date.slice(0, 10)
        && selectedDepositAccountId === activeBankLineMatch.line.accountId
        && !isForeign && method === 'bank_transfer' && !paymentTypeId
        && paymentAmountCents === Math.abs(activeBankLineMatch.line.amountCents)
        && !withholding
        && allocations.length === 1
        && allocations[0].documentId === activeBankLineMatch.documents[0].id
        && allocations[0].amountCents === Math.abs(activeBankLineMatch.line.amountCents)
        && (activeBankLineMatch.documents[0].kind === 'invoice') === isReceived
        && (!activeBankLineMatch.documents[0].partyId || activeBankLineMatch.documents[0].partyId === contactId));
      let answer: { data?: { paymentId?: string } } | undefined;
      if (payFromLine && activeBankLineMatch) {
        await runCommand({
          path: `/api/v1/transactions/bank-lines/${encodeURIComponent(activeBankLineMatch.line.id)}/pay`,
          method: 'POST',
          body: { workspaceId: currentWorkspaceId, bankAccountId: selectedDepositAccountId, allocations: allocations.map(a => ({ documentId: a.documentId, amountCents: a.amountCents })) },
        });
      } else {
        const operationId = operationIdFor(paymentOps.current, paymentBody);
        // `paymentBody` is the serialized text the operation id was derived from, so it is sent as-is: sending
        // a re-serialized object could differ by key order and turn a retry into a second payment
        answer = await runCommand<{ data?: { paymentId?: string } }>({
          path: '/api/v1/payments',
          method: 'POST',
          headers: { 'x-operation-id': operationId },
          rawBody: paymentBody,
        });
      }

      // PREV-5: another workspace was opened while the payment was on its way: say where it went
      if (workspaceChangedSince(currentWorkspaceId)) toast.info(savedInOtherWorkspace(words('receivePaymentModal.payment', { amount: formatCurrency(paymentAmountCents, payCurrency) }), currentWorkspaceId));
      else {
        // EU-B5: recording money is reversible — "Done · Undo" for ten seconds, and Undo voids this
        // payment on its own date so the documents are due again. No id in the answer means no Undo
        // is offered rather than a guess at what to void.
        const paymentId = answer?.data?.paymentId;
        const done = words('receivePaymentModal.paymentRecordedSuccessfully', { amount: formatCurrency(paymentAmountCents, payCurrency) });
        if (payFromLine) toast.success(done);
        else if (paymentId) {
          toast.success(done, {
            duration: UNDO_MS,
            action: { label: words('receivePaymentModal.undo'), onClick: () => { void undoRecordedPayment(paymentId, date); } },
          });
        } else toast.success(done);
      }
      resetDraft();
      onClose();
    } catch (err) {
      console.error('Failed to post payment:', err);
      // #939: a 2xx whose answer was cut off is a recorded payment. Saying "not recorded" invites a second one.
      if (writeWasAccepted(err)) {
        toast.info(words('receivePaymentModal.paymentRecordedServersAnswerCould', { amount: formatCurrency(paymentAmountCents, payCurrency) }), { description: words('receivePaymentModal.checkPaymentsListBeforeEntering') });
        resetDraft();
        onClose();
        return;
      }
      // the request never got an answer at all: it may or may not have been recorded. Keep the form (and its
      // operation id) so "try again" replays the same request instead of posting a new one.
      if (!(err instanceof ServerCommandError)) {
        toast.error(words('receivePaymentModal.paymentMayNotHaveBeen'), { description: words('receivePaymentModal.checkPaymentsListIfNot') });
        return;
      }
      const language = uiLanguageNow();
      const described = describePaymentRefusal(err, language);
      const title = words('receivePaymentModal.notRecorded', { title: `${described.title.charAt(0).toLowerCase()}${described.title.slice(1)}` });
      toast.error(title, { description: described.remedy });
    } finally {
      setIsSubmitting(false);
    }
  };

  const guardedClose = useGuardedClose(dirty, words('receivePaymentModal.payment2'), () => {
    resetDraft();
    onClose();
  }, isOpen);
  const requestClose = () => { if (!isSubmitting) guardedClose(); };
  const switchDirection = (next: 'received' | 'made') => {
    setDirty(true);
    setDirection(next);
    setContactId('');
    patchDraft({ allocationsMap: {} });
  };

  const { dialogProps, titleId } = useDialog(requestClose, isOpen);
  // What the button will record, in plain words, from what the books already hold: the bills
  // still owed, the date and account chosen, and that recording a payment sends no money.
  const billPaymentPlainly = (() => {
    if (direction !== 'made' || allocatedBills.length === 0 || paymentAmountCents <= 0 || totalAllocatedCents <= 0 ||
        !date || !selectedDepositAccountId || !contactId) return '';
    const vendorName = (vendors || []).find(v => v.id === contactId)?.name || '';
    const accountName = cashAccounts.find(a => a.id === selectedDepositAccountId)?.name || '';
    const billsText = allocatedBills.map(b => b.number || b.id).join(', ');
    const paidInFull = allocatedBills.every(b => {
      const doc = openDocs.find(d => d.id === b.id);
      return Boolean(doc) && minorIn(allocationsMap[b.id] || '', currencyDigits(doc!.currency)) >= doc!.remainingCents;
    });
    const line = words(
      paidInFull ? 'receivePaymentModal.payBillsRecordsPlainly' : 'receivePaymentModal.payBillsAppliesPlainly',
      {
        amount: formatCurrency(paymentAmountCents, payCurrency), vendor: vendorName, date: formatDate(date),
        account: accountName, applied: formatCurrency(totalAllocatedCents, payCurrency), bills: billsText,
      },
    );
    return unappliedCents > 0
      ? `${line} ${words('receivePaymentModal.unappliedStaysPlainly', { amount: formatCurrency(unappliedCents, payCurrency) })}`
      : line;
  })();
  if (!isOpen) return null;

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 overflow-hidden">
      <div role="region" aria-labelledby={titleId} tabIndex={0} className="bg-[var(--panel)] rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)] my-8">
        <div className="flex items-center justify-between p-6 border-b border-[var(--line)] bg-[var(--surface)]/50">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[var(--pos)]/10 text-[var(--pos)]">
              <DollarSign className="w-5 h-5" />
            </div>
            <div>
              <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">
                {direction === 'received' ? words('receivePaymentModal.receiveCustomerPayment') : words('receivePaymentModal.payVendorBill')}
              </h2>
              <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                {words('receivePaymentModal.recordPaymentApplyOpenBalances')}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={words('customerTaxCertificatesButton.close')}
            onClick={requestClose}
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className="dialog-close text-[var(--muted)] hover:text-[var(--muted)] dark:hover:text-[var(--faint)] p-1 rounded-lg disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {activeBankLineMatch && <p role="status" className="rounded-lg border border-[var(--line)] bg-[var(--ink)] px-4 py-3 text-xs text-[var(--text)]">{words('receivePaymentModal.bankLinePrefill')}</p>}
          {requestedDocumentUnavailable && <div role="status">{directDocument.status === 'error' ? <>{words('receivePaymentModal.couldNotLoadSelectedDocument')} <button type="button" onClick={directDocument.retry}>{words('invoiceRecordPage.tryAgain')}</button></> : directDocument.status === 'loading' ? words('receivePaymentModal.loadingSelectedDocument') : words('receivePaymentModal.selectedDocumentNotAvailablePayment')}</div>}
          {/* Direction toggle */}
          <div className="grid grid-cols-2 gap-3 p-1 bg-[var(--elevated)] rounded-lg">
            {(['received', 'made'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                onClick={() => switchDirection(mode)}
                className={cn(
                  'py-2 text-sm font-semibold rounded-md transition-colors',
                  direction === mode
                    ? mode === 'received'
                      ? 'bg-[var(--panel)] text-[var(--pos)] shadow-xs'
                      : 'bg-[var(--panel)] text-[var(--brass-text)] dark:text-[var(--brass-text)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                )}
              >
                {mode === 'received' ? words('receivePaymentModal.receiveCustomerPayment') : words('receivePaymentModal.payVendorBill')}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Contact selection */}
            <div>
              <label htmlFor="pay-contact" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {direction === 'received' ? words('receivePaymentModal.customer') : words('receivePaymentModal.vendor')}
              </label>
              <select
                id="pay-contact"
                value={contactId}
                onChange={e => {
                  setDirty(true);
                  setContactId(e.target.value);
                  patchDraft({ allocationsMap: {} });
                }}
                required
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              >
                <option value="">{direction === 'received' ? words('receivePaymentModal.selectCustomer') : words('receivePaymentModal.selectVendor')}</option>
                {(direction === 'received' ? customers : vendors).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            {/* Total Payment Amount */}
            <div>
              <label htmlFor="pay-amount" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {words('receivePaymentModal.paymentAmount', { payCurrency })}
              </label>
              <input
                id="pay-amount"
                type="number"
                step={amountStep(payCurrency)}
                min={amountStep(payCurrency)}
                placeholder={formatDecimal(0, payCurrency)}
                value={amountDollars}
                onChange={e => { setDirty(true); patchDraft({ amountDollars: e.target.value }); }}
                required
                aria-describedby={unappliedForeign ? 'pay-amount-help' : undefined}
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] font-mono"
              />
              {unappliedForeign && <p id="pay-amount-help" role="status" className="mt-1 text-xs text-[var(--warn)]">{currencyText('notApplied', { currency: homeCurrency })}</p>}
            </div>

            {isForeign && (
              <div>
                <label htmlFor="pay-bank-amount" className="block text-xs font-semibold text-[var(--text)] mb-1">
                  {currencyText(direction === 'received' ? 'bankReceived' : 'bankCharged', { currency: homeCurrency })}
                </label>
                <input id="pay-bank-amount" type="number" step={amountStep(homeCurrency)} min="0"
                  value={bankText ?? (dayRate && paymentAmountCents > 0 ? minorToMajor(arrivedCents, homeCurrency).toFixed(homeDigits) : '')}
                  onChange={e => { setDirty(true); patchDraft({ bankText: e.target.value, bankFor: paymentKey }); }}
                  aria-describedby="pay-bank-amount-help"
                  className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] font-mono" />
                <p id="pay-bank-amount-help" className="mt-1 text-xs text-[var(--muted)]">{currencyText(bankCents > 0 ? 'bankActual' : 'bankEstimate')}</p>
              </div>
            )}

            {isForeign && (
              <div>
                <label htmlFor="pay-day-rate" className="block text-xs font-semibold text-[var(--text)] mb-1">
                  {words('receivePaymentModal.1PaymentDay', { homeCurrency, payCurrency })}
                </label>
                <input id="pay-day-rate" type="number" step="any" min="0" placeholder={String(payDoc?.rate || '')}
                  value={dayRate ? keepRate(dayRate) : ''} onChange={e => { setDirty(true); const n = Number.parseFloat(e.target.value); patchDraft({ bankText: null, rateTyped: true, rateFor: typedFor, dayRateSource: 'typed', dayRate: Number.isFinite(n) && n > 0 ? n : null }); }}
                  className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] font-mono" />
                <p className="mt-1 text-xs text-[var(--muted)]" role="status">
                  {dayRate ? words(direction === 'received' ? fxCents === 0 ? 'receivePaymentModal.arrivesAsNoExchangeDifference' : fxCents > 0 ? 'receivePaymentModal.arrivesAsExchangeGainAgainst' : 'receivePaymentModal.arrivesAsExchangeLossAgainst' : fxCents === 0 ? 'receivePaymentModal.leavesAsNoExchangeDifference' : fxCents > 0 ? 'receivePaymentModal.leavesAsExchangeGainAgainst' : 'receivePaymentModal.leavesAsExchangeLossAgainst', { amount: formatCurrency(arrivedCents, homeCurrency), amount2: formatCurrency(Math.abs(fxCents), homeCurrency), rate: payDoc?.rate ?? '', value: rateNote ? ` · ${rateNote}` : '' }) : words('receivePaymentModal.withoutPaymentBookedDocumentsRate', { rate: payDoc?.rate ?? '', value: rateNote ? ` · ${rateNote}` : '' })}
                </p>
              </div>
            )}

            {/* Date */}
            <div>
              <label htmlFor="pay-date" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {words('receivePaymentModal.paymentDate')}
              </label>
              <input
                id="pay-date"
                type="date"
                value={date}
                onChange={e => { setDirty(true); patchDraft({ date: e.target.value }); }}
                required
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </div>

            {/* Deposit Account */}
            <div>
              <label htmlFor="pay-deposit-acc" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {direction === 'received' ? words('receivePaymentModal.depositAccount') : words('receivePaymentModal.paidFromAccount')}
              </label>
              <select
                id="pay-deposit-acc"
                value={selectedDepositAccountId}
                onChange={e => { setDirty(true); patchDraft({ depositAccountId: e.target.value }); }}
                required
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              >
                {cashAccounts.map(a => (
                  <option key={a.id} value={a.id}>{a.code ? `${a.code} - ${a.name}` : a.name}</option>
                ))}
              </select>
            </div>

            {/* Payment Method */}
            <div>
              <label htmlFor="pay-method" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {words('receivePaymentModal.paymentMethod')}
              </label>
              <select
                id="pay-method"
                value={paymentTypeId ? `type:${paymentTypeId}` : method}
                onChange={e => {
                  setDirty(true);
                  const value = e.target.value;
                  const type = value.startsWith('type:') ? paymentTypes.find(t => `type:${t.id}` === value) : undefined;
                  patchDraft({
                    paymentTypeId: type ? type.id : '',
                    method: type ? type.method : value as 'cash' | 'check' | 'bank_transfer' | 'card' | 'other',
                  });
                }}
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              >
                <option value="bank_transfer">{words('receivePaymentModal.bankTransferWire')}</option>
                <option value="check">{words('invoiceModalOptionsAndFooter.check')}</option>
                <option value="card">{words('receivePaymentModal.creditDebitCard')}</option>
                <option value="cash">{words('invoiceModalOptionsAndFooter.cash')}</option>
                <option value="other">{words('invoiceModalOptionsAndFooter.other')}</option>
                {paymentTypes.length > 0 && (
                  <optgroup label={words('receivePaymentModal.yourPaymentTypes')}>
                    {paymentTypes.map(t => <option key={t.id} value={`type:${t.id}`}>{t.name}</option>)}
                  </optgroup>
                )}
              </select>
            </div>

            {/* Reference */}
            <div>
              <label htmlFor="pay-reference" className="block text-xs font-semibold text-[var(--text)] mb-1">
                {words('receivePaymentModal.referenceCheck')}
              </label>
              <input
                id="pay-reference"
                type="text"
                placeholder={words('receivePaymentModal.eGChk90412')}
                value={reference}
                onChange={e => { setDirty(true); patchDraft({ reference: e.target.value }); }}
                className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </div>
          </div>

          {/* Document Allocation Table */}
          <div className="border border-[var(--line)] rounded-lg overflow-hidden">
            <div className="flex items-center justify-between p-3 bg-[var(--elevated)]/60 border-b border-[var(--line)]">
              <span className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">
                {direction === 'received' ? words('receivePaymentModal.applyOpenInvoices', { count: openDocs.length }) : words('receivePaymentModal.applyOpenBills', { count: openDocs.length })}
              </span>
              <button
                type="button"
                onClick={handleAutoAllocate}
                disabled={paymentAmountCents <= 0 || openDocs.length === 0}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] disabled:opacity-50 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {words('receivePaymentModal.applyOldestFirst')}
              </button>
            </div>

            {openDocs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                {contactId ? direction === 'received' ? words('receivePaymentModal.noOpenInvoicesFoundContact') : words('receivePaymentModal.noOpenBillsFoundContact') : direction === 'received' ? words('receivePaymentModal.selectCustomerViewOpenDocuments') : words('receivePaymentModal.selectVendorViewOpenDocuments')}
              </div>
            ) : (
              <div role="region" aria-label={direction === 'received' ? words('receivePaymentModal.applyOpenInvoices', { count: openDocs.length }) : words('receivePaymentModal.applyOpenBills', { count: openDocs.length })} tabIndex={0} className="max-h-60 overflow-y-auto divide-y divide-[var(--line)]">
                {openDocs.map(docItem => (
                  <div key={docItem.id} className="grid grid-cols-12 gap-2 p-3 items-center text-xs hover:bg-[var(--elevated)]/30">
                    <div className="col-span-3 font-medium text-[var(--text)]">
                      #{docItem.number}
                    </div>
                    <div className="col-span-3 text-[var(--muted)]">
                      {formatDate(docItem.date)}
                    </div>
                    <div className="col-span-3 font-mono text-[var(--text)]">
                      {words('receivePaymentModal.remaining', { amount: formatCurrency(docItem.remainingCents, docItem.currency) })}
                    </div>
                    <div className="col-span-3 flex items-center gap-1">
                      <input
                        id={`alloc-${docItem.id}`}
                        aria-label={words('receivePaymentModal.allocationAmountDocument', { number: docItem.number })}
                        type="number"
                        step={amountStep(docItem.currency)}
                        min="0"
                        disabled={Boolean(payDoc) && docItem.currency !== payCurrency}
                        max={minorToMajor(docItem.remainingCents, docItem.currency).toFixed(currencyDigits(docItem.currency))}
                        placeholder={formatDecimal(0, docItem.currency)}
                        value={allocationsMap[docItem.id] || ''}
                        onChange={e => {
                          const val = e.target.value;
                          setDirty(true);
                          patchDraft({ allocationsMap: { ...allocationsMap, [docItem.id]: val } });
                        }}
                        className="input-field w-full min-w-0 px-2 py-1 bg-[var(--panel)] border border-[var(--line)] rounded-md font-mono text-right text-[var(--text)]"
                      />
                      <span className="shrink-0 text-xs font-semibold text-[var(--muted)]">{docItem.currency}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {direction === 'made' && !isForeign && contactId && (
            <WithholdingField vendor={vendors.find(v => v.id === contactId)} date={date} bills={bills || []} currency={payCurrency}
              allocations={Object.fromEntries(Object.entries(allocationsMap).map(([k, v]) => [k, toMinor(v)]))}
              onChange={w => patchDraft({ withholding: w })} onUserEdit={() => setDirty(true)} />
          )}

          {billPaymentPlainly && <p role="status" className="text-xs text-[var(--muted)]">{billPaymentPlainly}</p>}

          {/* Payment Summary Footer */}
          <div className="flex flex-wrap items-center justify-between p-3 bg-[var(--surface)]/40 rounded-lg border border-[var(--line)] text-xs gap-4">
            <div>
              <span className="text-[var(--muted)]">{words('receivePaymentModal.totalPayment')}</span>{' '}
              <strong className="font-mono text-[var(--text)]">{formatCurrency(paymentAmountCents, payCurrency)}</strong>
            </div>
            <div>
              <span className="text-[var(--muted)]">{words('receivePaymentModal.totalApplied')}</span>{' '}
              <strong className="font-mono text-[var(--text)]">{formatCurrency(totalAllocatedCents, payCurrency)}</strong>
            </div>
            <div>
              <span className="text-[var(--muted)]">{words('receivePaymentModal.unappliedBalance')}</span>{' '}
              <strong className={cn("font-mono", unappliedCents > 0 ? "text-[var(--warn)] dark:text-[var(--warn)] font-bold" : "text-[var(--text)]")}>
                {formatCurrency(unappliedCents, payCurrency)}
              </strong>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={requestClose}
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="px-4 py-2 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors disabled:opacity-50"
            >
              {words('invoiceModalOptionsAndFooter.cancel')}
            </button>
            <button
              type="submit"
              disabled={isSubmitting || requestedDocumentUnavailable}
              aria-busy={isSubmitting}
              className="px-5 py-2 text-sm font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-lg transition-colors disabled:opacity-50 inline-flex items-center gap-2"
            >
              {isSubmitting ? words('receivePaymentModal.postingPayment') : words('receivePaymentModal.recordPostPayment')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
