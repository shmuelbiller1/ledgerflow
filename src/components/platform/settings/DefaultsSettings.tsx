import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { DEFAULT_ACCOUNT_SLOTS, accountInUse, withDefault, type DefaultAccountSlot } from '../../../lib/accountDefaults';
import type { ChartAccount } from '../../../types';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import StockPolicySwitch from '../../../areas/stock/ui/StockPolicySwitch';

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
      <p className="text-xs text-[var(--muted)]">
        {t('defaultsSettings.paymentTermsNewInvoiceCome')}
      </p>
      <div className="pt-4 border-t border-[var(--line)] space-y-3">
        <div>
          <h2 className="text-base font-bold text-[var(--text)]">{t('defaultsSettings.stockOnInvoices')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('defaultsSettings.stockOnInvoicesHint')}</p>
        </div>
        <StockPolicySwitch />
      </div>
    </div>
  );
}
