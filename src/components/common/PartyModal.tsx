import DocumentDefaultsEditor from './DocumentDefaultsEditor';
import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import { documentDefaultsOf, defaultsMetadata, cleanDocumentDefaults } from '../../lib/documentDefaults';
import { useNativeFormErrors } from '../../hooks/useNativeFormErrors';
import React, { useState } from 'react';
import { DOCUMENT_LANGUAGE_CHOICES, MAX_CONTACT_TERMS } from '../../lib/documentLanguage';
import { taxExemptionOf } from '../../areas/tax/domain/taxExemption';
import { withholdingOf } from '../../areas/tax/domain/tax/withholding';
import { namedRateId, withholdingRatesOf } from '../../areas/purchases/domain/withholdingRates';
import { Plus, Trash2, X } from 'lucide-react';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { normalizeCustomerGroups } from '../../lib/customerGroups';
import { useAuthStore } from '../../stores/useAuthStore';
import { Labelled } from '../ui/Labelled';
import { SaveRetryBanner } from '../ui/SaveRetryBanner';
import type { SaveFailure } from '../../lib/saveRetry';
import { cleanContacts, parseTags, STANDARD_CONTACT_ROLES } from '../../lib/contacts';
import { DELIVERY_METHODS, preferredDelivery } from '../../lib/delivery';
import { RMAS_METADATA_FIELD, WARRANTIES_METADATA_FIELD } from '../../lib/warehouseRecords';
import type { DeliveryMethod } from '../../lib/delivery';
import type { ContactPerson } from '../../lib/contacts';
import { contactsWords } from '../../locales/areas/contacts';
import { shellWords } from '../../locales/areas/shell-words';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { findPartyMatches, parseAliases, proposePartyFromText, type PartyProposal } from '../../areas/crm/domain/partyProposal';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';

/**
 * Add or edit a customer or vendor (one form for both sides): name, email, phone, address, status,
 * the vendor's category, the default currency for new invoices/bills (Y-22), how documents go out
 * on their own (Y-27), tags (Y-24) and the people to deal with (Y-21). On a new contact, empty
 * extras are left out; when editing, clearing one saves it cleared.
 */
export type PartySide = 'customer' | 'vendor';

/** The fields the form shows; a Customer or a Vendor fits. */
export interface PartyFields {
  id?: string;
  name?: string;
  email?: string;
  phone?: string;
  address?: string;
  status?: string;
  category?: string;
  currency?: string;
  /** CC-11: the customer group (customers only) */
  groupId?: string;
  /** How documents go out on their own (Y-27); 'email' is left out of a new contact, it is the default. */
  deliveryMethod?: DeliveryMethod;
  tags?: string[];
  contacts?: ContactPerson[];
  balanceCents?: number;
  taxNumber?: string;
  paymentTerms?: string;
  bankDetails?: { accountName?: string; accountNumber?: string; routingCode?: string };
  /** P-11, P-12: `documentLanguage` and `documentTerms`, the language and their own terms on their documents; T-05 `taxExemption` */
  metadata?: Record<string, unknown>;
}
type Party = PartyFields;

interface PartyModalProps {
  side: PartySide;
  isOpen: boolean;
  /** The contact to edit; none for a new one. */
  initial?: Party | null;
  onClose: () => void;
  onSave: (party: Party) => unknown;
  /** F-8: the last save that failed on the way out, offered again from this form. */
  saveFailure?: SaveFailure | null;
  onRetrySave?: () => void | Promise<unknown>;
  onDismissSaveFailure?: () => void;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { then?: unknown }).then === 'function';
}

function profileMetadata(metadata: Record<string, unknown> | undefined, side: PartySide): Record<string, unknown> {
  if (side !== 'customer' || !metadata) return metadata || {};
  const {
    [WARRANTIES_METADATA_FIELD]: _warranties,
    [RMAS_METADATA_FIELD]: _returnAuthorizations,
    ...editable
  } = metadata;
  return editable;
}

function metadataPatchField<T>(key: string, value: T | null, current?: Record<string, unknown>): Record<string, T | null> {
  if (value !== null) return { [key]: value };
  return Object.hasOwn(current || {}, key) ? { [key]: null } : {};
}

const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', 'JPY', 'CHF'];
const field = 'w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]';
const labelClass = 'block text-xs font-semibold text-[var(--text)] mb-1';

