import type { Budget, ChartAccount, Transaction } from '../types';
import { computeGeneralLedger } from '../server/reports/computeReports';
import { splitReportPeriods, type ReportPeriod } from './reportColumns';
import { percentOf } from './percentBar';

export type SavedBudget = Budget & { name?: string; startDate?: string };
/** Saved objectives are flat monthly/quarterly/yearly caps, not daily accrual schedules.
 * Month columns divide quarter/year caps evenly; remainder cents stay in the last month.
 * Partial months retain their monthly cap. Dated annual/month budgets use that calendar period.
 */
export function budgetMonthAmount(budget: SavedBudget, month: string): number {
  const dated = /^\d{4}(-\d{2})?$/.test(budget.period);
  if (dated && !month.startsWith(budget.period)) return 0;
  // A calendar-dated cap already has its origin; older records need not carry a creation date.
  const start = dated ? `${budget.period.slice(0, 4)}-01` : budget.startDate?.slice(0, 7) || budget.createdAt.slice(0, 7);
  if (!dated && (!/^\d{4}-\d{2}$/.test(start) || month < start)) return 0;
  const months = budget.period === 'yearly' || /^\d{4}$/.test(budget.period) ? 12 : budget.period === 'quarterly' ? 3 : budget.period === 'monthly' || /^\d{4}-\d{2}$/.test(budget.period) ? 1 : 0;
  if (!months || !Number.isSafeInteger(budget.amountCents)) return 0;
  const index = (Number(month.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(start.slice(5, 7));
  const base = Math.trunc(budget.amountCents / months);
  return base + (index % months === months - 1 ? budget.amountCents - base * months : 0);
}

/** A budget dated to one quarter ("2026-Q2"): a third a month, the remainder in its last month; null for another form. */
function datedQuarterMonth(period: string, amountCents: number, month: string): number | null {
  const m = /^(\d{4})-Q([1-4])$/i.exec(period);
  if (!m || !Number.isSafeInteger(amountCents)) return null;
  const index = Number(month.slice(5, 7)) - 1 - (Number(m[2]) - 1) * 3;
  if (month.slice(0, 4) !== m[1] || index < 0 || index > 2) return 0;
  const base = Math.trunc(amountCents / 3);
  return index === 2 ? amountCents - base * 2 : base;
}

/**
 * What a saved budget allows over these months (YYYY-MM), the one rule of every report that reads budgets on the server.
 * A budget that says neither when it was made nor when it starts counts from that January; one with a period nobody
 * knows is its plain amount.
 */
export function budgetForMonths(budget: SavedBudget, months: readonly string[]): number {
  const period = typeof budget.period === 'string' ? budget.period.trim() : '';
  const amountCents = Math.round(budget.amountCents || 0);
  const saved = { ...budget, period, amountCents, createdAt: budget.createdAt || `${(months[0] || '').slice(0, 4)}-01-01T00:00:00.000Z` } as SavedBudget;
  if (/^(monthly|quarterly|yearly|\d{4}(-\d{2})?)$/.test(period)) return months.reduce((sum, month) => sum + budgetMonthAmount(saved, month), 0);
  if (/^\d{4}-Q[1-4]$/i.test(period)) return months.reduce((sum, month) => sum + (datedQuarterMonth(period, amountCents, month) ?? 0), 0);
  return amountCents;
}

/** Whether a budget holds in this month: not before it starts, and not outside the year, quarter or month it is for. */
export function budgetInForce(budget: SavedBudget, month: string): boolean {
  // asked of one unit, so a budget of nothing ("spend nothing here") still holds
  return budgetForMonths({ ...budget, amountCents: 12_000 }, [month]) > 0;
}

/** The account a saved budget is for: by its id, else the only one with that name or code. Two of one name is nobody's guess. */
export function budgetAccount(target: string, accounts: readonly ChartAccount[]): ChartAccount | undefined {
  const wanted = target.trim().toLocaleLowerCase();
  if (!wanted) return undefined;
  const matches = accounts.filter(a => (a.name || '').toLocaleLowerCase() === wanted || (a.code || '').toLocaleLowerCase() === wanted);
  return accounts.find(a => a.id === target.trim()) ?? (matches.length === 1 ? matches[0] : undefined);
}

export function computeBudgetActual(budget: SavedBudget, accounts: ChartAccount[], transactions: Transaction[], periods: ReportPeriod[], homeCurrency: string | undefined) {
  if (budget.targetType !== 'account' || typeof budget.targetId !== 'string') return null;
  const account = budgetAccount(budget.targetId, accounts);
  if (!account) return null;
  const originals = new Map(transactions.map(tx => [tx.id, tx]));
  return { account, columns: periods.map(period => {
    const ledger = computeGeneralLedger([account], transactions, period.startDate, period.endDate, account.id, undefined, homeCurrency).accounts[0];
    const actualCents = ledger.endingBalanceCents - ledger.openingBalanceCents;
    const budgetCents = splitReportPeriods(period.startDate, period.endDate, 'months').reduce((sum, month) => sum + budgetMonthAmount(budget, month.startDate.slice(0, 7)), 0);
    // Adapt account impacts for the existing modal without passing unrelated journal totals.
    const byId = new Map<string, Transaction>();
    const debitNormal = ['asset', 'expense', 'cost_of_goods'].includes(account.type);
    for (const entry of ledger.entries) {
      const impact = (entry.debitCents - entry.creditCents) * (debitNormal ? 1 : -1);
      const existing = byId.get(entry.transactionId);
      if (existing) { existing.lines[0].amountCents += impact; existing.totalAmountCents = Math.abs(existing.lines[0].amountCents); }
      else {
        const original = originals.get(entry.transactionId)!;
        byId.set(entry.transactionId, { ...original, lines: [{ accountId: account.id, accountName: account.name, amountCents: impact }], totalAmountCents: Math.abs(impact) });
      }
    }
    return { period, budgetCents, actualCents, differenceCents: budgetCents - actualCents, percentUsed: budgetCents ? percentOf(actualCents, budgetCents) : null, drillTransactions: [...byId.values()] };
  }) };
}
