import { ExternalLink } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { Transaction } from '../../types';
import { isTransactionInDateRange } from '../../lib/txFilters';
import { fill, useReportText } from '../reporting/useReportText';
import type { AccountGroupLayoutRow, AccountGroupMember } from '../../lib/accountGroups';
import { AccountGroupRow, AccountGroupSubtotal } from './AccountGroupControls';
import type { ExplainRequest } from '../layout/DrillDownModal';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { percentOf } from '../../lib/percentBar';

/** A P&L line as the report holds it, plus the id the account-group rows carry. */
export interface ProfitAndLossRow extends AccountGroupMember {
  id: string;
  name: string;
  code?: string;
  balance?: number;
}

interface ProfitAndLossAccountRowsProps<Row extends ProfitAndLossRow> {
  rows: AccountGroupLayoutRow<Row>[];
  subtotals: Map<string, { amount: number }>;
  /** The same accounts on the reference period (income and expenses read their own section). */
  priorAccounts?: Record<string, { balance: number }>;
  isComparative: boolean;
  /** Income reads an increase as good, an expense a decrease. */
  greenWhen: 'up' | 'down';
  drillSign: 1 | -1;
  formatCurrency: (cents: number, currency: string) => string;
  collapsedGroups: Set<string>;
  onToggleGroup: (accountId: string) => void;
  onDrillDown: (target: { accountName: string; transactions: Transaction[]; explain?: ExplainRequest }) => void;
  transactions: Transaction[];
  startDate?: string;
  endDate?: string;
  labelFilter?: { dimensionId: string; value: string } | null;
}

/**
 * One section's P&L accounts (income, or expenses): code, name, balance and the change against the
 * reference period. Both sections print the same row, so it is written here once.
 */
function ProfitAndLossAccountRows<Row extends ProfitAndLossRow>({
  rows, subtotals, priorAccounts, isComparative, greenWhen, drillSign, formatCurrency,
  collapsedGroups, onToggleGroup, onDrillDown, transactions, startDate, endDate, labelFilter,
}: ProfitAndLossAccountRowsProps<Row>) {
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  return (
    <>
      {rows.map(row => {
        if (row.kind === 'subtotal') return (
          <AccountGroupSubtotal key={row.key} label={row.label} depth={row.depth}
            amount={subtotals.get(row.member.id)?.amount || 0} formatMoney={cents => formatCurrency(cents, bookCurrency)} />
        );
        const acc = row.member;
        const id = acc.id;
        const priorBalance = priorAccounts?.[id]?.balance || 0;
        const balance = acc.balance || 0;
        const variance = isComparative && priorBalance !== 0 ? percentOf(balance - priorBalance, Math.abs(priorBalance)) : null;
        const green = variance !== null && (greenWhen === 'up' ? variance >= 0 : variance <= 0);

        return (
          <AccountGroupRow key={row.key} depth={row.depth} hasChildren={row.hasChildren} label={acc.name}
            expanded={!collapsedGroups.has(id)}
            onToggle={() => onToggleGroup(id)}>
            <button
              type="button" onClick={() => {
                const matchedTxs = transactions.filter(t =>
                  isTransactionInDateRange(t, startDate, endDate) &&
                  t.lines?.some(l => l.accountId === id || l.accountName === acc.name)
                );
                onDrillDown({
                  accountName: acc.name,
                  transactions: matchedTxs,
                  // N-12: explained from the server, adding up to this figure
                  explain: { accountIds: [id], startDate: startDate || undefined, endDate: endDate || undefined, expectedCents: balance, sign: drillSign, ...(labelFilter ? { labelFilter } : {}) }
                });
              }}
              title={fill(reportText('r.drill-into', 'Click to drill down into {name}'), { name: acc.name })}
              className="w-full text-start flex items-center justify-between p-3 bg-[var(--ink)]/50 rounded-lg border border-transparent hover:border-[var(--brass-line)] dark:hover:border-[var(--brass-line)] hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/20 transition-all group gap-4 min-w-0 cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-xs font-bold text-[var(--muted)] bg-[var(--ink)] px-1.5 py-0.5 rounded border border-[var(--line)] uppercase shrink-0">{acc.code}</span>
                <span className="text-[var(--text)] font-bold group-hover:text-[var(--brass-text)] transition-colors uppercase tracking-tight text-xs break-words min-w-0 flex items-center gap-1.5">
                  {acc.name}
                  <ExternalLink aria-hidden="true" size={10} className="opacity-0 group-hover:opacity-100 text-[var(--brass-text)] transition-opacity" />
                </span>
              </div>
              <div className="flex flex-col items-end shrink-0">
                <span className="font-mono text-[var(--text)] text-xs font-semibold tabular-nums"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(balance, bookCurrency)}</bdi></span>
                {isComparative && (
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="font-mono text-xs text-[var(--muted)] tabular-nums">{reportText('r.prev', 'prev: ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(priorBalance, bookCurrency)}</bdi></span>
                    {variance !== null && (
                      <span className={cn('text-xs font-bold', green ? 'text-[var(--pos)]' : 'text-[var(--neg)]')}>
                        {variance >= 0 ? '+' : ''}{variance.toFixed(1)}%
                      </span>
                    )}
                  </div>
                )}
              </div>
            </button>
          </AccountGroupRow>
        );
      })}
    </>
  );
}

/** A section of the list: its name, its total (with the reference period's and the change) and its accounts. */
export function ProfitAndLossSection<Row extends ProfitAndLossRow>({ title, totalCents, priorTotalCents, twoColumns, ...accounts }: ProfitAndLossAccountRowsProps<Row> & {
  title: string; totalCents: number; priorTotalCents: number;
  /** two cards beside each other; a chart with account groups needs the one column */
  twoColumns: boolean;
}) {
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const { isComparative, greenWhen, formatCurrency } = accounts;
  const income = greenWhen === 'up', better = income ? totalCents >= priorTotalCents : totalCents <= priorTotalCents;
  return (
    <section className="space-y-4" aria-label={title}>
      <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
        <div className="flex items-center gap-2">
          <div className={cn('w-1 h-3.5 rounded-full shrink-0', income ? 'bg-[var(--pos)]' : 'bg-[var(--neg)]')} />
          <h3 className="font-bold text-[var(--text)] uppercase tracking-wider text-xs">{title}</h3>
        </div>
        <div className="flex flex-col items-end">
          <span className={cn('font-mono text-base font-black tabular-nums', income ? 'text-[var(--pos)] dark:text-[var(--muted)]' : 'text-[var(--neg)]')}><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(totalCents, bookCurrency)}</bdi></span>
          {isComparative && priorTotalCents !== 0 && (
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="font-mono text-xs text-[var(--muted)] font-medium tabular-nums">{reportText('r.prev', 'prev: ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(priorTotalCents, bookCurrency)}</bdi></span>
              <span className={cn('text-xs font-bold', better ? 'text-[var(--pos)]' : 'text-[var(--neg)]')}>
                {percentOf(totalCents - priorTotalCents, Math.abs(priorTotalCents)).toFixed(1)}%
              </span>
            </div>
          )}
        </div>
      </div>
      <div className={cn('grid gap-4 grid-cols-1', twoColumns && 'md:grid-cols-2')}>
        <ProfitAndLossAccountRows {...accounts} />
      </div>
    </section>
  );
}
