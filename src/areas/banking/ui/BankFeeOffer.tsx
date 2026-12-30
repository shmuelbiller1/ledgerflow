import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import type { AutoRule, BankStatementLine, ChartAccount } from '../../../types';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { isCashAccount } from '../../../lib/txFilters';
import { addChartAccount } from '../../../lib/recordWrites';
import { runNamedCommand } from '../../../lib/commandByName';
import { workspaceActionScope } from '../../../lib/workspaceActionScope';
import { commonWords } from '../../../locales/areas/common';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';
import { bankFeeRuleDescription, findBankFeeAccount } from '../domain/bankFeeOffer';

/**
 * Step 4 later part: a clear bank-fee line offers once to add a Bank Fees account or use an
 * existing account, and to add a rule for next month's fee. Nothing is saved until the person
 * confirms here, and the entry itself is still created by the separate Create entry button.
 */
export function BankFeeOffer({ line, accounts, onDone }: {
  line: BankStatementLine;
  accounts: ChartAccount[];
  onDone: (accountId?: string) => void;
}) {
  const words = useArea(reconcileWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid || '');
  const radioName = useId();
  const bankFeeAccount = findBankFeeAccount(accounts);
  const [choice, setChoice] = useState<'new' | 'existing'>(() => bankFeeAccount ? 'existing' : 'new');
  const [newName, setNewName] = useState(() => words('bankFeeOffer.defaultAccountName'));
  const [newCode, setNewCode] = useState('');
  const [existingId, setExistingId] = useState(() => bankFeeAccount?.id || '');
  /** an account this offer already created; a retry after a failed rule reuses it instead of adding it again */
  const [createdAccount, setCreatedAccount] = useState<{ id: string; name: string } | null>(null);
  const [addRule, setAddRule] = useState(true);
  const [busy, setBusy] = useState(false);
  const choices = accounts.filter(a => !isCashAccount(a) && !a.archived && a.isActive !== false);
  const description = bankFeeRuleDescription(line);
  const canSubmit = choice === 'new' ? Boolean(newName.trim() && newCode.trim()) : Boolean(existingId);
  const field = 'input-field w-full min-h-11 rounded-lg px-2 text-xs';
  const confirmText = choice === 'new'
    ? (addRule ? words('bankFeeOffer.confirmNewRule') : words('bankFeeOffer.confirmNew'))
    : (addRule ? words('bankFeeOffer.confirmExistingRule') : words('bankFeeOffer.confirmExisting'));

  const submit = async () => {
    if (!workspaceId || !canSubmit) return;
    const scope = workspaceActionScope();
    setBusy(true);
    try {
      let accountId = '';
      let accountName = '';
      if (choice === 'new') {
        if (createdAccount) {
          accountId = createdAccount.id;
          accountName = createdAccount.name;
        } else {
          const name = newName.trim();
          const code = newCode.trim();
          const created = await addChartAccount(workspaceId, { code, name, type: 'expense', category: 'Expenses' });
          if (!scope.isCurrent()) return;
          accountId = created.id;
          accountName = name;
          const store = useLedgerStore.getState();
          const account = { id: accountId, uid, workspaceId, code, name, type: 'expense', category: 'Expenses', balanceCents: 0, openingBalanceCents: 0 } as ChartAccount;
          store.setAccounts([...(store.accounts || []), account]);
          setCreatedAccount({ id: accountId, name: accountName });
        }
      } else {
        const existing = accounts.find(a => a.id === existingId);
        if (!existing) throw new Error(words('bankFeeOffer.chooseAccount'));
        accountId = existing.id;
        accountName = existing.name;
      }
      if (addRule && description) {
        const result = await runNamedCommand<{ rule?: AutoRule }>('autorule.create', {
          rule: {
            name: words('bankFeeOffer.ruleName'),
            condition: { descriptionContains: description },
            action: { type: 'categorize', targetAccountId: accountId, targetCategory: accountName },
          },
        }, { workspaceId });
        if (!scope.isCurrent()) return;
        if (result?.rule) {
          const store = useLedgerStore.getState();
          store.setAutoRules([...(store.autoRules || []), result.rule]);
        }
      }
      if (!scope.isCurrent()) return;
      toast.success(words('bankFeeOffer.ready'));
      onDone(accountId);
    } catch (error) {
      if (scope.isCurrent()) toast.error(words('bankFeeOffer.couldNotSave', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      scope.dispose();
      setBusy(false);
    }
  };

  return (
    <div role="group" aria-label={words('bankFeeOffer.title')} className="flex flex-col gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3">
      <p className="text-xs font-bold text-[var(--text)]">{words('bankFeeOffer.title')}</p>
      <p className="text-xs text-[var(--muted)]">{words('bankFeeOffer.help')}</p>
      <label className="flex items-center gap-2 text-xs font-bold text-[var(--text)]">
        <input type="radio" name={radioName} checked={choice === 'new'} onChange={() => setChoice('new')} />
        {words('bankFeeOffer.addNew')}
      </label>
      {choice === 'new' && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--faint)]">{words('bankFeeOffer.accountName')}
            <input className={field} value={newName} onChange={e => setNewName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--faint)]">{words('bankFeeOffer.accountCode')}
            <input className={field} value={newCode} onChange={e => setNewCode(e.target.value)} placeholder={words('bankFeeOffer.accountCodeExample')} />
          </label>
        </div>
      )}
      <label className="flex items-center gap-2 text-xs font-bold text-[var(--text)]">
        <input type="radio" name={radioName} checked={choice === 'existing'} onChange={() => setChoice('existing')} />
        {words('bankFeeOffer.useExisting')}
      </label>
      {choice === 'existing' && (
        <label className="flex flex-col gap-1 text-xs text-[var(--faint)]">{words('bankFeeOffer.existingAccount')}
          <select className={field} value={existingId} onChange={e => setExistingId(e.target.value)}>
            <option value="">{words('bankFeeOffer.chooseAccount')}</option>
            {choices.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
          </select>
        </label>
      )}
      <label className="flex items-center gap-2 text-xs font-bold text-[var(--text)]">
        <input type="checkbox" checked={addRule} onChange={e => setAddRule(e.target.checked)} />
        {words('bankFeeOffer.addRule')}
      </label>
      {addRule && <p className="text-xs text-[var(--muted)]">{words('bankFeeOffer.ruleMatch', { description })}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" disabled={busy} onClick={() => onDone()} className="btn-quiet min-h-11">{words('bankFeeOffer.notNow')}</button>
        <button type="button" disabled={busy || !canSubmit} aria-busy={busy || undefined} onClick={submit} className="btn-primary min-h-11 whitespace-nowrap">
          {busy ? commonWords.t('saving') : confirmText}
        </button>
      </div>
    </div>
  );
}
