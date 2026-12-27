import { useMemo } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { AccountQuestion } from '../../areas/accounting/ui/AccountQuestion';
import { linesOnAccount, waitsForAccount } from '../../areas/accounting/domain/accountForEntry';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { usePagedRows } from '../../hooks/usePagedRows';
import { formatDate, formatCurrency } from '../../lib/utils';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { baseAbsoluteTotal, isPostable, isSimulationTransaction } from '../../lib/txFilters';
import type { Transaction } from '../../types';

const WAITING = new Set(['pending', 'draft', 'flagged']);

/** Entries with a side that has no account yet, one question each. Entries that only wait to be confirmed are in Review. */
export default function AskLoop() {
  const words = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const { handleUpdateTransaction } = useTransactionActions();

  const { asked, inReview } = useMemo(() => {
    const open = transactions.filter(t => !t.deletedAt && !isSimulationTransaction(t) && (isPostable(t) || WAITING.has(t.status || '')));
    const waiting = open.filter(t => waitsForAccount(t, accounts));
    const ids = new Set(waiting.map(t => t.id));
    return { asked: waiting, inReview: open.filter(t => !ids.has(t.id) && t.status === 'draft').length };
  }, [transactions, accounts]);
  const paged = usePagedRows(asked, 'ask');

  const answer = async (tx: Transaction, accountId: string) => {
    const account = accounts.find(a => a.id === accountId);
    const lines = account && linesOnAccount(tx, account, accounts);
    if (!account || !lines) { toast.info(words('accountQuestion.several')); return; }
    const saved = await handleUpdateTransaction(tx.id, { lines, isReviewed: true, ...(WAITING.has(tx.status || '') ? { status: 'completed' } : {}) } as Partial<Transaction>);
    if (saved) toast.success(words('askLoop.categorizedAs', { description: tx.description, accountName: account.name }));
  };

  return (
    <div className="p-6 space-y-6 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">{words('askLoop.accountantAsk')}</h1>
        <p className="text-[var(--muted)] text-sm mt-1">{words('askLoop.reviewClarifyUncategorizedPendingTransactions')}</p>
        <LoadedEntriesOnlyNote testId="askloop-loaded-only" what={words('askLoop.theseQuestions')} />
        {inReview > 0 && (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
            {words('askLoop.inReview', { count: inReview })}
            <button type="button" className="btn-quiet min-h-11 text-sm" onClick={() => setActiveTab('inbox')}>{words('askLoop.openReview')}</button>
          </p>
        )}
      </div>

      {asked.length === 0 ? (
        <div className="bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-12 flex flex-col items-center justify-center text-center">
          <CheckCircle2 aria-hidden="true" className="mb-4 h-8 w-8 text-[var(--pos)]" />
          <h2 className="font-bold text-[var(--text)] text-lg mb-1">{words('askLoop.inboxZeroAllCaughtUp')}</h2>
          <p className="text-[var(--muted)] text-sm max-w-md">{words(capped ? 'askLoop.allLoadedEntriesFullyCategorized' : 'askLoop.allTransactionsYourGeneralLedger')}</p>
        </div>
      ) : (
        <ul className="space-y-4">
          {paged.visible.map(tx => (
            <li key={tx.id} className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5">
              <div>
                <h2 className="font-bold text-[var(--text)] break-words">{tx.description || words('askLoop.unlabeledTransaction')}</h2>
                <p className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">{formatDate(tx.date)} · <span className="text-[var(--text)] font-bold">{formatCurrency(baseAbsoluteTotal(tx, bookCurrency), bookCurrency)}</span></p>
              </div>
              <AccountQuestion entry={tx} onAnswer={accountId => answer(tx, accountId)} />
            </li>
          ))}
        </ul>
      )}
      <ShowMoreRows shown={paged.visible.length} total={paged.total} noun={words('askLoop.theseQuestions')} onMore={paged.more} onAll={paged.all} />
    </div>
  );
}
