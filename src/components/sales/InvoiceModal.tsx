import { useDocumentDefaults } from '../../hooks/useDocumentDefaults';
import { useStartingCurrency } from '../../hooks/useStartingCurrency';
import CurrencyDefaultNote from '../common/CurrencyDefaultNote';
import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import { matchPartyByName } from '../../lib/contacts';
import { documentDefaultsOf } from '../../lib/documentDefaults';
import { InvoiceModalFooter, InvoiceMoreOptionsSection } from './InvoiceModalOptionsAndFooter';
import { useDialog } from '../../hooks/useDialog';
import { useSuggestedRate } from '../../hooks/useSuggestedRate';
import { documentCurrencies } from '../../lib/exchangeRates';
import { OfferCodeField } from '../../areas/sales/ui/OfferCodeField';
import { useCataloguePrices } from '../../hooks/useCataloguePrices';
import { documentInCurrency, linesInCurrency, mustAskForRate, NO_CURRENCY, rateMissing, rateWasTyped, takenAway } from '../../lib/documentCurrencyChange';
import { latestDocumentFor } from '../../lib/repeatDocument';
import { calculateDueDate, isFixedTerm, termsForCustomer } from '../../lib/paymentTerms';
import { isArchivedParty } from '../../lib/contacts';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useFormDraft } from '../../hooks/useFormDraft';
import { isIncomeAccount, isUndepositedFundsAccount, resolveAccountRole } from '../../lib/accountUtils';
import { X } from 'lucide-react';
import { motion } from 'motion/react';
import { Invoice, Customer, ChartAccount } from '../../types';
import { format } from 'date-fns/format';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { isProvisionalInvoiceNumber, nextDocumentNumber, PROVISIONAL_INVOICE_NUMBER } from '../../services/documentNumbers';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import { formatCurrency, getLocalDateISO, safeConfirm } from '../../lib/utils';
import TaxExemptionNotice from './TaxExemptionNotice'; import { taxChoiceFor, type TaxJurisdictionPart } from '../../areas/tax/domain/tax/resolveLineTax'; import { lineTaxCategory, saleDestinationSnapshot } from '../../areas/tax/domain/tax/usInvoiceTax'; import CreditLimitRefusalPanel from './CreditLimitRefusalPanel'; import { reportCreditLimitRefusal } from '../../lib/creditLimitPrompt'; import { TaxCodeSuggestionPanel } from '../transactions/TaxCodeSuggestionPanel';
import { customRateCode, documentTotals, effectiveRate, taxCodeFromRate, taxPercentShown as percentShown, taxPercentStored as percentStored, TAX_TREATMENTS } from '../../areas/tax/domain/taxCodes';
import { depositAppliedCents } from '../../lib/documentMath';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import DocumentLineEditor, { type InvoiceEditorLine } from '../common/DocumentLineEditor';
import { attachmentProblem } from '../../lib/attachments';
import { normalizeDimensionsMap } from '../../lib/dimensionNodeActions';
import { printElementById } from '../../lib/printRoot';
import { SaveRetryBanner } from '../ui/SaveRetryBanner';
import type { SaveFailure } from '../../lib/saveRetry';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { ConsigneeInvoiceWarning } from './ConsigneeInvoiceWarning';
import CustomFieldInputs from '../ui/CustomFieldInputs';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../lib/customFields';
import { addUse, rankBest, todayKey, type Uses } from '../../lib/suggestionRanking';
import { salesWords } from '../../locales/areas/sales';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { canonicalLocationValue, lineLocationValue, usualLocationFor, withLineLocation } from '../../areas/sales/domain/usualInvoice';
import { InvoiceReviewCard } from '../../areas/sales/ui/InvoiceReviewCard';

interface InvoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** `attachmentFiles`: files picked for a new invoice, kept with it once it is saved (K-07) */
  onSave: (invoice: Partial<Invoice> & { attachmentFiles?: File[] }) => void;
  customers: Customer[];
  accounts: ChartAccount[];
  initialInvoice?: Partial<Invoice>;
  /** A sale receipt (K-03): paid on the spot; saved as an issued invoice with its payment recorded at once. */
  receipt?: boolean;
  /** F-8: the last save that failed on the way out, offered again from this form. */
  saveFailure?: SaveFailure | null;
  onRetrySave?: () => void | Promise<unknown>;
  onDismissSaveFailure?: () => void;
}

/** What a sale receipt adds to the saved invoice: where the money went and how (not stored on the invoice). */
export interface ReceiptPayment { cashAccountId: string; method: string }

function sameFormValue(a: unknown, b: unknown): boolean {
  const norm = (value: unknown): unknown => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (Array.isArray(value)) return value.map(norm);
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        const normalized = norm((value as Record<string, unknown>)[key]);
        if (normalized !== undefined) out[key] = normalized;
      }
      return out;
    }
    return value;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const isEmptyObject = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0;
const itemsTotalCents = (items: unknown) => Array.isArray(items)
  ? items.reduce((sum, item) => sum + Number((item as { amountCents?: unknown }).amountCents || 0), 0)
  : 0;

/** Whether the form changed metadata the person can edit, ignoring untouched empty defaults. */
function metadataChanged(candidate: unknown, initial: unknown): boolean {
  const next = (candidate || {}) as Record<string, unknown>;
  const before = (initial || {}) as Record<string, unknown>;
  const clean = (key: string, value: unknown) => {
    if (key === 'customFields' || key === 'saleDestinationSnapshot') return isEmptyObject(value) ? undefined : value;
    if (key === 'catalogueLines') return value === undefined ? undefined : value;
    if (key === 'memo' || key === 'terms' || key === 'emailSubject' || key === 'emailBody') return value === '' ? undefined : value;
    return value;
  };
  const keys = new Set([...Object.keys(before), ...Object.keys(next)]);
  for (const key of keys) {
    if (!sameFormValue(clean(key, next[key]), clean(key, before[key]))) return true;
  }
  return false;
}

