import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { DEFAULT_ACCOUNT_SLOTS, accountInUse, withDefault, type DefaultAccountSlot } from '../../../lib/accountDefaults';
import type { ChartAccount } from '../../../types';
import { RETAINED_EARNINGS_KEY, retainedEarningsAccountFor } from '../../../areas/accounting/domain/yearEndClose';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';

const accountLabel = (a: ChartAccount) => `${a.code ? `${a.code} – ` : ''}${a.name}`;

/**
 * Settings → Defaults (BB-03): the account each kind of posting uses, in one place. Each row says
 * which account is used now ("automatic" when none is chosen, the same rule the posting follows);
 * choosing one saves at once. Owners and accountants change them; everyone else reads them.
 * Default payment terms come from the customer (or their last invoice); the default tax code is the
 * one marked default in the tax codes.
 */
export default function DefaultsSettings() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const storedAccounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('accounts');
  const accounts = useMemo(() => (storedAccounts || []).filter(a => !a.isArchived && a.isActive !== false), [storedAccounts]);
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant';
  const [saving, setSaving] = useState<string | null>(null);
  const mappings = workspace?.defaultAccountMappings;
  const retained = retainedEarningsAccountFor(accounts, mappings);
  const chosenRetained = accounts.find(a => a.id === mappings?.[RETAINED_EARNINGS_KEY] && a.type === 'equity');

  const chooseRetainedEarnings = async (accountId: string) => {
    if (!workspace || saving) return;
    const next = withDefault(mappings, RETAINED_EARNINGS_KEY, accountId);
    setSaving(RETAINED_EARNINGS_KEY);
    try {
      await saveWorkspaceSettings(workspace.id, { defaultAccountMappings: next });
      useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => (w.id === workspace.id ? { ...w, defaultAccountMappings: next } : w)) }));
      const chosen = accounts.find(a => a.id === accountId);
      toast.success(`${t('defaultsSettings.retainedEarnings')}: ${chosen ? accountLabel(chosen) : t('defaultsSettings.automaticWord')}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const choose = async (slot: DefaultAccountSlot, accountId: string) => {
    if (!workspace || saving) return;
    const next = withDefault(mappings, slot.key, accountId);
    setSaving(slot.key);
    try {
      await saveWorkspaceSettings(workspace.id, { defaultAccountMappings: next });
      useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => (w.id === workspace.id ? { ...w, defaultAccountMappings: next } : w)) }));
      toast.success(`${slot.label}: ${accountId ? accountLabel(accounts.find(a => a.id === accountId) as ChartAccount) : slot.whenNone ?? t('defaultsSettings.automaticWord')}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="ledger-card p-4 md:p-8 bg-[var(--surface)] border border-[var(--line)] space-y-4">
      <div>
        <h2 className="text-lg font-bold text-[var(--text)]">{t('defaultsSettings.defaultAccounts')}</h2>
        <p className="text-xs text-[var(--muted)]">
          {t('defaultsSettings.whereInvoicesBillsPaymentsPost')}
        </p>
      </div>
      <ul className="divide-y divide-[var(--line)]">
        {DEFAULT_ACCOUNT_SLOTS.map(slot => {
          const inUse = accountInUse(slot, accounts, mappings);
          const automatic = slot.automatic(accounts, mappings);
          const id = `default-${slot.key.replace(/\s+/g, '-')}`;
          return (
            <li key={slot.key} className="py-3 grid gap-2 sm:grid-cols-[1fr_minmax(0,18rem)] sm:items-center">
              <div className="min-w-0">
                <label htmlFor={id} className="text-sm font-bold text-[var(--text)]">{slot.label}</label>
                <p className="text-xs text-[var(--muted)]">{slot.hint}</p>
                {!inUse.account && !slot.whenNone && <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{t('defaultsSettings.noneYourChartYetPostings')}</p>}
              </div>
              {canEdit ? (
                <select
                  id={id}
                  value={inUse.chosen ? inUse.account?.id : ''}
                  disabled={saving !== null}
                  onChange={e => void choose(slot, e.target.value)}
                  className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
                >
                  <option value="">{slot.whenNone ?? (automatic ? t('defaultsSettings.automatic', { accountLabel: accountLabel(automatic) }) : t('defaultsSettings.automaticNoneFound'))}</option>
                  {accounts.filter(slot.fits).map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                </select>
              ) : (
                <p id={id} className="text-sm text-[var(--text)]">{inUse.account ? accountLabel(inUse.account) : slot.whenNone ?? '—'}{inUse.account && !inUse.chosen ? ` ${t('defaultsSettings.automatic2')}` : ''}</p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="pt-3 border-t border-[var(--line)] grid gap-2 sm:grid-cols-[1fr_minmax(0,18rem)] sm:items-center">
        <div className="min-w-0">
          <label htmlFor="default-retained-earnings" className="text-sm font-bold text-[var(--text)]">{t('defaultsSettings.retainedEarnings')}</label>
          <p className="text-xs text-[var(--muted)]">{t('defaultsSettings.retainedEarningsHint')}</p>
          {!retained && <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{t('defaultsSettings.noRetainedEarningsChosen')}</p>}
        </div>
        {canEdit ? (
          <select
            id="default-retained-earnings"
            value={chosenRetained ? chosenRetained.id : ''}
            disabled={saving !== null}
            onChange={e => void chooseRetainedEarnings(e.target.value)}
            className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
          >
            <option value="">{retained ? t('defaultsSettings.automatic', { accountLabel: accountLabel(retained) }) : t('defaultsSettings.chooseRetainedEarnings')}</option>
            {accounts.filter(a => a.type === 'equity').map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
          </select>
        ) : (
          <p id="default-retained-earnings" className="text-sm text-[var(--text)]">{retained ? accountLabel(retained) : '—'}{retained && !chosenRetained ? ` ${t('defaultsSettings.automatic2')}` : ''}</p>
        )}
      </div>
      <p className="text-xs text-[var(--muted)]">
        {t('defaultsSettings.paymentTermsNewInvoiceCome')}
      </p>
    </div>
  );
}
