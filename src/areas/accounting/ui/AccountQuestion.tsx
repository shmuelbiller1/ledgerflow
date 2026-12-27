import { useState } from 'react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { categoryChoices } from '../../../lib/accountChoices';
import { useArea } from '../../../locales/useArea';
import { ledgerWords } from '../../../locales/areas/ledger';
import type { Transaction } from '../../../types';
import { accountQuestion, drawingsAccount } from '../domain/accountForEntry';

/** One question about one entry: what was this money for. The answer is an account the person picks, never one we guess. */
export function AccountQuestion({ entry, onAnswer }: Readonly<{ entry: Transaction; onAnswer: (accountId: string) => Promise<unknown> }>) {
  const words = useArea(ledgerWords);
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const openRecord = useUIStore(s => s.openRecord);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const question = accountQuestion(entry, accounts);
  const description = entry.description || words('askLoop.unlabeledTransaction');
  const open = <button type="button" className="btn-quiet min-h-11 text-sm" onClick={() => openRecord({ type: 'transaction', id: entry.id })}>{words('accountQuestion.open')}<span className="sr-only"> {description}</span></button>;
  if (question === 'several') {
    return <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]"><p className="min-w-40 flex-1">{words('accountQuestion.several')}</p>{open}</div>;
  }
  const drawings = question === 'moneyIn' ? undefined : drawingsAccount(accounts);
  const answer = (accountId: string) => {
    setBusy(true);
    void onAnswer(accountId).finally(() => setBusy(false));
  };
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-[var(--text)]">{words(question === 'moneyIn' ? 'accountQuestion.moneyIn' : 'accountQuestion.moneyOut')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={words('accountQuestion.account', { description })} value={chosen} disabled={busy} onChange={event => setChosen(event.target.value)}
          className="input-field min-h-11 min-w-0 flex-1 basis-40 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2 text-sm text-[var(--text)]">
          <option value="">{words('accountQuestion.choose')}</option>
          {categoryChoices(accounts, transactions).map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
        <button type="button" className="btn-tonal min-h-11 text-sm" disabled={!chosen || busy} onClick={() => answer(chosen)}>{words('accountQuestion.record')}<span className="sr-only"> {description}</span></button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {drawings && <button type="button" className="btn-quiet min-h-11 text-sm" disabled={busy} onClick={() => answer(drawings.id)}>{words('accountQuestion.personal', { account: drawings.name })}<span className="sr-only"> {description}</span></button>}
        {open}
      </div>
    </div>
  );
}
