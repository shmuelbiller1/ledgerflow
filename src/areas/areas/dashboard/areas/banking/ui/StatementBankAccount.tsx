/** Which of the books' bank accounts a statement belongs to (#1659): its lines, and the currency of its amounts, are that account's. */
import type { ChartAccount } from '../../../types';
import { Labelled } from '../../../components/ui/Labelled';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';

export default function StatementBankAccount({ accounts, value, onPick, disabled }: Readonly<{ accounts: readonly ChartAccount[]; value: string; onPick: (id: string) => void; disabled: boolean }>) {
  const words = useArea(reconcileWords);
  // with one bank account there is nothing to ask
  if (accounts.length < 2) return null;
  return (
    <Labelled label={words('bankFeedImport.bankAccount')}>
      <select value={value} onChange={e => onPick(e.target.value)} disabled={disabled} className="input-field min-h-11 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]">
        <option value="">{words('bankFeedImport.chooseBankAccountStatementBelongs')}</option>
        {accounts.map(a => <option key={a.id} value={a.id}>{[a.code, a.name, a.currency].filter(Boolean).join(' · ')}</option>)}
      </select>
    </Labelled>
  );
}
