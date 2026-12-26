import { formatCurrency, formatDate, formatSignedAmount, getLocalDateISO } from '../../lib/utils';
import React, { useCallback, useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { ArrowUpRight, ArrowDownRight, Wallet, ArrowRight, Compass, Sparkles } from 'lucide-react';
import { explainNetProfit } from '../../lib/algorithms/number-explainer';
import { baseAbsoluteTotal, calculateNetIncome, isEarningsAccount, isExpenseTransaction, isIncomeTransaction, isPostable, isRevenueAccount, lineAmount } from '../../lib/txFilters';
import { balanceEntries, opensFromServer } from '../../lib/serverBalances';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import type { ChartAccount, Transaction } from '../../types';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { useEntryParties } from '../../areas/reports/ui/useEntryParties';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/**
 * Whether an entry is money in or money out: by its income, else by its costs, so a refund to a customer is out, one from
 * a supplier is in, and a sale with the cost of what was sold is still a sale.
 */
function directionOf(entry: Transaction, accounts: Map<string, ChartAccount>, bookCurrency: string): 'in' | 'out' | 'none' {
  if (!isPostable(entry)) return 'none';
  let income = 0, costs = 0;
  for (const line of entry.lines || []) {
    const account = accounts.get(line.accountId);
    if (!account || !isEarningsAccount(account)) continue;
    if (isRevenueAccount(account)) income -= lineAmount(line, entry, bookCurrency); else costs -= lineAmount(line, entry, bookCurrency);
  }
  const result = income || costs;
  if (result !== 0) return result > 0 ? 'in' : 'out';
  if (isIncomeTransaction(entry, accounts)) return 'in';
  return isExpenseTransaction(entry, accounts) ? 'out' : 'none';
}

const LOOK = {
  in: { box: 'bg-[var(--brass-soft)] border-[var(--brass-line)] text-[var(--pos)]', amount: 'text-[var(--pos)]', icon: ArrowUpRight },
  out: { box: 'bg-[var(--surface)] border-[var(--line)] text-[var(--neg)]', amount: 'text-[var(--neg)]', icon: ArrowDownRight },
  none: { box: 'bg-[var(--surface)] border-[var(--line)] text-[var(--muted)]', amount: 'text-[var(--text)]', icon: ArrowRight },
} as const;

export default function OwnerLens() {
  const words = useArea(statementsWords);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const [showAllActivity, setShowAllActivity] = React.useState(false);

  const accountMap = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);

  // the profit and loss of the whole books: a refund, a credit note or a reversal takes away from what it corrects, tax is
  // not income, and the years not loaded in this browser come in as the server's balances
  const opening = useLedgerStore(s => s.serverOpening);
  const stats = useMemo(() => {
    const { income, cogs, expense, netIncome } = calculateNetIncome(balanceEntries(transactions, opening), accounts, undefined, undefined, bookCurrency);
    return { moneyIn: income, moneyOut: cogs + expense, left: netIncome };
  }, [transactions, opening, accounts, bookCurrency]);

  const parties = useEntryParties(transactions, true);
  const whoOf = useCallback((entry: Transaction) => parties?.customer(entry) || parties?.vendor(entry) || entry.payee || '', [parties]);
  const monthStr = getLocalDateISO().slice(0, 7);
  const explainer = useMemo(() => explainNetProfit(transactions, monthStr, accounts, bookCurrency, whoOf), [transactions, monthStr, accounts, bookCurrency, whoOf]);


  return (
    <div className="space-y-8 max-w-5xl mx-auto py-6 px-2 sm:px-4">
      {/* Header Banner */}
      <div className="relative overflow-hidden bg-gradient-to-r from-[var(--brass-soft)] via-[var(--surface)]/40 to-[var(--panel)] p-6 rounded-2xl border border-[var(--brass-line)]/50 shadow-sm">
        <div className="absolute -top-16 -left-16 w-56 h-56 bg-[var(--brass)] opacity-10 rounded-full blur-3xl hidden md:block pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--brass-soft)] border border-[var(--brass-line)]/60 text-xs font-mono text-[var(--brass-text)] font-semibold mb-2 shadow-xs">
              <Compass size={12} />
              {words('ownerLens.executiveSummary')}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[var(--text)] tracking-tight">{words('ownerLens.plainEnglishBooks')}</h1>
            <p className="text-xs text-[var(--muted)] font-medium mt-1">{words('ownerLens.noDebitsCreditsJustClean')}</p>
          </div>
        </div>
      </div>

      {!opensFromServer(transactions, opening) && <LoadedEntriesOnlyNote testId="owner-lens-loaded-only" what={words('ownerLens.theseTotals')} />}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-[var(--panel)] border border-[var(--line)] hover:border-[var(--pos)]/50 rounded-2xl shadow-sm p-6 bg-gradient-to-b from-[var(--brass-soft)]/20 via-[var(--panel)] to-[var(--panel)] transition-all">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[var(--pos)] font-mono text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5">
              <ArrowUpRight className="w-4 h-4" />
              {words('ownerLens.money')}
            </h2>
            <span className="w-2 h-2 rounded-full bg-[var(--pos)] animate-pulse" />
          </div>
          <p className="text-3xl sm:text-4xl font-mono font-bold text-[var(--text)] tracking-tight">{formatCurrency(stats.moneyIn, bookCurrency)}</p>
          <p className="text-xs font-mono text-[var(--muted)] mt-2">{words('ownerLens.verifiedRevenueCollected')}</p>
        </div>

        <div className="bg-[var(--panel)] border border-[var(--line)] hover:border-[var(--neg)]/50 rounded-2xl shadow-sm p-6 bg-gradient-to-b from-[var(--brass-soft)]/20 via-[var(--panel)] to-[var(--panel)] transition-all">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[var(--neg)] font-mono text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5">
              <ArrowDownRight className="w-4 h-4" />
              {words('ownerLens.moneyOut')}
            </h2>
            <span className="w-2 h-2 rounded-full bg-[var(--neg)]" />
          </div>
          <p className="text-3xl sm:text-4xl font-mono font-bold text-[var(--text)] tracking-tight">{formatCurrency(stats.moneyOut, bookCurrency)}</p>
          <p className="text-xs font-mono text-[var(--muted)] mt-2">{words('ownerLens.operatingExpenditures')}</p>
        </div>

        <div className="bg-[var(--panel)] border border-[var(--brass-line)] rounded-2xl shadow-sm p-6 bg-gradient-to-b from-[var(--brass-soft)] via-[var(--brass-soft)]/30 to-[var(--panel)] transition-all">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[var(--brass-text)] font-mono text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-[var(--brass-text)]" />
              {words('ownerLens.netCapitalRemaining')}
            </h2>
            <span className="w-2 h-2 rounded-full bg-[var(--brass)] shadow-[0_0_8px_var(--brass)]" />
          </div>
          <p className="text-3xl sm:text-4xl font-mono font-bold text-[var(--text)] tracking-tight">{formatCurrency(stats.left, bookCurrency)}</p>
          <p className="text-xs font-mono text-[var(--muted)] mt-2">{words('ownerLens.unencumberedLiquidity')}</p>
        </div>
      </div>

      <div className="bg-[var(--panel)] border border-[var(--brass-line)]/80 rounded-2xl shadow-sm p-6 relative overflow-hidden bg-gradient-to-r from-[var(--brass-soft)]/30 via-[var(--panel)] to-[var(--panel)]">
        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[var(--brass-text)] uppercase tracking-wider mb-2">
          <Sparkles size={14} />
          {words('ownerLens.explainMonthsPerformance')}
        </div>
        <p className="text-xl sm:text-2xl font-medium text-[var(--text)] leading-relaxed">
          {explainer.sentence}
        </p>
      </div>
      
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[var(--text)] tracking-tight">{words('ownerLens.recentActivityStream')}</h2>
          {transactions.length > 5 && (
            <button 
              onClick={() => setShowAllActivity(!showAllActivity)}
              className="text-xs font-mono font-semibold text-[var(--brass-text)] hover:underline transition-colors cursor-pointer"
            >
              {showAllActivity ? words('ownerLens.showTop5') : words('ownerLens.viewAll', { count: transactions.length })}
            </button>
          )}
        </div>
        <div className="space-y-2.5 tabular-nums">
          {transactions.length === 0 ? (
            <div className="p-8 text-center bg-[var(--panel)] border border-[var(--line)] rounded-2xl text-[var(--muted)] text-sm font-mono">
              {words('ownerLens.noTransactionsRecordedYetWorkspace')}
            </div>
          ) : (
            (showAllActivity ? transactions : transactions.slice(0, 5)).map(t => {
              const direction = directionOf(t, accountMap, bookCurrency), look = LOOK[direction];
              const amt = baseAbsoluteTotal(t, bookCurrency);
              return (
                <div key={t.id} className="flex items-center justify-between p-4 bg-[var(--panel)] border border-[var(--line)] hover:border-[var(--brass-line)]/60 rounded-xl shadow-xs transition-all">
                  <div className="flex items-center gap-4">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${look.box}`}>
                      <look.icon className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="font-bold text-[var(--text)] text-sm">{whoOf(t) || t.description}</p>
                      <p className="text-xs font-mono text-[var(--muted)]">{formatDate(t.date)}</p>
                    </div>
                  </div>
                  <p className={`font-mono font-bold text-base ${look.amount}`}>
                    {formatSignedAmount(amt, direction, bookCurrency)}
                  </p>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