/** What a person changed in an existing invoice: only those fields, plus its id. */
function editedInvoicePatch(initial: Partial<Invoice>, full: Partial<Invoice> & { attachmentFiles?: File[] }, workspaceCurrency: string): Partial<Invoice> & { attachmentFiles?: File[] } {
  const patch: Record<string, unknown> = { id: initial.id };
  const saved = initial as Record<string, unknown>;
  const initialDueDate = initial.dueDate || initial.date;
  const initialLineSum = initial.lineSumCents ?? itemsTotalCents(initial.items);
  const defaultOf = (key: string): unknown => {
    switch (key) {
      case 'amountCents': return initial.amountCents ?? initialLineSum;
      case 'lineSumCents': return initialLineSum;
      case 'taxAmountCents': return initial.taxAmountCents ?? 0;
      case 'discountCents': return initial.discountCents ?? 0;
      case 'taxInclusive': return initial.taxInclusive ?? true;
      case 'taxVersion': return initial.taxVersion ?? 2;
      case 'pricesIncludeTax': return initial.pricesIncludeTax ?? (initial.taxVersion === 2 ? false : Boolean(initial.taxInclusive));
      case 'taxRate': return initial.taxRate ?? 0;
      case 'taxBreakdown': return initial.taxBreakdown ?? [];
      case 'currency': return initial.currency ?? workspaceCurrency;
      case 'dueDate': return initialDueDate;
      case 'exchangeRate': return initial.exchangeRate ?? 1;
      case 'number': return initial.number;
      default: return saved[key];
    }
  };
  for (const [key, value] of Object.entries(full as Record<string, unknown>)) {
    if (key === 'id') continue;
    if (key === 'attachmentFiles' || key === 'creditLimitOverride') {
      if (value) patch[key] = value;
      continue;
    }
    if (value === undefined) continue;
    if (key === 'metadata') {
      if (metadataChanged(value, initial.metadata)) patch.metadata = value;
      continue;
    }
    const before = defaultOf(key);
    const same = key === 'currency'
      ? String(value || '').toUpperCase() === String(before || '').toUpperCase()
      : sameFormValue(value, before);
    if (!same) patch[key] = value;
  }
  return patch as Partial<Invoice> & { attachmentFiles?: File[] };
}

function createInvoiceFormState(initialInvoice?: Partial<Invoice>): Partial<Invoice> {
  const today = format(new Date(), 'yyyy-MM-dd');
  // An existing invoice keeps its number; a new form shows a provisional number and reserves the real one on save.
  const keepsNumber = Boolean(initialInvoice?.id || initialInvoice?.metadata?.source === 'free-invoice-maker');
  return {
    date: today,
    status: 'pending',
    amountCents: 0,
    ...initialInvoice,
    number: keepsNumber && initialInvoice?.number ? initialInvoice.number : PROVISIONAL_INVOICE_NUMBER,
    // Older records may predate dueDate. Match aging's fallback instead of blocking an unrelated edit.
    dueDate: initialInvoice?.dueDate || initialInvoice?.date || today,
  };
}

/** Modal form for creating or editing a customer invoice or sales receipt and its line-level dimension labels. */
/** The custom rate is a percent above 1 and a fraction from 0 to 1 (how customRateCode reads it):
 *  show it as the percent it charges, and store a typed 1% or less as its fraction. */
// percentShown / percentStored are the shared tax percent helpers (taxCodes.ts)

