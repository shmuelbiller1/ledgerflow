import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { Combine, Mail, Pencil, Phone, StickyNote, Tag, UserRound } from 'lucide-react';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { addNote, MAX_NOTE_LENGTH, parseTags } from '../../lib/contacts';
import { DELIVERY_METHODS, deliveryLabel, preferredDelivery } from '../../lib/delivery';
import { accountNumberProblem, maskAccount, normalizeAccountNumber } from '../../lib/paymentRun';
import InlineEdit from '../ui/InlineEdit';
import { listCompletions, suggestionsFrom } from '../../lib/inlineEdit';
import CustomFieldInputs from '../ui/CustomFieldInputs';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../lib/customFields';

const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', 'JPY', 'CHF'];
import { formatDate } from '../../lib/utils';
import PartyModal from './PartyModal';
import MergePartyDialog from './MergePartyDialog';
import ApplyCreditsButton from '../finance/ApplyCreditsButton';
import PartyOpeningBalance from './PartyOpeningBalance';
import type { PartySide } from './PartyModal';
import type { Customer, Vendor } from '../../types';
import { contactsWords } from '../../locales/areas/contacts';
import { shellWords } from '../../locales/areas/shell-words';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { screenLocale } from '../../lib/monthTitle';
import { stateWord } from '../../lib/stateWord';

/** Scoped to one party by its React key: switching customer/vendor resets the draft to that party's
 * stored values, while a failed save for the same party keeps the user's edits and blocks re-entry. */
