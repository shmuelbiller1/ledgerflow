import React, { useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import type { BankStatementLine, ChartAccount } from '../../../types';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { isCashAccount } from '../../../lib/txFilters';
import { RelatedRecordEditButton } from '../../../components/common/RelatedRecordEditButton';
import { reconcileCreateDefaults, type ReconcileCreateChoice } from '../domain/bankRules';
import { bankFeeOfferHandled, bankFeeOfferKey, looksLikeBankFee, markBankFeeOfferHandled } from '../domain/bankFeeOffer';
import { useAuthStore } from '../../../stores/useAuthStore';
import { BankFeeOffer } from './BankFeeOffer';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';

/**
 * EG-9: "Create entry" from a bank line, pre-filled with what the bank rules suggested for it
 * (account, contact, labels). The person can change any of it; nothing is posted until they choose
 * Create entry. Remount it per line (key = line id) so each line starts from its own suggestion.
 */
export function CreateFromBankLine({ line, accounts, onCreate }: {
  line: BankStatementLine;
  accounts: ChartAccount[];
  onCreate: (choice: ReconcileCreateChoice) => Promise<void> | void;
}) {
  const words = useArea(reconcileWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  useLedgerCollections('customers', 'vendors');
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const defaults = reconcileCreateDefaults(line, accounts);
  const [accountId, setAccountId] = useState(defaults.accountId || '');
  const [contact, setContact] = useState(defaults.contactId ? `${defaults.contactKind || ''}:${defaults.contactId}` : '');
  const [labels, setLabels] = useState((defaults.tags || []).join(', '));
  const [busy, setBusy] = useState(false);
  const offerKey = bankFeeOfferKey(workspaceId, line.description || '');
  const [offerHandled, setOfferHandled] = useState(() => bankFeeOfferHandled(offerKey));
  const showFeeOffer = looksLikeBankFee(line) && !offerHandled;
  const finishFeeOffer = (chosenAccountId?: string) => {
    markBankFeeOfferHandled(offerKey);
    if (chosenAccountId) setAccountId(chosenAccountId);
    setOfferHandled(true);
  };
  const choices = accounts.filter(a => !isCashAccount(a) && !a.archived && a.isActive !== false);
  const contacts = [
    ...(customers || []).map(c => ({ key: `customer:${c.id}`, id: c.id, kind: 'customer' as const, name: c.name || c.id })),
    ...(vendors || []).map(v => ({ key: `vendor:${v.id}`, id: v.id, kind: 'vendor' as const, name: v.name || v.id })),
  ];
  // a suggested contact not loaded on this screen is still kept (shown by its id)
  const known = contacts.find(c => c.key === contact || (contact.endsWith(`:${c.id}`) && contact.startsWith(':')));
  const suggested = !!line.suggestion?.ruleIds?.length;
  const contactRef = contact.split(':').slice(1).join(':');
  const contactKind = known?.kind || (contact.startsWith('customer:') ? 'customer' : contact.startsWith('vendor:') ? 'vendor' : undefined);

  const submit = async () => {
    const [kind, ...rest] = contact.split(':');
    const contactId = rest.join(':');
    const tags = labels.split(',').map(t => t.trim()).filter(Boolean);
    setBusy(true);
    try {
      await onCreate({
        accountId: accountId || undefined,
        contactId: contactId || undefined,
        contactKind: known?.kind || (kind === 'customer' || kind === 'vendor' ? kind : undefined),
        contactName: known?.name,
        tags,
        dimensions: defaults.dimensions,
      });
    } finally { setBusy(false); }
  };

  const field = 'w-full min-h-11 rounded-lg px-2 text-xs';
  return (
    <div className="flex flex-col gap-2 w-full" aria-label={words('createFromBankLine.createEntryFromBankLine')} role="group">
      {suggested && <p className="text-xs text-[var(--pos)]">{words('createFromBankLine.suggestedYourBankRulesCheck')}</p>}
      {showFeeOffer && <BankFeeOffer line={line} accounts={accounts} onDone={finishFeeOffer} />}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="text-xs text-[var(--faint)] flex flex-col gap-1">{words('createFromBankLine.account')}
          <select className={['input-field', field].filter(Boolean).join(' ')} value={accountId} onChange={e => setAccountId(e.target.value)}>
            {choices.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
            {accountId && !choices.some(a => a.id === accountId) && <option value={accountId}>{accounts.find(a => a.id === accountId)?.name || accountId}</option>}
          </select>
        </label>
        <div className="flex flex-col gap-1">
        <label className="text-xs text-[var(--faint)] flex flex-col gap-1">{words('createFromBankLine.contact')}
          <select className={['input-field', field].filter(Boolean).join(' ')} value={contact} onChange={e => setContact(e.target.value)}
            data-record-kind={contactKind ? `${contactKind}s` : undefined} data-record-id={contactKind ? contactRef : undefined}>
            <option value="">{words('createFromBankLine.noContact')}</option>
            {contacts.map(c => <option key={c.key} value={c.key}>{c.name} ({c.kind})</option>)}
            {contact && !contacts.some(c => c.key === contact) && <option value={contact}>{contact.split(':').slice(1).join(':')}</option>}
          </select>
        </label>
        {/* the record-details drawer opens over this form: the selected line and the fields stay as they are */}
        {contactKind && contactRef && <RelatedRecordEditButton target={{ kind: contactKind === 'customer' ? 'customers' : 'vendors', id: contactRef }} />}
        </div>
        <label className="text-xs text-[var(--faint)] flex flex-col gap-1">{words('createFromBankLine.labels')}
          <input className={['input-field', field].filter(Boolean).join(' ')} value={labels} onChange={e => setLabels(e.target.value)} placeholder={words('createFromBankLine.commaSeparated')} />
        </label>
      </div>
      <button type="button" disabled={busy || !accountId} aria-busy={busy} onClick={submit}
        className="btn-primary self-end whitespace-nowrap">
        {busy ? commonWords.t('saving') : words('createFromBankLine.createEntry')}
      </button>
    </div>
  );
}
