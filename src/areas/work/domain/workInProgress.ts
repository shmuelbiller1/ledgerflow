/**
 * Work in progress by project (V-08, BI-05): how far the work is by its cost, what that part of the agreed price is worth,
 * and whether the customer was billed for more or for less than that. A project's expected cost is its budget; its agreed
 * price, before tax, is kept with the project. It reads and posts nothing.
 */
import { roundConverted } from '../../../lib/currencyMinorUnits';
import type { ProjectResult } from '../../../lib/projectResults';
import type { Project } from '../../../types';

export const AGREED_PRICE_FIELD = 'metadata.agreedPriceCents';

export function agreedPriceOf(project: Pick<Project, 'metadata'>): number {
  const cents = project.metadata?.agreedPriceCents;
  return typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

export interface WorkInProgressRow {
  project: Project;
  /** books' currency, smallest units; 0 while nobody typed one */
  priceCents: number;
  expectedCostCents: number;
  costCents: number;
  billedCents: number;
  /** 0 to 1; null while the expected cost is missing */
  done: number | null;
  /** the part of the price the finished work is worth; null while the price or the expected cost is missing */
  earnedCents: number | null;
  /** above zero: billed ahead of the work; below zero: done and not billed yet */
  aheadCents: number | null;
  expectedProfitCents: number | null;
  /** the work already cost more than expected, so the expected cost needs a new look */
  overCost: boolean;
}

export function workInProgressRow(project: Project, result: Pick<ProjectResult, 'incomeCents' | 'expenseCents'> | undefined): WorkInProgressRow {
  const priceCents = agreedPriceOf(project), expectedCostCents = Math.max(0, Math.round(Number(project.budgetCents) || 0));
  const costCents = result?.expenseCents ?? 0, billedCents = result?.incomeCents ?? 0;
  const finished = project.status === 'completed';
  const cappedCost = Math.min(Math.max(costCents, 0), expectedCostCents);
  const done = finished ? 1 : expectedCostCents > 0 ? cappedCost / expectedCostCents : null;
  const earnedCents = !priceCents || done === null ? null : done === 1 ? priceCents : roundConverted(priceCents * cappedCost / expectedCostCents);
  const finalCostCents = finished ? costCents : Math.max(costCents, expectedCostCents);
  return {
    project, priceCents, expectedCostCents, costCents, billedCents, done, earnedCents,
    aheadCents: earnedCents === null ? null : billedCents - earnedCents,
    expectedProfitCents: earnedCents === null ? null : priceCents - finalCostCents,
    overCost: !finished && expectedCostCents > 0 && costCents > expectedCostCents,
  };
}

/** Projects at work, and finished ones that have figures; archived ones only when asked for. */
export function workInProgress(projects: readonly Project[], results: Readonly<Record<string, ProjectResult>>, archived = false): WorkInProgressRow[] {
  return projects.filter(p => p.status !== 'archived' || archived)
    .map(p => workInProgressRow(p, results[p.id]))
    .filter(r => r.project.status === 'active' || r.priceCents || r.costCents || r.billedCents)
    .sort((a, b) => a.project.name.localeCompare(b.project.name));
}

/** Only projects whose price and expected cost are known count, so every column adds up the same projects. */
export function workInProgressTotals(rows: readonly WorkInProgressRow[]) {
  const total = { count: 0, priceCents: 0, expectedCostCents: 0, costCents: 0, billedCents: 0, earnedCents: 0, aheadCents: 0, notBilledCents: 0, expectedProfitCents: 0 };
  for (const r of rows) {
    if (r.earnedCents === null || r.aheadCents === null || r.expectedProfitCents === null) continue;
    total.count += 1;
    total.priceCents += r.priceCents; total.expectedCostCents += r.expectedCostCents; total.costCents += r.costCents;
    total.billedCents += r.billedCents; total.earnedCents += r.earnedCents; total.expectedProfitCents += r.expectedProfitCents;
    if (r.aheadCents > 0) total.aheadCents += r.aheadCents; else total.notBilledCents -= r.aheadCents;
  }
  return total;
}