function PartyCustomFieldsEditor({ definitions, side, initialValues, canEdit, onSave }: {
  definitions: CustomFieldDef[];
  side: PartySide;
  initialValues: Record<string, unknown>;
  canEdit: boolean;
  onSave: (values: Record<string, unknown>) => Promise<boolean>;
}) {
  const words = useArea(contactsWords);
  const tShell = useArea(shellWords);
  const [values, setValues] = useState<Record<string, unknown>>(initialValues);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    const problem = customFieldRequiredProblem(definitions, side, values);
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const saved = await onSave(values);
      if (saved) toast.success(words('partyProfilePanel.customFieldsSaved'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2">
      <CustomFieldInputs definitions={definitions} entityType={side} values={values} onChange={setValues} disabled={!canEdit || saving} />
      <button type="button" disabled={!canEdit || saving} aria-busy={saving} onClick={() => void save()} className="rounded border border-[var(--line)] px-3 py-2 text-xs disabled:opacity-50">
        {saving ? tShell('partyProfilePanel.saving') : words('partyProfilePanel.saveAdditionalFields')}
      </button>
    </div>
  );
}

/**
 * On a customer's or vendor's page: address, default currency, how documents are delivered, tags
 * and the people to contact, an Edit button (the shared contact form), and a notes timeline
 * (Y-21 Y-22 Y-24 Y-25 Y-27). Viewers read; other roles edit and add notes.
 */
export default function PartyProfilePanel({ side, party }: { side: PartySide; party: Customer | Vendor }) {
  const words = useArea(contactsWords);
  const tShell = useArea(shellWords);
  const id = useId();
  const currencyText = useArea(currencyDefaultText);
  const { updateEntity } = useEntityOperations();
  const user = useAuthStore(s => s.user);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceCurrency = currentWorkspace?.currency || openBooksCurrency();
  const partyCustomFields = (currentWorkspace?.customFields || []) as CustomFieldDef[];
  const role = useCurrentRole();
  // I-23: the tags used on the workspace's customers and vendors, most used first (any case is one tag); both
  // lists load on demand, so the panel asks for them itself (AGENTS.md)
  useLedgerCollections('customers', 'vendors');
  const customers = useLedgerStore(st => st.customers);
  const vendors = useLedgerStore(st => st.vendors);
  const usedTags = React.useMemo(() => suggestionsFrom([...(customers || []), ...(vendors || [])], p => p.tags, 1000), [customers, vendors]);
  // the field is a comma-separated list: a suggestion completes the tag being typed and keeps the others as
  // typed now, not the saved ones (Codex P2 on #1174); the record's own tags count as whole values too
  const tagPool = React.useMemo(() => [...usedTags, ...(party.tags || []).filter(t => !usedTags.some(u => u.toLocaleLowerCase() === t.toLocaleLowerCase()))], [usedTags, party.tags]);
  const tagSuggestions = (draft: string) => listCompletions(draft, tagPool);
  const canEdit = role !== 'viewer';
  const canMerge = role === 'owner' || role === 'accountant';
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [note, setNote] = useState('');
  const path = side === 'customer' ? 'customers' : 'vendors';
  const initialCustomValues = ((party.metadata as Record<string, unknown> | undefined)?.customFields || {}) as Record<string, unknown>;
  const notes = party.noteLog || [];

  const saveCustomFields = async (values: Record<string, unknown>) => {
    const saved = await updateEntity(path, party.id, { metadata: { ...party.metadata, customFields: values } }, words('partyProfilePanel.customFieldsSaved')).catch(() => false);
    return Boolean(saved);
  };

  const saveNote = async () => {
    if (!note.trim()) return;
    const next = addNote(notes, note, user?.email || undefined, new Date().toISOString(), crypto.randomUUID());
    const saved = await updateEntity(path, party.id, { noteLog: next }, words('partyProfilePanel.noteAdded')).catch(() => false);
    if (saved) setNote('');
  };

  return (
    <section aria-labelledby={`${id}-title`} className="bg-[var(--panel)] p-4 rounded-xl border border-[var(--line)] space-y-4">
      <div className="flex items-center justify-between">
        <h2 id={`${id}-title`} className="font-bold text-[var(--text)] text-sm">{words('partyProfilePanel.details')}</h2>
        <div className="flex items-center gap-4">
          <ApplyCreditsButton kind={side} partyId={party.id} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] disabled:opacity-50" />
          {canMerge && (
            <button type="button" onClick={() => setMerging(true)} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">
              <Combine aria-hidden="true" className="w-3.5 h-3.5" /> {words('partyProfilePanel.mergeDuplicate')}
            </button>
          )}
          {canEdit && (
            <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">
              <Pencil aria-hidden="true" className="w-3.5 h-3.5" /> {words('partyProfilePanel.edit', { side })}
            </button>
          )}
        </div>
      </div>

      <dl className="grid gap-3 sm:grid-cols-3 text-xs">
        <div>
          <dt className="text-[var(--muted)] font-semibold">{tShell('partyModal.address')}</dt>
          <dd className="whitespace-pre-line text-[var(--text)]">
            <InlineEdit kind="textarea" value={party.address} label={words('partyProfilePanel.address', { name: party.name })} placeholder={words('partyProfilePanel.addAddress')} canEdit={canEdit}
              onSave={v => updateEntity(path, party.id, { address: v }, words('partyProfilePanel.addressSaved'))} className="whitespace-pre-line" />
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted)] font-semibold">{side === 'customer' ? words('partyProfilePanel.newInvoices') : words('partyProfilePanel.newBills')}</dt>
          <dd className="text-[var(--text)]">
            <InlineEdit value={party.currency} label={words('partyProfilePanel.currency', { name: party.name })} canEdit={canEdit}
              display={party.currency || currencyText('partyNone')} suggestions={[workspaceCurrency, ...COMMON_CURRENCIES.filter(c => c !== workspaceCurrency)]}
              validate={v => !v || /^[A-Za-z]{3}$/.test(String(v)) ? null : words('partyProfilePanel.use3LetterCodeE')}
              onSave={v => updateEntity(path, party.id, { currency: String(v).toUpperCase() }, words('partyProfilePanel.currencySaved'))} />
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted)] font-semibold">{words('partyProfilePanel.documentsGoOut')}</dt>
          <dd className="text-[var(--text)]">
            {canEdit ? (
              <select aria-label={words('partyProfilePanel.preferredDelivery', { name: party.name })} value={preferredDelivery(party)}
                onChange={e => updateEntity(path, party.id, { deliveryMethod: e.target.value }, words('partyProfilePanel.preferredDeliverySaved'))}
                className="input-field rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]">
                {DELIVERY_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            ) : deliveryLabel(party.deliveryMethod)}
          </dd>
          <p className="text-xs text-[var(--muted)]">
            {preferredDelivery(party) === 'email' ? (DELIVERY_METHODS.find(m => m.value === preferredDelivery(party))?.note) ?? '' : words('partyProfilePanel.emailsStillGoWhenSomeone', { note: (DELIVERY_METHODS.find(m => m.value === preferredDelivery(party))?.note) ?? '' })}
          </p>
        </div>
        <div>
          <dt className="text-[var(--muted)] font-semibold">{words('partyProfilePanel.tags')}</dt>
          <dd>
            <InlineEdit value={(party.tags || []).join(', ')} label={words('partyProfilePanel.tags2', { name: party.name })} placeholder={words('partyProfilePanel.addTags')} canEdit={canEdit} suggestions={tagSuggestions}
              display={(party.tags || []).length === 0 ? null : (
                <span className="flex flex-wrap gap-1">
                  {(party.tags || []).map(t => (
                    <span key={t} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--elevated)] text-[var(--text)]">
                      <Tag aria-hidden="true" className="w-3 h-3" />{t}
                    </span>
                  ))}
                </span>
              )}
              onSave={v => updateEntity(path, party.id, { tags: parseTags(String(v)) }, words('partyProfilePanel.tagsSaved'))} />
          </dd>
        </div>
        {side === 'customer' && (
          <div>
            <dt className="text-[var(--muted)] font-semibold">{words('partyProfilePanel.monthlyStatement')}</dt>
            <dd className="text-[var(--text)]">
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" disabled={!canEdit} checked={!(party as Customer).noStatements}
                  onChange={e => updateEntity(path, party.id, { noStatements: !e.target.checked }, e.target.checked ? words('partyProfilePanel.monthlyStatement2') : words('partyProfilePanel.noMonthlyStatement'))} />
                {words('partyProfilePanel.emailWhenStatements')}
              </label>
            </dd>
          </div>
        )}
        {side === 'vendor' && (() => {
          const bank = (party as Vendor).bankDetails || {};
          const saveBank = (field: 'accountName' | 'accountNumber' | 'routingCode', v: unknown) => {
            const value = field === 'accountName' ? String(v || '').trim() : normalizeAccountNumber(String(v || ''));
            return updateEntity(path, party.id, { bankDetails: { ...bank, [field]: value } }, words('partyProfilePanel.bankDetailsSaved'));
          };
          return (
            <div>
              <dt className="text-[var(--muted)] font-semibold">{words('partyProfilePanel.payBankPaymentRuns')}</dt>
              <dd className="text-[var(--text)] space-y-0.5">
                <InlineEdit value={bank.accountName} label={words('partyProfilePanel.bankAccountName', { name: party.name })} placeholder={words('partyProfilePanel.accountName')} canEdit={canEdit}
                  onSave={v => saveBank('accountName', v)} />
                <InlineEdit value={bank.accountNumber} label={words('partyProfilePanel.accountNumberIban', { name: party.name })} placeholder={words('partyProfilePanel.accountNumberIban2')} canEdit={canEdit}
                  display={bank.accountNumber ? (canEdit ? bank.accountNumber : maskAccount(bank.accountNumber)) : bank.accountNumberEnding !== undefined ? `•••• ${bank.accountNumberEnding}`.trim() : null}
                  validate={v => accountNumberProblem(String(v || ''))}
                  onSave={v => saveBank('accountNumber', v)} />
                <InlineEdit value={bank.routingCode} label={words('partyProfilePanel.routingNumberSortCodeBic', { name: party.name })} placeholder={words('partyProfilePanel.routingSortCodeBic')} canEdit={canEdit}
                  validate={v => !v || /^[A-Za-z0-9 -]{4,15}$/.test(String(v)) ? null : words('partyProfilePanel.useLettersDigits415')}
                  onSave={v => saveBank('routingCode', v)} />
              </dd>
            </div>
          );
        })()}
        <div>
          <dt className="text-[var(--muted)] font-semibold">{side === 'customer' ? words('partyProfilePanel.openingBalanceOwedYou') : words('partyProfilePanel.openingBalanceYouOwed')}</dt>
          <dd className="text-[var(--text)]"><PartyOpeningBalance side={side} party={party} /></dd>
        </div>
      </dl>

      {partyCustomFields.some(def => def.entityType === side) && (
        <PartyCustomFieldsEditor
          key={`${side}:${party.id}`}
          definitions={partyCustomFields}
          side={side}
          initialValues={initialCustomValues}
          canEdit={canEdit}
          onSave={saveCustomFields}
        />
      )}

      {(party.contacts || []).length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-[var(--muted)] mb-2">{words('partyModal.peopleContact')}</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {(party.contacts || []).map(p => (
              <li key={`${p.name}|${p.email || ''}|${p.phone || ''}|${p.role || ''}`} className="p-2 rounded-lg border border-[var(--line)] text-xs">
                <div className="font-semibold text-[var(--text)] flex items-center gap-1"><UserRound aria-hidden="true" className="w-3.5 h-3.5" />{p.name}{p.role ? <span className="text-[var(--muted)] font-normal"> · {stateWord(p.role)}</span> : null}</div>
                {p.email && <a href={`mailto:${p.email}`} className="flex items-center gap-1 text-[var(--brass-text)] dark:text-[var(--brass-text)]"><Mail aria-hidden="true" className="w-3 h-3" />{p.email}</a>}
                {p.phone && <div className="flex items-center gap-1 text-[var(--muted)]"><Phone aria-hidden="true" className="w-3 h-3" />{p.phone}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="text-xs font-semibold text-[var(--muted)] mb-2 flex items-center gap-1"><StickyNote aria-hidden="true" className="w-3.5 h-3.5" /> {tShell('partyProfilePanel.notes')}</h3>
        {canEdit && (
          <div className="flex gap-2 mb-3">
            <label htmlFor={`${id}-note`} className="sr-only">{words('partyProfilePanel.newNote')}</label>
            <textarea id={`${id}-note`} rows={2} maxLength={MAX_NOTE_LENGTH} value={note} onChange={e => setNote(e.target.value)} placeholder={words('partyProfilePanel.calledAboutLateInvoicePromised')} className="input-field flex-1 px-3 py-2 text-xs rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)]" />
            <button type="button" onClick={saveNote} disabled={!note.trim()} className="self-start px-3 py-2 text-xs font-semibold rounded-lg bg-[var(--brass)] text-[var(--on-brass)] disabled:opacity-50">{words('partyProfilePanel.addNote')}</button>
          </div>
        )}
        {notes.length === 0 ? <p className="text-xs text-[var(--muted)]">{words('partyProfilePanel.noNotesYet')}</p> : (
          <ol className="space-y-2">
            {notes.map(n => (
              <li key={n.id} className="text-xs border-l-2 border-[var(--brass-line)] pl-3">
                <p className="whitespace-pre-line text-[var(--text)]">{n.text}</p>
                <p className="text-[var(--muted)]">{formatDate(n.at)} {new Date(n.at).toLocaleTimeString(screenLocale(), { hour: '2-digit', minute: '2-digit' })}{n.by ? ` · ${n.by}` : ''}</p>
              </li>
            ))}
          </ol>
        )}
      </div>

      <PartyModal
        side={side}
        isOpen={editing}
        initial={party}
        onClose={() => setEditing(false)}
        onSave={async ({ id: partyId, ...changes }) => {
          const saved = await updateEntity(path, partyId || party.id, changes, side === 'customer' ? words('partyProfilePanel.customerUpdated') : words('partyProfilePanel.vendorUpdated')).catch(() => false);
          if (saved) setEditing(false);
          return saved;
        }}
      />
      {merging && <MergePartyDialog side={side} party={party} onClose={() => setMerging(false)} />}
    </section>
  );
}
