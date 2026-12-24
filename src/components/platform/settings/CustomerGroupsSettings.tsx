import React, { useId, useState } from 'react';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { termOptions } from '../../../lib/paymentTerms';
import { customerGroupNameKey, MAX_CUSTOMER_GROUPS, MAX_CUSTOMER_GROUP_NAME, normalizeCustomerGroups, type CustomerGroup } from '../../../lib/customerGroups';
import InlineEdit from '../../ui/InlineEdit';
import { commandErrorMessage, runCommand, writeWasAccepted } from '../../../lib/runCommand';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';

/**
 * CC-11: the workspace's customer groups and their defaults. A customer in a group starts each new
 * invoice with the group's payment terms when it has none of its own. Owners and accountants change
 * the list (through the server, one change at a time); others read it. Removing a group leaves its
 * customers without one and changes no invoice.
 */
export function CustomerGroupsSettings() {
  const words = useArea(settingsWords);
  const id = useId();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const saved = normalizeCustomerGroups(workspace?.customerGroups);
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant';
  const [name, setName] = useState('');
  const [terms, setTerms] = useState('');
  const [saving, setSaving] = useState(false);

  const clean = name.trim();
  const duplicate = clean !== '' && saved.some(g => customerGroupNameKey(g.name) === customerGroupNameKey(clean));
  const full = saved.length >= MAX_CUSTOMER_GROUPS;
  const canAdd = canEdit && !saving && clean !== '' && clean.length <= MAX_CUSTOMER_GROUP_NAME && !duplicate && !full;
  const choices = termOptions(workspace?.paymentTermDays);
  const termsLabel = (value?: string) => choices.find(c => c.value === value)?.label || (value ? value : words('customerGroupsSettings.noDefault'));

  // One change at a time, sent to the server, which applies it to the list as it is in the database
  // inside a transaction and refuses one that no longer fits. The reply is ignored after a sign-out or
  // account switch, and its message and draft clearing only belong to the workspace still open. It
  // rejects when the save fails (after saying why), so an inline edit stays open with what was typed.
  type Change = { op: 'add'; name: string; paymentTerms: string } | { op: 'rename'; id: string; name: string } | { op: 'setTerms'; id: string; paymentTerms: string } | { op: 'remove'; id: string };
  const save = (change: Change, done: string, onSaved?: () => void): Promise<void> => {
    if (!workspaceId || saving || !canEdit) return Promise.reject(new Error(words('customerGroupsSettings.notSaved')));
    setSaving(true);
    const startedBy = useAuthStore.getState().user?.uid;
    // `shown` marks a refusal whose sentence is already the one to display; anything else is a connection
    // problem and gets the "check the connection" line in the catch below.
    return runCommand<{ customerGroups?: unknown }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/customer-groups`,
      method: 'POST',
      body: change,
    }).catch((error: unknown) => {
      // A cut-off answer means the server took the change; only the echo of the new list was lost, and
      // the screen re-reads it. Reporting it as refused would leave the old list up and invite a retry.
      if (writeWasAccepted(error)) return {} as { customerGroups?: unknown };
      throw Object.assign(new Error(commandErrorMessage(error, uiLanguageNow()) || words('customerGroupsSettings.customerGroupsCouldNotBe')), { shown: true });
    }).then(async (data) => {
      const customerGroups = normalizeCustomerGroups(data.customerGroups);
      const now = useAuthStore.getState();
      if (now.user?.uid !== startedBy) return;
      now.setWorkspaces(now.workspaces.map(w => (w.id === workspaceId ? { ...w, customerGroups } : w)));
      if (now.currentWorkspaceId !== workspaceId) return;
      onSaved?.();
      toast.success(done);
    }).catch((err: unknown) => {
      const shown = (err as { shown?: boolean }).shown;
      if (!shown) console.error('[Settings] Failed to save customer groups:', err);
      toast.error(shown ? (err as Error).message : words('customerGroupsSettings.customerGroupsCouldNotBe2'));
      throw err;
    }).finally(() => setSaving(false));
  };

  const renameProblem = (g: CustomerGroup, next: string | number): string | null => {
    const value = String(next).trim();
    if (!value) return words('customerGroupsSettings.enterName');
    if (value.length > MAX_CUSTOMER_GROUP_NAME) return words('customerGroupsSettings.upCharacters', { maxCustomerGroupName: MAX_CUSTOMER_GROUP_NAME });
    if (saved.some(x => x.id !== g.id && customerGroupNameKey(x.name) === customerGroupNameKey(value))) return words('customerGroupsSettings.alreadyCustomerGroup', { value });
    return null;
  };

  const add = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!canAdd) return;
    save({ op: 'add', name: clean, paymentTerms: terms }, words('customerGroupsSettings.added', { clean }), () => { setName(''); setTerms(''); }).catch(() => undefined); // the failure was already said
  };

  const hint = duplicate ? words('customerGroupsSettings.alreadyCustomerGroup2', { clean }) : full ? words('customerGroupsSettings.upCustomerGroups', { maxCustomerGroups: MAX_CUSTOMER_GROUPS }) : clean.length > MAX_CUSTOMER_GROUP_NAME ? words('customerGroupsSettings.upCharacters2', { maxCustomerGroupName: MAX_CUSTOMER_GROUP_NAME }) : '';

  return (
    <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3 md:col-span-2">
      <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">{words('customerGroupsSettings.customerGroups')}</h3>
      <p className="text-xs text-[var(--muted)]">
        {words('customerGroupsSettings.groupCustomersExampleWholesaleRetail')}
      </p>
      <ul className="space-y-2" aria-label={words('customerGroupsSettings.yourCustomerGroups')}>
        {saved.length === 0 && <li className="text-xs text-[var(--muted)]">{words('customerGroupsSettings.noCustomerGroupsYet')}</li>}
        {saved.map(g => (
          <li key={g.id} className="flex flex-wrap items-center gap-3 px-3 py-1 rounded-lg border border-[var(--line)] text-sm text-[var(--text)]">
            <InlineEdit value={g.name} label={words('customerGroupsSettings.nameCustomerGroup', { name: g.name })} canEdit={canEdit && !saving}
              onSave={next => save({ op: 'rename', id: g.id, name: String(next).trim() }, words('customerGroupsSettings.renamed', { next: String(next).trim() }))}
              validate={next => renameProblem(g, next)} display={<bdi>{g.name}</bdi>} />
            {canEdit ? (
              <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
                {words('brandingProfilesSettings.terms')}
                <select
                  value={g.paymentTerms || ''}
                  disabled={saving}
                  aria-busy={saving}
                  onChange={e => { save({ op: 'setTerms', id: g.id, paymentTerms: e.target.value }, `${g.name}: ${termsLabel(e.target.value)}`).catch(() => undefined); }}
                  className="input-field min-h-11 bg-[var(--surface)] text-[var(--text)] text-sm p-2 rounded-lg border border-[var(--line)]"
                >
                  <option value="">{words('customerGroupsSettings.noDefault')}</option>
                  {termOptions(workspace?.paymentTermDays, g.paymentTerms).map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>
            ) : (
              <span className="text-xs text-[var(--muted)]">{words('customerGroupsSettings.terms', { termsLabel: termsLabel(g.paymentTerms) })}</span>
            )}
            {canEdit && (
              <button
                type="button"
                disabled={saving}
                aria-label={words('customerGroupsSettings.remove', { name: g.name })}
                onClick={() => { save({ op: 'remove', id: g.id }, words('customerGroupsSettings.removed', { name: g.name })).catch(() => undefined); }}
                className="ml-auto min-h-11 min-w-11 flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-name`} className="text-xs text-[var(--muted)]">{words('customerGroupsSettings.name')}</label>
            <input id={`${id}-name`} value={name} maxLength={MAX_CUSTOMER_GROUP_NAME + 10} onChange={e => setName(e.target.value)} aria-describedby={`${id}-hint`}
              className="input-field w-48 bg-[var(--surface)] text-[var(--text)] text-sm p-2.5 rounded-lg border border-[var(--line)]" />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-terms`} className="text-xs text-[var(--muted)]">{words('customerGroupsSettings.defaultTerms')}</label>
            <select id={`${id}-terms`} value={terms} onChange={e => setTerms(e.target.value)}
              className="input-field bg-[var(--surface)] text-[var(--text)] text-sm p-2.5 rounded-lg border border-[var(--line)]">
              <option value="">{words('customerGroupsSettings.noDefault')}</option>
              {choices.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <button type="submit" disabled={!canAdd} aria-busy={saving}
            className="min-h-11 px-4 rounded-lg border border-[var(--line)] text-sm font-medium text-[var(--text)] disabled:opacity-50">
            {words('customerGroupsSettings.addGroup')}
          </button>
          <p id={`${id}-hint`} className="w-full text-xs text-[var(--muted)]" role={hint ? 'status' : undefined}>{hint}</p>
        </form>
      ) : (
        <p className="text-xs text-[var(--muted)]">{words('customerGroupsSettings.ownersAccountantsCanChangeThese')}</p>
      )}
    </div>
  );
}
