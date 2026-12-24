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
}

/** An entry's income and cost lines, one part per project. */
export function resultShares(tx: Transaction, accountById: ReadonlyMap<string, ChartAccount>, homeCurrency: string | undefined): ResultShare[] {
  const out: ResultShare[] = [];
  for (const line of tx.lines || []) {
    const kind = resultKind(line, accountById.get(line.accountId));
    if (!kind) continue;
    for (const share of lineLabelShares(line, tx, 'project', homeCurrency)) {
      const amount = lineAmount(share.line, tx, homeCurrency);
      out.push({ value: share.value, kind, cents: kind === 'income' ? 0 - amount : amount });
    }
  }
  return out;
}

export interface ProjectResult { incomeCents: number; expenseCents: number; actualCents: number; budgetCents: number }

/** Each project's income, cost and result over the entries given, keyed by the project's id. */
export function projectResults(projects: readonly Project[], transactions: readonly Transaction[], accounts: readonly ChartAccount[], nodes: readonly DimensionNode[], homeCurrency: string | undefined): Record<string, ProjectResult> {
  const results: Record<string, ProjectResult> = {};
  for (const p of projects) results[p.id] = { incomeCents: 0, expenseCents: 0, actualCents: 0, budgetCents: p.budgetCents || 0 };
  const accountById = new Map(accounts.map(a => [a.id, a]));
  const named = new Map<string, Project[]>();
  const projectsOf = (value: string) => {
    let found = named.get(value);
    if (!found) named.set(value, found = projects.filter(p => isProjectLine({ dimensions: { project: value } } as unknown as TransactionLine, p, nodes)));
    return found;
  };
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    for (const { value, kind, cents } of resultShares(tx, accountById, homeCurrency)) {
      for (const p of projectsOf(value)) {
        const r = results[p.id];
        if (kind === 'income') r.incomeCents += cents; else r.expenseCents += cents;
        r.actualCents = r.incomeCents - r.expenseCents;
      }
    }
  }
  return results;
}