export default function InvoiceModal({ isOpen, onClose, onSave, customers = [], accounts = [], initialInvoice, receipt = false, saveFailure, onRetrySave, onDismissSaveFailure }: InvoiceModalProps) {
  const t = useArea(salesWords);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  // Ensure we have arrays even if props were passed as null
  // archived contacts aren't offered for new documents; one already on this document stays (I-22)
  const safeCustomers = (Array.isArray(customers) ? customers : []).filter(c => !isArchivedParty(c) || c.id === initialInvoice?.customerId);
  const safeAccounts = Array.isArray(accounts) ? accounts.filter(a => isIncomeAccount(a)) : [];
  const defaults = useDocumentDefaults(initialInvoice?.id, isOpen, safeAccounts);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceCurrency = currentWorkspace?.currency || openBooksCurrency();
  const invoiceCustomFields = (currentWorkspace?.customFields || []) as CustomFieldDef[];
  const inventoryItems = useLedgerStore(s => s.inventory || []);
  const { loading: inventoryLoading } = useLedgerCollections('inventory', 'invoices'); const inventoryCapped = useLedgerStore(s => Boolean(s.truncatedCollections?.inventory));
  const pastInvoices = useLedgerStore(s => s.invoices);
  const usualNodes = useLedgerStore(s => s.dimensionNodes || []);
  // KBD-2: customers invoiced most (and most recently) first
  const rankedCustomers = useMemo(() => {
    const today = todayKey();
    const uses: Uses = new Map();
    for (const inv of pastInvoices || []) if (inv.status !== 'void') addUse(uses, inv.customerId, inv.date, today);
    return rankBest(safeCustomers, { idOf: c => c.id, nameOf: c => c.name || '', uses });
  }, [pastInvoices, safeCustomers]);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  // a sale receipt goes into a bank account or Undeposited Funds (then "Make deposit" takes it to the bank)
  const chartAccounts = useLedgerStore(s => s.accounts);
  const paidIntoChoices = useMemo(() => (chartAccounts || []).filter(a => !a.isArchived && (resolveAccountRole(a) === 'cash' || isUndepositedFundsAccount(a))), [chartAccounts]);
  const [receiptAccountId, setReceiptAccountId] = useState('');
  const [receiptMethod, setReceiptMethod] = useState('card');
  const paidIntoId = receiptAccountId || (paidIntoChoices.find(isUndepositedFundsAccount) || paidIntoChoices[0])?.id || '';

  const [invoice, setInvoice] = useState<Partial<Invoice>>(() => createInvoiceFormState(initialInvoice));
  const invoiceCustomValues = ((invoice.metadata as Record<string, unknown> | undefined)?.customFields || {}) as Record<string, unknown>;

  const [items, setItems] = useState<InvoiceEditorLine[]>([
    { id: crypto.randomUUID(), description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: '' }
  ]);

  const taxRates = useLedgerStore(s => s.taxRates || []);
  const salesCodes = useMemo(() => taxRates.filter(r => r.type === 'Sales' && r.appliesTo !== 'purchases').map(taxCodeFromRate), [taxRates]);

  // "Other rate…" stays chosen while its rate is still 0 (it used to snap back to "No tax" at once)
  const [customTax, setCustomTax] = useState(false);
  const [filledFrom, setFilledFrom] = useState<Partial<Invoice> | undefined>(undefined);
  // whether the terms came from a customer (not chosen by hand), so picking another customer with no
  // usual terms puts the default back instead of keeping the previous customer's (CC-11)
  const [termsInherited, setTermsInherited] = useState(false);
  // a due date typed by hand is kept when the customer changes to one with no usual terms
  const [dueDateEdited, setDueDateEdited] = useState(false);
  // the rate fills itself in for another currency until the person types one (BA-06, I-23)
  const [rateTyped, setRateTyped] = useState(false);
  // EU-I3: a draft from the free maker was already shown in the maker's own preview before the person
  // pressed Save; the form does not show the same lines a second time in a review card.
  const fromFreeMaker = initialInvoice?.metadata?.source === 'free-invoice-maker';
  if (isOpen && initialInvoice && initialInvoice !== filledFrom) {
    // Copy a changed pre-filled invoice once per opening (adjusting state during render).
    setFilledFrom(initialInvoice);
    setCustomTax(false);
    // Replace an existing invoice without leaking the previous record's optional fields.
    // A new invoice opened for a chosen customer (e.g. from its row) starts with that customer's usual
    // terms, as picking the customer in the form does (I-23, CC-11: its own, its group's, its last);
    // terms the caller set, and every existing invoice, are kept as they are.
    // a free-maker draft carries the due date already printed on it: the customer's terms don't move it
    const preset = !initialInvoice.id && initialInvoice.customerId && !initialInvoice.paymentTerms && !fromFreeMaker
      ? termsForCustomer(safeCustomers.find(c => c.id === initialInvoice.customerId) as { id: string; paymentTerms?: string; groupId?: string } | undefined,
        pastInvoices, useAuthStore.getState().getCurrentWorkspace()?.customerGroups)
      : null;
    const hints = !initialInvoice.id ? documentDefaultsOf(safeCustomers.find(c => c.id === initialInvoice.customerId)) : {};
    const taxGiven = Object.hasOwn(initialInvoice, 'taxCodeId') || Object.hasOwn(initialInvoice, 'taxRate');
    // a tax choice the caller made (including "no tax") is kept when the customer is picked again
    if (taxGiven && !initialInvoice.id) defaults.markTax();
    const defaultTax = !taxGiven && salesCodes.some(c => c.id === hints.taxCodeId) ? { taxCodeId: hints.taxCodeId } : {};
    setTermsInherited(Boolean(preset));
    setDueDateEdited(false);
    setRateTyped(false);
    setInvoice(prev => (initialInvoice.id ? createInvoiceFormState(initialInvoice) : {
      ...prev, ...NO_CURRENCY, ...defaultTax, ...initialInvoice,
      ...(preset ? { paymentTerms: preset, dueDate: calculateDueDate(initialInvoice.date || prev.date || '', preset) } : {}),
    }));
    if (initialInvoice.items && initialInvoice.items.length > 0) {
      setItems(initialInvoice.items.map(line => defaults.fill(line, hints)));
    } else if (!initialInvoice.id) {
      setItems(prev => prev.map(line => defaults.fill(line, hints)));
    }
  }

  const editingExisting = Boolean(initialInvoice?.id);
  // Step 9: a new invoice fills the customer's usual Location from their invoices, unless the
  // customer has a Location default of their own (that one wins, as before).
  const autoLocations = useRef<Record<string, string>>({});
  const customerDefaultLocation = documentDefaultsOf(safeCustomers.find(c => c.id === invoice.customerId)).dimensions?.location;
  const usualLocation = !editingExisting && invoice.customerId && !customerDefaultLocation
    ? usualLocationFor(pastInvoices || [], invoice.customerId, usualNodes) : undefined;
  // the new customer's saved Location default replaces a Location this form filled from the books
  const autoLocation = usualLocation ?? customerDefaultLocation;
  const itemCount = items.length;
  // Changing the customer updates a Location this form filled itself; a value the person or a
  // document brought stays, and a Location the person cleared is not filled again.
  useEffect(() => {
    if (!isOpen || editingExisting) return;
    setItems(prev => {
      let changed = false;
      const next = prev.map(line => {
        const current = lineLocationValue(line);
        const wasAuto = autoLocations.current[line.id];
        if (!current) {
          if (wasAuto) { delete autoLocations.current[line.id]; return line; }
          if (!autoLocation) return line;
          autoLocations.current[line.id] = autoLocation;
          changed = true;
          return withLineLocation(line, autoLocation) as InvoiceEditorLine;
        }
        if (current !== wasAuto) return line;
        if (!autoLocation) {
          delete autoLocations.current[line.id];
          changed = true;
          return withLineLocation(line, undefined) as InvoiceEditorLine;
        }
        autoLocations.current[line.id] = autoLocation;
        if (current === autoLocation) return line;
        changed = true;
        return withLineLocation(line, autoLocation) as InvoiceEditorLine;
      });
      return changed ? next : prev;
    });
  }, [isOpen, editingExisting, autoLocation, itemCount]);
  // EU-I3: an invoice written (and perhaps already printed) on the free maker keeps its number
  const keepsOwnNumber = Boolean(initialInvoice?.number && initialInvoice?.metadata?.source === 'free-invoice-maker');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // an edited invoice keeps its memo, terms and email text (they were saved in metadata)
  const savedText = (key: string) => {
    const v = (initialInvoice?.metadata as Record<string, unknown> | undefined)?.[key];
    return typeof v === 'string' ? v : '';
  };
  // a new invoice starts with the business's default note; an edited one keeps exactly what was saved
  const [memo, setMemo] = useState(() => savedText('memo') || (initialInvoice?.id ? '' : (currentWorkspace as { defaultNotes?: string } | undefined)?.defaultNotes ?? ''));
  const [terms, setTerms] = useState(() => savedText('terms'));
  const [emailSubject, setEmailSubject] = useState(() => savedText('emailSubject'));
  const [emailBody] = useState(() => savedText('emailBody'));
  const formRef = useRef<HTMLFormElement>(null);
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
  const [isSubmitting, setIsSubmitting] = useState(false); const lastStatus = useRef<Invoice['status']>('pending'); // EG-5: the status a credit-limit override resends
  // Step 9: one invoice is saved once — a second press while a save is running does nothing.
  const submitLock = useRef(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const total = items.reduce((sum, item) => sum + item.amountCents, 0);
  // Tax: a saved tax code (Settings → Tax), or a custom rate typed here (older invoices)
  const taxChoice = invoice.taxCodeId || (customTax || Number(invoice.taxRate) > 0 ? 'custom' : '');
  const taxCode = taxChoice === 'custom' ? customRateCode(Number(invoice.taxRate) || 0, invoice.metadata?.customTaxParts as TaxJurisdictionPart[] | undefined) : salesCodes.find(c => c.id === taxChoice) || null;
  const pricesIncludeTax = invoice.pricesIncludeTax ?? (invoice.taxVersion === 2 ? false : Boolean(invoice.taxInclusive));
  const taxRounding = useAuthStore(s => s.getCurrentWorkspace()?.taxRounding) || 'half_up';
  const paymentTermDays = useAuthStore(s => s.getCurrentWorkspace()?.paymentTermDays); // CC-08
  const customerGroups = useAuthStore(s => s.getCurrentWorkspace()?.customerGroups); // CC-11: a group's default terms
  const totals = documentTotals(total, invoice.discountCents || 0, taxCode, pricesIncludeTax, taxRounding);
  const depositCents = depositAppliedCents({ amountCents: totals.amountCents, depositCents: invoice.depositCents });
  const currency = invoice.currency || workspaceCurrency;
  const currencyText = useArea(currencyDefaultText);
  const currencyParty = safeCustomers.find(c => c.id === invoice.customerId);
  const savedCurrency = initialInvoice?.currency || workspaceCurrency;
  // a line picked from the catalogue keeps the catalogue's price as the currency or the rate changes
  const pricing = { currency, rate: rateMissing(invoice, currency, workspaceCurrency) ? 0 : invoice.exchangeRate ?? 1, date: invoice.date, code: String(invoice.metadata?.priceCode || '') || undefined };
  const catalogue = useCataloguePrices<InvoiceEditorLine>({ items: inventoryItems, customerId: invoice.customerId, home: workspaceCurrency, pricing, document: initialInvoice, isOpen, lines: items, setLines: setItems });
  const setRate = (rate: number | undefined, used: Record<string, unknown> | undefined) =>
    setInvoice(prev => ({ ...prev, exchangeRate: rate ?? 1, metadata: { ...prev.metadata, rateUsed: used } }));
  const starting = useStartingCurrency({
    isOpen, isNew: !editingExisting && !initialInvoice?.currency, party: currencyParty, lines: items, home: workspaceCurrency, current: currency,
    untouched: [...items, ...(initialInvoice?.items || [])].every(i => !i.amountCents && !i.rateCents) && !invoice.discountCents && !invoice.depositCents && !invoice.retainageCents,
    saved: editingExisting ? { currency: savedCurrency, rate: initialInvoice?.exchangeRate ?? 1, used: initialInvoice?.metadata?.rateUsed as Record<string, unknown> | undefined } : undefined,
    onChange: (code, known, kept) => {
      const change = { from: currency, to: code, kept }, keep = {};
      setInvoice(prev => documentInCurrency(prev, change, known));
      setItems(prev => linesInCurrency(prev, change));
      setRateTyped(Boolean(known));
      documentInCurrency(invoice, { ...change, keep }); linesInCurrency(items, { ...change, keep });
      return keep;
    },
  });
  const rateNote = useSuggestedRate({
    currency, homeCurrency: workspaceCurrency, enabled: (!editingExisting || currency !== savedCurrency) && !rateTyped, docs: pastInvoices, date: invoice.date,
    onRate: (rate, from) => setRate(rate, { rate, ...from }), // BM-06: where it came from
  });
  // I-23: a new invoice for a customer can copy the lines of their latest invoice
  const lastForCustomer = !editingExisting && invoice.customerId
    ? latestDocumentFor(pastInvoices, d => d.customerId === invoice.customerId, d => d.items) : null;
  const linesEmpty = items.every(i => !i.description.trim() && !i.amountCents && !i.itemId);
  const repeatLast = () => {
    if (!lastForCustomer?.items) return;
    // the copied amounts are in that invoice's currency
    starting.follow(lastForCustomer.currency || workspaceCurrency);
    setItems(lastForCustomer.items.map(i => ({ ...i, id: crypto.randomUUID() })));
    setInvoice(prev => ({
      ...prev,
      ...(lastForCustomer.taxCodeId ? { taxCodeId: lastForCustomer.taxCodeId } : {}),
      ...(lastForCustomer.pricesIncludeTax !== undefined ? { pricesIncludeTax: lastForCustomer.pricesIncludeTax } : {}),
      ...(lastForCustomer.discountCents ? { discountCents: lastForCustomer.discountCents } : {}),
    }));
    setDirty(true);
  };
  const currencyChoices = useMemo(() => documentCurrencies(workspaceCurrency, currency, [...pastInvoices, ...safeCustomers]), [workspaceCurrency, currency, pastInvoices, safeCustomers]);
  const money = (cents: number) => formatCurrency(cents, currency);

  /** Validates invoice fields, deposits, and receipt cash accounts, normalizes line labels, and submits to `onSave`. */
  const handleAction = async (e: React.FormEvent | null, actionStatus: Invoice['status'], creditLimitOverride?: { reason: string }) => {
    e?.preventDefault();
    if (isSubmitting || submitLock.current) return;
    if (!formRef.current?.reportValidity()) return;
    const badAmount = formRef.current.querySelector<HTMLInputElement>('[data-money-input][aria-invalid="true"]');
    if (badAmount) { badAmount.focus(); return; }
    const customProblem = customFieldRequiredProblem(invoiceCustomFields, 'invoice', invoiceCustomValues);
    if (customProblem) { toast.error(customProblem); return; }
    if (!invoice.customerId) {
      showFieldError('inv-customer', t('invoiceModal.pleaseSelectCustomer'));
      return;
    }
    const zeroQuantityLine = items.findIndex(item => Number(item.quantity) === 0);
    if (zeroQuantityLine >= 0) {
      showFieldError(`inv-item-qty-${zeroQuantityLine}`, t('invoiceModal.quantityMustBeAboveZero'));
      return;
    }
    const negativeQuantityLine = items.findIndex(item => Number(item.quantity) < 0);
    if (negativeQuantityLine >= 0) {
      showFieldError(`inv-item-qty-${negativeQuantityLine}`, t('invoiceModal.negativeQuantityUseCredit'));
      return;
    }
    // APW-04: payment, credit, write-off and reversal records own the paid/partially paid/written-off status.
    // An edit keeps the status it was saved with, and footer actions never change an existing invoice's status.
    const paymentManaged = Boolean(initialInvoice && (
      ['paid', 'partially_paid', 'written_off'].includes(String(initialInvoice.status))
      || Number(initialInvoice.writtenOffCents) > 0
    ));
    const actionToSave = editingExisting
      ? (paymentManaged ? String(initialInvoice!.status) : String(invoice.status || initialInvoice!.status)) as Invoice['status']
      : actionStatus;
    if (mustAskForRate({ document: invoice, currency, home: workspaceCurrency, savingAs: actionToSave, saved: initialInvoice })) {
      showFieldError('inv-exchange-rate', currencyText('rateNeeded', { currency, home: workspaceCurrency }));
      return;
    }
    if ((invoice.depositCents || 0) > totals.amountCents) {
      showFieldError('inv-deposit', t('invoiceModal.depositCantBeMoreThan'));
      return;
    }
    const postingStatus = !['draft', 'rejected', 'void', 'cancelled'].includes(String(actionToSave));
    const meaningfulLine = items.some(item => Boolean(item.description.trim() || item.itemId || Number(item.rateCents) !== 0 || Number(item.amountCents) !== 0));
    if (postingStatus && !meaningfulLine) {
      showFieldError('inv-item-desc-0', t('invoiceModal.addLineBeforePosting'));
      return;
    }
    if (receipt && !paidIntoId) {
      showFieldError('inv-paid-into', t('invoiceModal.addBankAccountUndepositedFunds'));
      return;
    }

    submitLock.current = true;
    setIsSubmitting(true); lastStatus.current = actionToSave; reportCreditLimitRefusal(null);
    try {
      // Reserve the real number only when the form is saved or issued; an abandoned form uses none.
      let number = invoice.number;
      if (!editingExisting && !keepsOwnNumber && isProvisionalInvoiceNumber(number)) {
        try {
          number = await nextDocumentNumber(currentWorkspaceId || 'default', 'invoice');
          // Keep the reserved number in the form so a refused save or retry reuses it instead of reserving another.
          setInvoice(prev => ({ ...prev, number }));
          setFieldErrors(({ 'inv-number': _stale, ...rest }) => rest);
        } catch (e) {
          console.error('Failed to fetch next invoice number', e);
          // OPEN-191: say so under the number instead of keeping a made-up one silently. A missing numbering route
          // (404, an older server) must not block a draft; any other failure keeps the provisional number unsaved.
          setFieldErrors(prev => ({ ...prev, 'inv-number': salesWords.t('invoiceModal.nextNumberYourSeriesCould') }));
          if ((e as { status?: unknown }).status !== 404) return false;
        }
      }
      const fullPayload: Partial<Invoice> & { attachmentFiles?: File[] } = {
        ...invoice,
        number,
        status: actionToSave, ...(creditLimitOverride ? { creditLimitOverride } : {}), // EG-5: sent beside the document (postingKit)
        ...(receipt ? { paymentTerms: 'due_on_receipt', dueDate: invoice.date, receiptPayment: { cashAccountId: paidIntoId, method: receiptMethod } as ReceiptPayment } : {}),
        currency,
        // the total owed (after the discount, tax included) and the tax, explicitly (taxCodes.ts)
        amountCents: totals.amountCents,
        lineSumCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxAmountCents: totals.taxCents,
        taxInclusive: true,
        taxVersion: 2,
        pricesIncludeTax,
        taxCodeId: taxCode?.id,
        taxTreatment: taxCode?.treatment,
        taxBreakdown: totals.components,
        // stored the way customRateCode reads it back: a rate of 1% or less as its fraction, so 0.5%
        // reopens as 0.5% and not 50%
        taxRate: taxCode ? percentStored(Math.round(effectiveRate(taxCode.components) * 100000) / 1000) : 0,
        items: items.map(item => {
          const nodesNow = useLedgerStore.getState().dimensionNodes || [];
          // a shop saved under two Location values is stored under the one canonical value (step 9)
          const normalized = normalizeDimensionsMap(canonicalLocationValue(item.dimensions, nodesNow), nodesNow);
          return normalized !== item.dimensions ? { ...item, dimensions: normalized } : item;
        }),
        metadata: {
          ...(invoice.metadata || {}),
          // a draft's catalogue lines still follow the catalogue when it is opened again (useCataloguePrices.ts)
          catalogueLines: actionToSave === 'draft' ? catalogue.forDraft : undefined,
          ...takenAway(initialInvoice?.metadata, { rateUsed: invoice.metadata?.rateUsed, priceCode: invoice.metadata?.priceCode, catalogueLines: actionToSave === 'draft' && catalogue.forDraft }),
          customFields: invoiceCustomValues,
          ...(receipt ? { saleReceipt: true } : {}),
          memo,
          terms,
          emailSubject,
          emailBody,
          ...saleDestinationSnapshot({ status: actionToSave, customerId: invoice.customerId, initial: initialInvoice, customers: safeCustomers }), // #255: where the sale went, kept
        },
        // files picked for a new invoice are kept with it once it has an id (Sales.tsx)
        ...(attachments.length > 0 && !invoice.id ? { attachmentFiles: attachments } : {}),
      };
      await onSave(editingExisting && initialInvoice?.id
        ? editedInvoicePatch(initialInvoice, fullPayload, workspaceCurrency)
        : fullPayload);
      draft.clear();
      setDirty(false); // the invoice is saved: nothing unsaved to protect, and no leave-site prompt after
      return true;
    } catch (err) { console.warn('Invoice not saved (PREV-5: the save said why; the draft stays open):', err); return false; }
    finally { submitLock.current = false; setIsSubmitting(false); }
  };

  const handleSubmit = (e: React.FormEvent) => handleAction(e, invoice.status || 'pending');
  const trimmedNumber = String(invoice.number || '').trim().toLowerCase();
  const numberTaken = Boolean(trimmedNumber) && (pastInvoices || []).some(other => other.id !== initialInvoice?.id && String(other.number || '').trim().toLowerCase() === trimmedNumber);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    const refused = picked.map(f => attachmentProblem(f)).filter(Boolean);
    if (refused.length) toast.error(refused.join('; '));
    setAttachments(prev => [...prev, ...picked.filter(f => !attachmentProblem(f))]);
  };

  // I-07: closing with unsaved edits asks first
  const [dirty, setDirty] = useState(false);
  // F-9/P2-63: refresh, back and closing the tab ask here; armed only for an open form with edits (Gitar #1033)
  useUnsavedChangesGuard(dirty, t('invoiceModal.youHaveUnsavedChangesInvoice'), isOpen);
  // EU-B3: the open form is kept in this browser until it is saved or discarded (files are not kept)
  const draftValue = { invoice, items, memo, terms, currencyPicked: starting.picked, catalogueLines: catalogue.followed };
  const restoreDraft = (kept: typeof draftValue) => {
    // a new invoice keeps the number it was just given; the kept one may have been used since
    setInvoice(prev => ({ ...kept.invoice, ...(prev.id ? {} : { number: prev.number }) }));
    setCustomTax(!kept.invoice.taxCodeId && Number(kept.invoice.taxRate) > 0);
    setItems(kept.items); setMemo(kept.memo); setTerms(kept.terms); setDirty(true);
    // the rate typed and the currency chosen before stay the person's own (a draft from before this was kept: chosen)
    const typed = rateWasTyped(kept.invoice);
    setRateTyped(typed); catalogue.restored(kept.catalogueLines);
    starting.restored(kept.invoice.currency || workspaceCurrency, kept.currencyPicked ?? true,
      typed ? { rate: kept.invoice.exchangeRate ?? 1, used: kept.invoice.metadata?.rateUsed as Record<string, unknown> } : undefined);
  };
  const draft = useFormDraft({
    form: receipt ? 'sale-receipt' : 'invoice', workspaceId: currentWorkspaceId,
    documentId: initialInvoice?.id, open: isOpen, dirty, value: draftValue, restore: restoreDraft,
    valid: (v: unknown): v is typeof draftValue => typeof v === 'object' && v !== null && typeof (v as { invoice?: unknown }).invoice === 'object' && (v as { invoice?: unknown }).invoice !== null && Array.isArray((v as { items?: unknown }).items),
  });
  const requestClose = () => {
    if (isSubmitting) return;
    if (!dirty || safeConfirm(t('invoiceModal.discardYourChangesInvoice'))) { draft.clear(); setDirty(false); onClose(); }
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
        <div data-print-hide className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
          <div>
            <h2 id={titleId} className="text-2xl font-black text-[var(--text)] tracking-tight">{receipt ? t('invoiceModal.newSaleReceipt') : editingExisting ? t('invoiceModal.editInvoice', { number: invoice.number || '' }).trim() : t('invoiceModal.newInvoice')}</h2>
            <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest">{t('invoiceModal.salesReceivables')}</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => printElementById('invoice-form-sheet')} className="btn-quiet btn-icon rounded-full text-[var(--faint)]" title={t('invoiceModal.printInvoice')} aria-label={t('invoiceModal.printInvoice')}>
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
            </button>
            <button title={t('customerTaxCertificatesButton.close')} aria-label={t('customerTaxCertificatesButton.close')} onClick={requestClose} disabled={isSubmitting} aria-busy={isSubmitting} className="btn-quiet btn-icon rounded-full text-[var(--faint)] disabled:opacity-50"><X size={24} /></button>
          </div>
        </div>

        {draft.banner}
        <div role="region" aria-labelledby={titleId} tabIndex={0} aria-busy={isSubmitting} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <form id="invoice-form-sheet" data-print-root ref={formRef} onSubmit={handleSubmit} onInvalid={e => {
          const field = e.target as unknown as HTMLInputElement;
          if (field.id) setFieldErrors(prev => ({ ...prev, [field.id]: field.validationMessage }));
        }} onChange={e => {
          setDirty(true);
          const field = e.target as unknown as HTMLInputElement;
          if (field.id) setFieldErrors(prev => ({ ...prev, [field.id]: '' }));
        }} className="p-4 md:p-8 space-y-5 md:space-y-8">
          {/* D-71: on a phone the two dates share a row, so a whole invoice (customer, dates, a line, total, save) fits one screen */}
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:gap-4">
            <div className="space-y-2 col-span-full md:col-span-1">
              <label htmlFor="inv-customer" className="micro-label">{t('invoiceModal.customer')}</label>
              <div className="relative">
                <input id="inv-customer" aria-invalid={Boolean(fieldErrors["inv-customer"])} aria-describedby={fieldErrors["inv-customer"] ? 'inv-customer-error' : undefined}
                  required
                  list="invoice-customer-list"
                  // a cleared field stays empty: the placeholder id of a not-yet-saved customer is never shown
                  value={invoice.customerName ?? invoice.customerId ?? ''}
                  onChange={(e) => {
                    // the existing customer the typed name means (exact first; a capitals/spaces match only when it is the only one)
                    const cust = matchPartyByName(safeCustomers, e.target.value, [initialInvoice?.customerId]).party;
                    // a new invoice takes the customer's usual terms, and the due date follows (I-23)
                    const terms = !editingExisting ? termsForCustomer(cust as { id: string; paymentTerms?: string; groupId?: string } | undefined, pastInvoices, customerGroups) : null;
                    const termsChange = terms
                      ? { paymentTerms: terms, dueDate: calculateDueDate(invoice.date || '', terms) }
                      // the previous customer's terms do not carry over to one with none; terms chosen by hand stay
                      : !editingExisting && termsInherited ? { paymentTerms: undefined, ...(dueDateEdited ? {} : { dueDate: invoice.date || '' }) } : {};
                    if (!editingExisting) setTermsInherited(Boolean(terms));
                    if (terms) setDueDateEdited(false);
                    const hints = documentDefaultsOf(cust);
                    if (!editingExisting && cust) setItems(prev => prev.map(line => defaults.fill(line, hints)));
                    const defaultTax = defaults.taxAvailable() && !invoice.taxCodeId && !invoice.taxRate && salesCodes.some(c => c.id === hints.taxCodeId) ? { taxCodeId: hints.taxCodeId } : {};
                    setInvoice({ ...invoice, ...defaultTax, customerId: cust ? cust.id : `new-${crypto.randomUUID()}`, customerName: e.target.value, ...termsChange });
                    // a new invoice starts in the customer's currency (Y-22); an existing one keeps its own
                    starting.partyChanged(cust);
                  }}
                  placeholder={t('invoiceModal.typeSelectCustomer')}
                  className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
                />{fieldError("inv-customer")}
                <datalist id="invoice-customer-list">
                  {rankedCustomers.map(c => <option key={c.id} value={c.name} />)}
                </datalist>
              </div>
            </div>
            <div className="space-y-2 min-w-0">
              <label htmlFor="inv-date" className="micro-label">{t('invoiceModal.invoiceDate')}</label>
              <input id="inv-date" aria-invalid={Boolean(fieldErrors["inv-date"])} aria-describedby={fieldErrors["inv-date"] ? 'inv-date-error' : undefined}
                type="date"
                required
                value={invoice.date}
                onChange={(e) => {
                  // The due date follows the date only with fixed terms, or on a new invoice whose due date nobody touched.
                  // A saved invoice without stored terms keeps its due date (defaults never change a saved document).
                  const fixed = isFixedTerm(invoice.paymentTerms);
                  const follows = fixed || (!editingExisting && !dueDateEdited);
                  const recalc = follows && e.target.value
                    ? { dueDate: calculateDueDate(e.target.value, isFixedTerm(invoice.paymentTerms) ? invoice.paymentTerms : 'due_on_receipt') }
                    : null;
                  if (recalc) setDueDateEdited(false); // the due date follows the terms again
                  setInvoice({ ...invoice, date: e.target.value, ...recalc });
                }}
                className="input-field w-full min-w-0 px-3 md:px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
              />{fieldError("inv-date")}
            </div>
            <div className="space-y-2 min-w-0">
              <label htmlFor="inv-due-date" className="micro-label">{t('invoiceModal.dueDate')}</label>
              <input id="inv-due-date" aria-invalid={Boolean(fieldErrors["inv-due-date"])} aria-describedby={fieldErrors["inv-due-date"] ? 'inv-due-date-error' : undefined}
                type="date"
                required
                value={invoice.dueDate}
                onChange={(e) => { setDueDateEdited(true); setInvoice({ ...invoice, dueDate: e.target.value }); }}
                className="input-field w-full min-w-0 px-3 md:px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
              />{fieldError("inv-due-date")}
            </div>
          </div>

          <div className="space-y-4">
            <OfferCodeField asked={{ customerId: invoice.customerId, currency, home: workspaceCurrency, date: invoice.date, code: pricing.code }}
              onChange={priceCode => setInvoice(prev => ({ ...prev, metadata: { ...prev.metadata, priceCode: priceCode || undefined } }))} />
            <DocumentLineEditor
              side="invoice"
              workspaceCurrency={workspaceCurrency}
              exchangeRate={pricing.rate}
              onItemsPriced={catalogue.picked}
              priceCode={pricing.code}
              priceListOf={line => catalogue.listOf(line as InvoiceEditorLine)}
              lines={items}
              onChange={setItems}
              createLine={() => defaults.fill({ id: crypto.randomUUID(), description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: '' }, !editingExisting ? documentDefaultsOf(safeCustomers.find(c => c.id === invoice.customerId)) : {})}
              fillDefaults={defaults.fill}
              onFieldEdit={(lineId, field) => { if (field === 'price') catalogue.typed(lineId); else defaults.mark(lineId, field); }}
              accounts={safeAccounts}
              currency={currency}
              date={invoice.date || ''}
              inventoryItems={inventoryItems}
              fieldErrors={fieldErrors}
              customerId={invoice.customerId}
              taxCodeIds={salesCodes.map(code => code.id)}
              onTaxCodeFill={taxCodeId => { if (defaults.taxAvailable()) setInvoice(prev => prev.taxCodeId || prev.taxRate ? prev : { ...prev, taxCodeId, taxRate: 0 }); }}
              repeatAction={lastForCustomer && linesEmpty ? (
                <button type="button" onClick={repeatLast}
                  className="btn-tonal ms-auto me-2">
                  {t(lastForCustomer.items?.length === 1 ? 'invoiceModal.sameAsLastTime1' : 'invoiceModal.sameAsLastTimeLines', { number: lastForCustomer.number || t('invoiceModal.lastInvoice'), count: lastForCustomer.items?.length ?? '' })}
                </button>
              ) : undefined}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
                <label htmlFor="inv-tax-code" className="micro-label">{t('invoiceModal.tax')}</label>
                <select id="inv-tax-code" aria-invalid={Boolean(fieldErrors["inv-tax-code"])} aria-describedby={fieldErrors["inv-tax-code"] ? 'inv-tax-code-error' : undefined}
                  value={taxChoice}
                  onChange={(e) => { defaults.markTax(); setCustomTax(e.target.value === 'custom'); setInvoice({ ...invoice, taxCodeId: e.target.value === 'custom' || e.target.value === '' ? undefined : e.target.value, taxRate: e.target.value === 'custom' ? (invoice.taxRate || 0) : 0, metadata: { ...invoice.metadata, customTaxParts: undefined, customTaxSource: undefined } }); }}
                  className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
                >
                  <option value="">{t('invoiceModal.noTax')}</option>
                  {salesCodes.map(c => <option key={c.id} value={c.id}>{c.name}{c.treatment !== 'standard' ? ` (${TAX_TREATMENTS[c.treatment]})` : ''}</option>)}
                  <option value="custom">{t('invoiceModal.otherRate')}</option>
                </select>{fieldError("inv-tax-code")}
                {salesCodes.length === 0 && <p className="text-xs text-[var(--muted)]">{t('invoiceModal.noSalesTaxRatesSet')}</p>}
                {/* C-46: what the saved documents suggest for this customer and item — the person accepts. */}
                <TaxCodeSuggestionPanel contactId={invoice.customerId} itemId={items[0]?.itemId} currentTaxCodeId={invoice.taxCodeId} codes={salesCodes}
                  onAccept={id => { defaults.markTax(); setCustomTax(false); setInvoice({ ...invoice, taxCodeId: id, taxRate: 0, metadata: { ...invoice.metadata, customTaxParts: undefined, customTaxSource: undefined } }); }} />
                {taxChoice === 'custom' && (
                  <input id="inv-custom-tax-rate" aria-invalid={Boolean(fieldErrors['inv-custom-tax-rate'])} aria-describedby={fieldErrors['inv-custom-tax-rate'] ? 'inv-custom-tax-rate-error' : undefined}
                    aria-label={t('invoiceModal.taxRate')}
                    type="number" step="0.001" min="0" max="100" value={percentShown(invoice.taxRate)}
                    onChange={(e) => setInvoice({ ...invoice, taxRate: percentStored(Number.parseFloat(e.target.value || '0')), metadata: { ...invoice.metadata, customTaxParts: undefined, customTaxSource: undefined } })}
                    className="input-field w-full min-h-11 px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl outline-none font-mono"
                  />
                )}
                {fieldError('inv-custom-tax-rate')}
                <ConsigneeInvoiceWarning customerId={invoice.customerId} lines={items} customers={safeCustomers} />
                <TaxExemptionNotice customer={safeCustomers.find(c => c.id === invoice.customerId)} date={invoice.date || ''} charging={totals.taxCents > 0} onNoTax={() => { defaults.markTax(); setCustomTax(false); setInvoice({ ...invoice, taxCodeId: salesCodes.find(c => c.treatment === 'exempt')?.id, taxRate: 0, metadata: { ...invoice.metadata, customTaxParts: undefined, customTaxSource: undefined } }); }} lineLabels={items[0]?.dimensions} lineCategories={items.filter(i => i.itemId || i.description.trim() || i.amountCents).map(i => lineTaxCategory(i, inventoryItems, !inventoryLoading && !inventoryCapped))} currentRate={taxCode ? effectiveRate(taxCode.components) : 0} currentTreatment={taxCode?.treatment} salesTreatments={salesCodes.map(c => c.treatment)} onUseRate={(rate, treatment, parts, source) => { defaults.markTax(); const choice = taxChoiceFor(rate, salesCodes, effectiveRate, treatment, parts); const custom = !choice.taxCodeId && Number(choice.taxRate) > 0; setCustomTax(custom); setInvoice({ ...invoice, taxCodeId: choice.taxCodeId, taxRate: choice.taxRate, metadata: { ...invoice.metadata, customTaxParts: parts?.length ? parts : undefined, customTaxSource: source || undefined } }); }} allocation={{ netCents: totals.netCents, taxCents: totals.taxCents, currency, exchangeRate: invoice.exchangeRate, value: String(invoice.metadata?.ilAllocationNumber || ''), onChange: v => setInvoice({ ...invoice, metadata: { ...invoice.metadata, ilAllocationNumber: v || undefined } }) }} />
            </div>
            <div className="space-y-2 flex flex-col justify-end pb-3">
              <label htmlFor="inv-tax-inclusive" className="flex items-center gap-2 cursor-pointer">
                <input id="inv-tax-inclusive" aria-invalid={Boolean(fieldErrors["inv-tax-inclusive"])} aria-describedby={fieldErrors["inv-tax-inclusive"] ? 'inv-tax-inclusive-error' : undefined} type="checkbox" checked={pricesIncludeTax} onChange={e => setInvoice({ ...invoice, pricesIncludeTax: e.target.checked })} className="w-5 h-5 rounded border-[var(--line)] text-[var(--text)] focus:ring-[var(--line)]" />{fieldError("inv-tax-inclusive")}
                <span className="text-sm font-bold text-[var(--text)]">{t('invoiceModal.pricesIncludeTax')}</span>
              </label>
            </div>
          </div>

          <CustomFieldInputs definitions={invoiceCustomFields} entityType="invoice" values={invoiceCustomValues} onChange={values => setInvoice(prev => ({ ...prev, metadata: { ...prev.metadata, customFields: values } }))} />
          <InvoiceMoreOptionsSection
            initialId={initialInvoice?.id}
            invoice={invoice}
            setInvoice={setInvoice}
            workspaceCurrency={workspaceCurrency}
            currency={currency}
            currencyChoices={currencyChoices}
            onCurrencyPicked={starting.pick}
            rateShown={rateMissing(invoice, currency, workspaceCurrency) ? undefined : invoice.exchangeRate ?? 1}
            onRate={rate => {
              const used = rate ? { rate, date: invoice.date || getLocalDateISO(), source: 'typed' } : undefined;
              setRateTyped(true); starting.rememberRate(rate ? { rate, used } : undefined);
              setRate(rate, used);
            }}
            currencyNote={!editingExisting && <CurrencyDefaultNote current={currency} home={workspaceCurrency} start={starting.start} labels={starting.labels}
              party={currencyParty ? { id: currencyParty.id, name: currencyParty.name, collection: 'customers' } : null} />}
            paymentTermDays={paymentTermDays}
            setTermsInherited={setTermsInherited}
            setDueDateEdited={setDueDateEdited}
            rateNote={currency === workspaceCurrency ? null : `${rateNote ? `${rateNote}. ` : ''}${currencyText('rateIsEstimate')}`}
            memo={memo}
            setMemo={setMemo}
            terms={terms}
            setTerms={setTerms}
            emailSubject={emailSubject}
            setEmailSubject={setEmailSubject}
            isGuest={isGuest}
            attachments={attachments}
            setAttachments={setAttachments}
            handleFileUpload={handleFileUpload}
            fieldErrors={fieldErrors}
            fieldError={fieldError}
          />
          {/* Step 9: number, date, terms, lines and total in one place; it saves nothing by itself. */}
          {!fromFreeMaker && <InvoiceReviewCard
            invoice={invoice}
            lines={items}
            customerName={invoice.customerName || safeCustomers.find(c => c.id === invoice.customerId)?.name || ''}
            totalCents={totals.amountCents}
            paymentTermDays={paymentTermDays}
            numberTaken={numberTaken}
            money={money}
          />}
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
        <div className="px-3 md:px-6"><CreditLimitRefusalPanel busy={isSubmitting} onIssueAnyway={reason => handleAction(null, lastStatus.current, { reason })} /></div>
        <InvoiceModalFooter
          invoice={invoice}
          currentWorkspaceId={currentWorkspaceId}
          totals={totals}
          pricesIncludeTax={pricesIncludeTax}
          taxCode={taxCode}
          depositCents={depositCents}
          money={money}
          setShowPdfPreview={setShowPdfPreview}
          requestClose={requestClose}
          receipt={receipt}
          paidIntoId={paidIntoId}
          setReceiptAccountId={setReceiptAccountId}
          paidIntoChoices={paidIntoChoices}
          receiptMethod={receiptMethod}
          setReceiptMethod={setReceiptMethod}
          isSubmitting={isSubmitting}
          handleAction={handleAction}
          fieldErrors={fieldErrors}
          fieldError={fieldError}
        />
      </motion.div>

      {showPdfPreview && invoice.id && (
        <PdfPreviewModal
          isOpen={showPdfPreview}
          onClose={() => setShowPdfPreview(false)}
          title={t('invoiceModal.invoice2', { number: invoice.number || invoice.id })}
          documentType="invoice"
          documentId={invoice.id}
          workspaceId={currentWorkspaceId || 'default'}
          filename={`invoice_${invoice.number || invoice.id}.pdf`}
        />
      )}
    </div>
  );
}
