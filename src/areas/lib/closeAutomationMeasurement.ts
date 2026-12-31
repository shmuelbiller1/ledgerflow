/**
 * #1319 month-end close automation measurement.
 *
 * One definition, reused from the Month-End Close screen: `computeNoTouchRate` in
 * `src/lib/practiceAutomation.ts`. This module only adds month-scoped aggregation across
 * workspaces and reports the exclusions separately. It never invents a percentage: with zero
 * bank-feed lines in scope the rate is `null`, not 0% or 100%.
 */
import type { Transaction } from '../types';
import { computeNoTouchRate, type BankLineForNoTouch } from './practiceAutomation';

export const CLOSE_AUTOMATION_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function assertCloseAutomationMonth(month: string): string {
  if (!CLOSE_AUTOMATION_MONTH.test(month)) throw new Error('Month must be YYYY-MM');
  return month;
}

export interface CloseAutomationWorkspaceInput {
  workspaceId: string;
  workspaceName?: string;
  bankLines: readonly BankLineForNoTouch[];
  transactions: readonly Transaction[];
}

export interface CloseAutomationWorkspaceResult {
  workspaceId: string;
  workspaceName: string;
  month: string;
  noTouchCount: number;
  totalBankLines: number;
  /** Null for an empty sample (never a fabricated 0% or 100%). */
  ratePercent: number | null;
  editedAfterRuleCount: number;
  pendingCount: number;
  /** Lines in the month marked ignored, excluded or dismissed. They stay in the denominator above. */
  excludedCount: number;
}

export interface CloseAutomationSummary {
  month: string;
  workspaceCount: number;
  /** Workspaces whose month has at least one bank-feed line. */
  withDataWorkspaces: number;
  noTouchCount: number;
  totalBankLines: number;
  ratePercent: number | null;
  editedAfterRuleCount: number;
  pendingCount: number;
  excludedCount: number;
  workspaces: CloseAutomationWorkspaceResult[];
}

const excludedStatuses = new Set(['ignored', 'excluded', 'dismissed']);

/** Measure one workspace's month using the same no-touch rule the close screen shows. */
export function measureCloseAutomationWorkspace(
  input: CloseAutomationWorkspaceInput,
  month: string,
): CloseAutomationWorkspaceResult {
  assertCloseAutomationMonth(month);
  const scoped = input.bankLines.filter(line => String(line.date || '').slice(0, 7) === month);
  const metrics = computeNoTouchRate(input.bankLines, input.transactions, month);
  const excludedCount = scoped.filter(line => excludedStatuses.has(String(line.status || '').toLowerCase())).length;
  return {
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName || input.workspaceId,
    month,
    noTouchCount: metrics.noTouchCount,
    totalBankLines: metrics.totalBankLines,
    ratePercent: metrics.ratePercent,
    editedAfterRuleCount: metrics.editedAfterRuleCount,
    pendingCount: metrics.pendingCount,
    excludedCount,
  };
}

/** Add workspace results into one month summary without redefining the rate. */
export function aggregateCloseAutomation(
  month: string,
  workspaces: readonly CloseAutomationWorkspaceResult[],
): CloseAutomationSummary {
  assertCloseAutomationMonth(month);
  const noTouchCount = workspaces.reduce((sum, w) => sum + w.noTouchCount, 0);
  const totalBankLines = workspaces.reduce((sum, w) => sum + w.totalBankLines, 0);
  return {
    month,
    workspaceCount: workspaces.length,
    withDataWorkspaces: workspaces.filter(w => w.totalBankLines > 0).length,
    noTouchCount,
    totalBankLines,
    ratePercent: totalBankLines > 0 ? Math.round((noTouchCount / totalBankLines) * 1000) / 10 : null,
    editedAfterRuleCount: workspaces.reduce((sum, w) => sum + w.editedAfterRuleCount, 0),
    pendingCount: workspaces.reduce((sum, w) => sum + w.pendingCount, 0),
    excludedCount: workspaces.reduce((sum, w) => sum + w.excludedCount, 0),
    workspaces: [...workspaces],
  };
}
