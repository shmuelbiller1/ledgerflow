/**
 * What each project earned and cost, read from the posted entries: the one calculation behind Profitability by project,
 * the Projects screen and the project board, so the three agree with each other and with the profit and loss by project.
 * The accounts are sorted as the profit and loss sorts them, a line belongs to the project its label names (a split line
 * is shared out, `lineLabelShares`), and amounts keep their sign: a credit note, a refund or a reversal takes away from
 * the income or the cost it corrects instead of adding to it.
 */
import type { ChartAccount, DimensionNode, Project, Transaction, TransactionLine } from '../types';
import { isCostOfGoods } from './costOfGoods';
import { lineLabelShares } from './labelShares';
import { isProjectLine } from './projectLines';
import { entriesAfter } from './serverBalances';
import { isExpenseAccount, isPostable, isRevenueAccount, lineAmount } from './txFilters';

export type ResultKind = 'income' | 'cost';

/** Income or cost, by the profit and loss's own rule; null for the balance sheet. */
export function resultKind(line: TransactionLine, account: ChartAccount | undefined): ResultKind | null {
  if (account) return isRevenueAccount(account) ? 'income' : isCostOfGoods(account) || isExpenseAccount(account) ? 'cost' : null;
  // an account that is not loaded: only the name kept on the line can tell
  const name = (line.accountName || '').toLowerCase();
  if (/income|revenue|sales/.test(name)) return 'income';
  return /expense|cost|cogs/.test(name) ? 'cost' : null;
}

export interface ResultShare {
  /** the project the line names (its id, name or node), "Unassigned" without one */
  value: string;
  kind: ResultKind;
  /** books' currency, whole minor units: income earned, or cost spent; negative when the line takes some back */
  cents: number;
  accountId: string;
}

/** An entry's income and cost lines, one part per project. */
export function resultShares(tx: Transaction, accountById: ReadonlyMap<string, ChartAccount>, homeCurrency: string | undefined): ResultShare[] {
  const out: ResultShare[] = [];
  for (const line of tx.lines || []) {
    const kind = resultKind(line, accountById.get(line.accountId));
    if (!kind) continue;
    for (const share of lineLabelShares(line, tx, 'project', homeCurrency)) {
      const amount = lineAmount(share.line, tx, homeCurrency);
      out.push({ value: share.value, kind, cents: kind === 'income' ? 0 - amount : amount, accountId: line.accountId });
    }
  }
  return out;
}

export interface ProjectResult { incomeCents: number; expenseCents: number; actualCents: number; budgetCents: number }

/** The server's sums through a day, by project and account (GET /api/v1/balances, byLabel): base-currency cents, debit positive. */
export interface ProjectOpening { asOf: string; byProject: Record<string, Record<string, number>> }

/** The books' entries as the projects see them: the server's sums through a day (`opening`) for books too big to load whole, and the loaded entries after it. */
export interface ProjectBooks {
  transactions: readonly Transaction[]; accounts: readonly ChartAccount[]; nodes: readonly DimensionNode[]; homeCurrency: string | undefined;
  opening?: ProjectOpening | null;
}

/** Every income and cost part of the entries with the projects its label names. */
function eachProjectShare(projects: readonly Project[], { transactions, accounts, nodes, homeCurrency, opening }: ProjectBooks, visit: (project: Project, share: ResultShare) => void): void {
  const accountById = new Map(accounts.map(a => [a.id, a]));
  const named = new Map<string, Project[]>();
  const add = (share: ResultShare) => {
    let found = named.get(share.value);
    if (!found) named.set(share.value, found = projects.filter(p => isProjectLine({ dimensions: { project: share.value } } as unknown as TransactionLine, p, nodes)));
    for (const p of found) visit(p, share);
  };
  for (const [value, sums] of Object.entries(opening?.byProject || {})) {
    for (const [accountId, cents] of Object.entries(sums)) {
      const kind = resultKind({ accountId } as TransactionLine, accountById.get(accountId));
      if (kind) add({ value, kind, cents: kind === 'income' ? 0 - cents : cents, accountId });
    }
  }
  for (const tx of opening ? entriesAfter(transactions as Transaction[], opening.asOf) : transactions) {
    if (isPostable(tx)) resultShares(tx, accountById, homeCurrency).forEach(add);
  }
}

/**
 * Each project's income, cost and result, keyed by the project's id. Books too big to load whole pass the server's sums
 * through the oldest loaded day (`opening`); the entries after that day are added to them.
 */
export function projectResults(projects: readonly Project[], transactions: readonly Transaction[], accounts: readonly ChartAccount[], nodes: readonly DimensionNode[], homeCurrency: string | undefined, opening?: ProjectOpening | null): Record<string, ProjectResult> {
  const results: Record<string, ProjectResult> = {};
  for (const p of projects) results[p.id] = { incomeCents: 0, expenseCents: 0, actualCents: 0, budgetCents: p.budgetCents || 0 };
  eachProjectShare(projects, { transactions, accounts, nodes, homeCurrency, opening }, (p, { kind, cents }) => {
    const r = results[p.id];
    if (kind === 'income') r.incomeCents += cents; else r.expenseCents += cents;
    r.actualCents = r.incomeCents - r.expenseCents;
  });
  return results;
}

/** What each project cost, by account id: the parts its cost in `projectResults` is made of. */
export function projectCostsByAccount(projects: readonly Project[], books: ProjectBooks): Record<string, Record<string, number>> {
  const costs: Record<string, Record<string, number>> = {};
  eachProjectShare(projects, books, (p, { kind, cents, accountId }) => {
    if (kind !== 'cost') return;
    const own = costs[p.id] ??= {};
    own[accountId] = (own[accountId] || 0) + cents;
  });
  return costs;
}