/** PLAN §6: where the customer is for tax (`taxPlace` in their metadata): country, state, city. */
function placeFields(initial?: { metadata?: Record<string, unknown> } | null) {
  const place = initial?.metadata?.taxPlace as { country?: string; state?: string; city?: string } | undefined;
  return { placeCountry: place?.country || '', placeState: place?.state || '', placeCity: place?.city || '' };
}

/** Edit either contact type, announcing validation without changing the saved payload. */
export default function PartyModal({ side, isOpen, initial, onClose, onSave, saveFailure, onRetrySave, onDismissSaveFailure }: PartyModalProps) {
  const t = useArea(contactsWords);
  const tShell = useArea(shellWords);
  const { formRef, showFieldError } = useNativeFormErrors(isOpen, initial);
  const editing = Boolean(initial?.id);
  const [saving, setSaving] = useState(false);
  const workspaceCurrency = useBookCurrency();
  const currencyText = useArea(currencyDefaultText);
  const customerGroups = normalizeCustomerGroups(useAuthStore(s => s.getCurrentWorkspace()?.customerGroups)); // CC-11
  const namedRates = withholdingRatesOf(useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles)); // CA-18
  const savedAliases = Array.isArray(initial?.metadata?.aliases)
    ? (initial!.metadata!.aliases as unknown[]).filter((a): a is string => typeof a === 'string').join(', ') : '';
  const blank = () => ({
    documentDefaults: documentDefaultsOf(initial),
    aliases: savedAliases,
    taxNumber: initial?.taxNumber || '', paymentTerms: initial?.paymentTerms || '',
    bankAccountName: initial?.bankDetails?.accountName || '', bankAccountNumber: initial?.bankDetails?.accountNumber || '',
    bankRoutingCode: initial?.bankDetails?.routingCode || '',
    name: initial?.name || '', email: initial?.email || '', phone: initial?.phone || '', address: initial?.address || '',
    status: (initial?.status === 'inactive' ? 'inactive' : 'active') as 'active' | 'inactive',
    category: initial?.category || 'Standard', currency: initial?.currency || '', groupId: initial?.groupId || '', tags: (initial?.tags || []).join(', '),
    deliveryMethod: preferredDelivery(initial),
    language: typeof initial?.metadata?.documentLanguage === 'string' ? initial.metadata.documentLanguage : '',
    terms: typeof initial?.metadata?.documentTerms === 'string' ? initial.metadata.documentTerms : '',
    exemptNumber: taxExemptionOf(initial)?.number || '', exemptUntil: taxExemptionOf(initial)?.expires || '',
    ...placeFields(initial),
    vatNumber: typeof initial?.metadata?.vatNumber === 'string' ? initial.metadata.vatNumber : '',
    whtRate: withholdingOf(initial) ? String(withholdingOf(initial)!.ratePercent) : '', whtNumber: withholdingOf(initial)?.number || '', whtUntil: withholdingOf(initial)?.expires || '', whtNamed: namedRateId(initial),
    // each row keeps a key of its own while it is edited (cleanContacts drops it on save)
    contacts: (initial?.contacts || []).map(p => ({ ...p, rowKey: crypto.randomUUID() })) as Array<ContactPerson & { rowKey: string }>,
  });
  const [form, setForm] = useState(blank);
  const [sourceText, setSourceText] = useState('');
  const [proposal, setProposal] = useState<PartyProposal | null>(null);
  const [proposalQuestion, setProposalQuestion] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<Array<{ id: string; name: string }>>([]);
  const [checkNotice, setCheckNotice] = useState('');
  // the duplicate check reads this side's contact list, so request it; while loading, "not yet known" is not "no matches"
  const { loading: partiesLoading } = useLedgerCollections(side === 'customer' ? 'customers' : 'vendors');
  const [loadedFor, setLoadedFor] = useState<Party | null | undefined>(initial);
  if (initial !== loadedFor) {
    // another contact opened in the same form: start from its values
    setLoadedFor(initial);
    setForm(blank());
    setProposal(null);
    setProposalQuestion(null);
    setDuplicates([]);
    setCheckNotice('');
  }
  // Step 7: propose the customer's details from the text of an invoice, order or email. Empty fields only.
  const proposeDetails = () => {
    const p = proposePartyFromText(sourceText, side);
    setProposal(p);
    const next = { ...form };
    if (!form.name.trim() && p.name) next.name = p.name;
    if (!form.email.trim() && p.email) next.email = p.email;
    if (!form.phone.trim() && p.phone) next.phone = p.phone;
    if (!form.address.trim() && p.address) next.address = p.address;
    if (!form.aliases.trim() && p.aliases.length) next.aliases = p.aliases.join(', ');
    if (side === 'customer') {
      if (!form.vatNumber.trim() && p.taxNumber) next.vatNumber = p.taxNumber;
    } else {
      if (!form.taxNumber.trim() && p.taxNumber) next.taxNumber = p.taxNumber;
      if (!form.paymentTerms.trim() && p.paymentTerms) next.paymentTerms = p.paymentTerms;
      if (!form.bankAccountName.trim() && p.bankDetails?.accountName) next.bankAccountName = p.bankDetails.accountName;
      if (!form.bankAccountNumber.trim() && p.bankDetails?.accountNumber) next.bankAccountNumber = p.bankDetails.accountNumber;
      if (!form.bankRoutingCode.trim() && p.bankDetails?.routingCode) next.bankRoutingCode = p.bankDetails.routingCode;
    }
    setForm(next);
    setProposalQuestion(p.name ? null : t(side === 'customer' ? 'partyModal.noCustomerNameInText' : 'partyModal.noVendorNameInText'));
  };
  const set = (fields: Partial<ReturnType<typeof blank>>) => setForm(f => ({ ...f, ...fields }));
  const setPerson = (i: number, fields: Partial<ContactPerson>) => set({ contacts: form.contacts.map((p, n) => (n === i ? { ...p, ...fields } : p)) });

  const comparable = (state: ReturnType<typeof blank>) => JSON.stringify({
    ...state,
    contacts: state.contacts.map(({ rowKey: _k, ...rest }) => rest),
  });
  const dirty = isOpen && comparable(form) !== comparable(blank());
  const discardAndClose = () => {
    setForm(blank());
    onClose();
  };
  const guardedClose = useGuardedClose(dirty && !saving, side, discardAndClose, isOpen);
  const { dialogProps, titleId } = useDialog(guardedClose, isOpen);
  if (!isOpen) return null;

  const saveParty = (skipDuplicateCheck = false) => {
    // "required" lets a name of only spaces through; spaces around an email would break sending
    if (!form.name.trim()) { showFieldError('partyName', t('partyModal.enterNameNotJustSpaces')); return; }
    const party: Party = { name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim(), status: form.status };
    if (side === 'vendor') party.category = form.category.trim() || 'Standard';
    if (!editing) party.balanceCents = 0;
    const tags = parseTags(form.tags);
    const contacts = cleanContacts(form.contacts);
    const address = form.address.trim();
    if (address || (editing && initial?.address)) party.address = address;
    if (form.currency || (editing && initial?.currency)) party.currency = form.currency;
    // CC-11: written when chosen, or cleared ('') when a customer leaves its group
    if (side === 'customer' && (form.groupId || (editing && initial?.groupId))) party.groupId = form.groupId;
    // Email is what happened before anyone could choose, so it is only written when it was set before
    if (form.deliveryMethod !== 'email' || (editing && initial?.deliveryMethod)) party.deliveryMethod = form.deliveryMethod;
    if (tags.length || (editing && initial?.tags?.length)) party.tags = tags;
    const taxPlace = form.placeCountry.trim() ? { country: form.placeCountry.trim().toUpperCase(), ...(form.placeState.trim() ? { state: form.placeState.trim().toUpperCase() } : {}), ...(form.placeCity.trim() ? { city: form.placeCity.trim() } : {}) } : null;
    const whtRate = form.whtRate.trim() === '' ? Number.NaN : Number(form.whtRate);
    const withholding = Number.isFinite(whtRate) && whtRate >= 0 && whtRate <= 100 ? { ratePercent: whtRate, ...(form.whtNumber.trim() ? { number: form.whtNumber.trim() } : {}), ...(form.whtUntil ? { expires: form.whtUntil } : {}) } : null;
    const exemption = form.exemptNumber.trim() ? { number: form.exemptNumber.trim(), ...(form.exemptUntil ? { expires: form.exemptUntil } : {}) } : null;
    if (form.language || form.terms.trim() || exemption || taxPlace || withholding || form.whtNamed || form.vatNumber.trim() || initial?.metadata?.vatNumber || initial?.metadata?.withholding || initial?.metadata?.withholdingRate || initial?.metadata?.documentLanguage || initial?.metadata?.documentTerms || initial?.metadata?.taxExemption || initial?.metadata?.taxPlace) {
      // Explicit null markers clear prior profile values; customer.update converts them to metadata deletes.
      const {
        documentLanguage: _l, documentTerms: _t, taxExemption: _x, taxPlace: _p, withholding: _w, withholdingRate: _n, vatNumber: _v,
        ...rest
      } = profileMetadata(initial?.metadata, side);
      party.metadata = {
        ...rest,
        ...metadataPatchField('documentLanguage', form.language || null, initial?.metadata),
        ...metadataPatchField('documentTerms', form.terms.trim() || null, initial?.metadata),
        ...metadataPatchField('taxExemption', exemption, initial?.metadata),
        ...metadataPatchField('taxPlace', taxPlace, initial?.metadata),
        ...metadataPatchField('withholding', withholding, initial?.metadata),
        ...metadataPatchField('withholdingRate', form.whtNamed || null, initial?.metadata),
        ...metadataPatchField('vatNumber', form.vatNumber.trim() || null, initial?.metadata),
      };
    }
    const savedDefaults = cleanDocumentDefaults(form.documentDefaults);
    const hadSavedDefaults = Object.hasOwn(initial?.metadata || {}, 'documentDefaults');
    if (Object.keys(savedDefaults).length || hadSavedDefaults) {
      const metadata = defaultsMetadata(profileMetadata(party.metadata || initial?.metadata, side), savedDefaults);
      if (!Object.keys(savedDefaults).length && hadSavedDefaults) metadata.documentDefaults = null;
      party.metadata = metadata;
    }
    if (contacts.length || (editing && initial?.contacts?.length)) party.contacts = contacts;
    if (side === 'vendor') {
      if (form.taxNumber.trim() || (editing && initial?.taxNumber)) party.taxNumber = form.taxNumber.trim();
      if (form.paymentTerms.trim() || (editing && initial?.paymentTerms)) party.paymentTerms = form.paymentTerms.trim();
      const bankDetails = {
        ...(form.bankAccountName.trim() ? { accountName: form.bankAccountName.trim() } : {}),
        ...(form.bankAccountNumber.trim() ? { accountNumber: form.bankAccountNumber.trim() } : {}),
        ...(form.bankRoutingCode.trim() ? { routingCode: form.bankRoutingCode.trim() } : {}),
      };
      if (Object.keys(bankDetails).length || (editing && initial?.bankDetails)) party.bankDetails = bankDetails;
    }
    const aliases = parseAliases(form.aliases);
    const hadAliases = Array.isArray(initial?.metadata?.aliases);
    if (aliases.length || hadAliases) {
      const base = party.metadata || profileMetadata(initial?.metadata, side) || {};
      party.metadata = { ...base, ...(aliases.length ? { aliases } : { aliases: null }) };
    }
    // Steps 7 and 8: before a second contact is made, name the existing one it may be.
    if (!editing && !skipDuplicateCheck) {
      if (partiesLoading) {
        setDuplicates([]);
        setCheckNotice(t('partyModal.contactsStillLoading'));
        return;
      }
      setCheckNotice('');
      const matches = side === 'customer'
        ? findPartyMatches(useLedgerStore.getState().customers, { name: party.name, email: party.email, aliases, taxNumber: form.vatNumber })
        : findPartyMatches(useLedgerStore.getState().vendors, {
          name: party.name, email: party.email, aliases, taxNumber: form.taxNumber,
          ...(party.bankDetails ? { bankDetails: party.bankDetails } : {}),
        });
      if (matches.length) {
        setDuplicates(matches.map(match => ({ id: match.party.id, name: String(match.party.name || match.party.id) })));
        return;
      }
    }
    setDuplicates([]);
    if (saving) return;
    setSaving(true);
    try {
      const saveResult = onSave(editing ? { ...party, id: initial!.id } : party);
      if (isPromiseLike(saveResult)) {
        void Promise.resolve(saveResult)
          .then(result => { if (!editing && result !== false) setForm(blank()); })
          .catch(() => { /* Preserve the form so a failed save can be retried. */ })
          .finally(() => setSaving(false));
      } else {
        if (!editing && saveResult !== false) setForm(blank());
        setSaving(false);
      }
    } catch {
      setSaving(false);
    }
  };
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveParty(false);
  };

  const currencies = [...new Set([workspaceCurrency, ...(form.currency ? [form.currency] : []), ...COMMON_CURRENCIES])];

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="bg-[var(--panel)] rounded-xl shadow-xl max-w-lg w-full max-h-[92vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-6 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{editing ? side === 'customer' ? t('partyModal.editCustomer') : t('partyModal.editVendor') : side === 'customer' ? t('partyModal.addCustomer') : t('partyModal.addVendor')}</h2>
          <button type="button" aria-label={t('openingDocumentsDialog.close')} onClick={guardedClose} className="dialog-close text-[var(--muted)] hover:text-[var(--muted)] p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form ref={formRef} onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <Labelled labelClassName={labelClass} label={side === 'customer' ? t('partyModal.customerName') : t('partyModal.vendorName')}>
              <input name="partyName" type="text" required value={form.name} onChange={e => set({ name: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
            </Labelled>
          </div>
          {!editing && (
            <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
              <label htmlFor="party-source-text" className="block text-xs font-semibold text-[var(--text)]">{t(side === 'customer' ? 'partyModal.pasteCustomerText' : 'partyModal.pasteVendorText')}</label>
              <textarea id="party-source-text" rows={3} maxLength={4000} dir="auto" value={sourceText} onChange={e => setSourceText(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
              <button type="button" className="btn-tonal min-h-11 px-3 text-sm" disabled={!sourceText.trim()} onClick={proposeDetails}>{t('partyModal.proposeDetails')}</button>
              {proposalQuestion && <p role="alert" className="text-sm text-[var(--neg)]">{proposalQuestion}</p>}
              {proposal && !proposalQuestion && (
                <p role="status" className="text-xs text-[var(--muted)]">
                  {t(side === 'customer' ? 'partyModal.proposalCheck' : 'partyModal.proposalCheckVendor')}{" "}
                  {[proposal.name, proposal.email, proposal.phone, proposal.taxNumber, proposal.paymentTerms,
                    proposal.bankDetails?.accountNumber, proposal.aliases.join(', ')].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Labelled labelClassName={labelClass} label={t('partyModal.emailAddress')}>
                <input type="email" value={form.email} onChange={e => set({ email: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
              </Labelled>
            </div>
            <div>
              <Labelled labelClassName={labelClass} label={t('partyModal.phoneNumber')}>
                <input type="text" value={form.phone} onChange={e => set({ phone: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
              </Labelled>
            </div>
          </div>
          <div>
            <Labelled labelClassName={labelClass} label={tShell('partyModal.address')}>
              <textarea rows={2} maxLength={300} value={form.address} onChange={e => set({ address: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
            </Labelled>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {side === 'vendor' && (
              <div>
                <Labelled labelClassName={labelClass} label={tShell('partyModal.category')}>
                  <input type="text" required value={form.category} onChange={e => set({ category: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
            )}
            <div>
              <Labelled labelClassName={labelClass} label={t('partyModal.status')}>
                <select value={form.status} onChange={e => set({ status: e.target.value as 'active' | 'inactive' })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="active">{t('partyModal.active')}</option>
                  <option value="inactive">{t('partyModal.inactive')}</option>
                </select>
              </Labelled>
            </div>
            <div>
              <Labelled labelClassName={labelClass} label={side === 'customer' ? t('partyModal.defaultCurrencyNewInvoices') : t('partyModal.defaultCurrencyNewBills')}>
                <select value={form.currency} onChange={e => set({ currency: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{currencyText('partyNone')}</option>
                  {currencies.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </Labelled>
            </div>
          </div>
          {side === 'customer' && (customerGroups.length > 0 || form.groupId) && (
            <div>
              <Labelled labelClassName={labelClass} label={t('partyModal.customerGroupItsDefaultPayment')}>
                <select value={form.groupId} onChange={e => set({ groupId: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('partyModal.noGroup')}</option>
                  {customerGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                  {form.groupId && !customerGroups.some(g => g.id === form.groupId) && <option value={form.groupId}>{t('partyModal.removedGroup')}</option>}
                </select>
              </Labelled>
            </div>
          )}
          <div>
            <Labelled labelClassName={labelClass} label={side === 'customer' ? t('partyModal.preferredDeliveryInvoicesStatements') : t('partyModal.preferredDeliveryBillsRemittances')}>
              <select value={form.deliveryMethod} onChange={e => set({ deliveryMethod: e.target.value as DeliveryMethod })} className={['input-field', field].filter(Boolean).join(' ')}>
                {DELIVERY_METHODS.map(m => <option key={m.value} value={m.value}>{m.label} — {m.note}</option>)}
              </select>
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName={labelClass} label={t('partyModal.languageTheirDocuments')}>
              <select value={form.language} onChange={e => set({ language: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('partyModal.workspacesSettingsBranding')}</option>
                {DOCUMENT_LANGUAGE_CHOICES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName={labelClass} label={t('partyModal.theirOwnTermsTheirDocuments')}>
              <textarea rows={2} maxLength={MAX_CONTACT_TERMS} value={form.terms} onChange={e => set({ terms: e.target.value })} placeholder={t('partyModal.leaveEmptyWorkspacesTermsSettings')} className={['input-field', field].filter(Boolean).join(' ')} />
            </Labelled>
          </div>
          {side === 'vendor' && (
            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.taxWithheldSource')}>
                  <input type="number" min="0" max="100" step="0.01" value={form.whtRate} onChange={e => set({ whtRate: e.target.value })} placeholder={t('partyModal.fromTheirCertificate')} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.withholdingCertificate')}>
                  <input type="text" maxLength={40} value={form.whtNumber} onChange={e => set({ whtNumber: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.withholdingCertificateGoodUntil')}>
                  <input type="date" value={form.whtUntil} onChange={e => set({ whtUntil: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
            </div>
          )}
          {side === 'vendor' && (namedRates.length > 0 || form.whtNamed) && (
            <div>
              <Labelled labelClassName={labelClass} label={t('partyModal.withholdingRateList')}>
                <select value={form.whtNamed} onChange={e => set({ whtNamed: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('partyModal.noRate')}</option>
                  {namedRates.map(rate => <option key={rate.id} value={rate.id}>{`${rate.name} · ${rate.ratePercent}%`}</option>)}
                  {form.whtNamed && !namedRates.some(rate => rate.id === form.whtNamed) && <option value={form.whtNamed}>{t('partyModal.removedRate')}</option>}
                </select>
              </Labelled>
            </div>
          )}
          {side === 'customer' && (
            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.taxCountry')}>
                  <input type="text" maxLength={2} value={form.placeCountry} onChange={e => set({ placeCountry: e.target.value })} placeholder={t('partyModal.usIl')} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.taxState')}>
                  <input type="text" maxLength={3} value={form.placeState} onChange={e => set({ placeState: e.target.value })} placeholder={t('partyModal.tx')} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.taxCity')}>
                  <input type="text" maxLength={80} value={form.placeCity} onChange={e => set({ placeCity: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.theirVatDealerNumber')}>
                  <input type="text" maxLength={20} value={form.vatNumber} onChange={e => set({ vatNumber: e.target.value })} placeholder={t('partyModal.whenTheyBusiness')} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
            </div>
          )}
          {side === 'customer' && (
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.taxExemptionCertificate')}>
                  <input type="text" maxLength={80} value={form.exemptNumber} onChange={e => set({ exemptNumber: e.target.value })} placeholder={t('partyModal.itsNumberIfTheyDont')} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div>
                <Labelled labelClassName={labelClass} label={t('partyModal.certificateGoodUntil')}>
                  <input type="date" value={form.exemptUntil} disabled={!form.exemptNumber.trim()} onChange={e => set({ exemptUntil: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
            </div>
          )}
          <div>
            <Labelled labelClassName={labelClass} label={t('partyModal.tagsSeparatedCommas')}>
              <input type="text" value={form.tags} onChange={e => set({ tags: e.target.value })} placeholder={t('partyModal.wholesalePriority')} className={['input-field', field].filter(Boolean).join(' ')} />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName={labelClass} label={t('partyModal.otherNames')}>
              <input type="text" value={form.aliases} onChange={e => set({ aliases: e.target.value })} placeholder={t('partyModal.otherNamesHint')} className={['input-field', field].filter(Boolean).join(' ')} />
            </Labelled>
          </div>
          {side === 'vendor' && (
            <div className="space-y-3 rounded-lg border border-[var(--line)] p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Labelled labelClassName={labelClass} label={t('partyModal.vendorTaxNumber')}>
                  <input type="text" maxLength={100} value={form.taxNumber} onChange={e => set({ taxNumber: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
                <Labelled labelClassName={labelClass} label={t('partyModal.vendorPaymentTerms')}>
                  <input type="text" maxLength={100} value={form.paymentTerms} onChange={e => set({ paymentTerms: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Labelled labelClassName={labelClass} label={t('partyModal.vendorBankAccountName')}>
                  <input type="text" maxLength={200} value={form.bankAccountName} onChange={e => set({ bankAccountName: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
                <Labelled labelClassName={labelClass} label={t('partyModal.vendorBankAccountNumber')}>
                  <input type="text" maxLength={200} value={form.bankAccountNumber} onChange={e => set({ bankAccountNumber: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
                <Labelled labelClassName={labelClass} label={t('partyModal.vendorBankRoutingCode')}>
                  <input type="text" maxLength={100} value={form.bankRoutingCode} onChange={e => set({ bankRoutingCode: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                </Labelled>
              </div>
            </div>
          )}

          <DocumentDefaultsEditor side={side} value={form.documentDefaults} onChange={documentDefaults => set({ documentDefaults })} />
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-[var(--text)]">{t('partyModal.peopleContact')}</legend>
            <datalist id={`contact-roles-${side}`}>
              {STANDARD_CONTACT_ROLES.map(r => <option key={r} value={r} />)}
            </datalist>
            {form.contacts.map((person, i) => (
              <div key={person.rowKey} className="grid grid-cols-2 gap-2 p-2 rounded-lg border border-[var(--line)]">
                <input aria-label={t('partyModal.contactName', { i: i + 1 })} placeholder={tShell('partyModal.name')} value={person.name} onChange={e => setPerson(i, { name: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                <input aria-label={t('partyModal.contactRole', { i: i + 1 })} list={`contact-roles-${side}`} placeholder={t('partyModal.roleBillingShippingAp')} value={person.role || ''} onChange={e => setPerson(i, { role: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                <input aria-label={t('partyModal.contactEmail', { i: i + 1 })} type="email" placeholder={tShell('partyModal.email')} value={person.email || ''} onChange={e => setPerson(i, { email: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                <div className="flex gap-2">
                  <input aria-label={t('partyModal.contactPhone', { i: i + 1 })} placeholder={tShell('partyModal.phone')} value={person.phone || ''} onChange={e => setPerson(i, { phone: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
                  <button type="button" aria-label={t('partyModal.removeContact', { i: i + 1 })} onClick={() => set({ contacts: form.contacts.filter((_, n) => n !== i) })} className="p-2 text-[var(--neg)]">
                    <Trash2 aria-hidden="true" className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
            {form.contacts.length < 20 && (
              <button type="button" onClick={() => set({ contacts: [...form.contacts, { name: '', rowKey: crypto.randomUUID() }] })} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t('partyModal.addPerson')}
              </button>
            )}
          </fieldset>

          {/* F-8: a save that never reached the server keeps the form and offers Retry */}
          <SaveRetryBanner
            failure={saveFailure}
            busy={saving}
            onRetry={async () => {
              if (saving) return;
              setSaving(true);
              try {
                await onRetrySave?.();
              } finally {
                setSaving(false);
              }
            }}
            onDismiss={onDismissSaveFailure}
          />

          {checkNotice && <p role="alert" className="text-sm text-[var(--neg)]">{checkNotice}</p>}

          {duplicates.length > 0 && (
            <div role="alert" className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm">
              <p>{t(side === 'customer' ? 'partyModal.possibleExistingCustomer' : 'partyModal.possibleExistingVendor', { names: duplicates.map(d => d.name).join(', ') })}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="btn-tonal min-h-11 px-3" onClick={() => setDuplicates([])}>{t('partyModal.goBack')}</button>
                <button type="button" className="btn-primary min-h-11 px-3" onClick={() => { setDuplicates([]); saveParty(true); }}>{t(side === 'customer' ? 'partyModal.saveDifferentCustomer' : 'partyModal.saveDifferentVendor')}</button>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={guardedClose} className="px-4 py-2 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg">{t('mergePartyDialog.cancel')}</button>
            <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-lg disabled:opacity-50">{side === 'customer' ? t('partyModal.saveCustomer') : t('partyModal.saveVendor')}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
