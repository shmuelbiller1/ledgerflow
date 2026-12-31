import { firstMonthRows } from '../locales/both/first-month';
export type FirstMonthStepId =
  | 'bank'
  | 'opening-balances'
  | 'first-invoice'
  | 'first-reconciliation'
  | 'first-vat-report';

export interface FirstMonthSignals {
  hasBankActivity: boolean;
  hasOpeningBalance: boolean;
  hasIssuedInvoice: boolean;
  hasReconciledStatement: boolean;
  hasTaxSetupOrReturn: boolean;
}

export interface FirstMonthStep {
  id: FirstMonthStepId;
  order: number;
  titleEn: string;
  titleHe: string;
  summaryEn: string;
  summaryHe: string;
  target: { tab: string; sub?: string };
  actionLabelEn: string;
  actionLabelHe: string;
  detectedDone: boolean;
  manualDone: boolean;
  done: boolean;
}

interface FirstMonthStepSpec {
  id: FirstMonthStepId;
  order: number;
  titleEn: string;
  titleHe: string;
  summaryEn: string;
  summaryHe: string;
  target: { tab: string; sub?: string };
  actionLabelEn: string;
  actionLabelHe: string;
  signal: keyof FirstMonthSignals;
}

const STEP_SPECS: readonly FirstMonthStepSpec[] = [
  {
    id: 'bank',
    order: 1,
    titleEn: firstMonthRows['firstMonthChecklist.bank.titleEn'].en,
    titleHe: firstMonthRows['firstMonthChecklist.bank.titleEn'].he,
    summaryEn: firstMonthRows['firstMonthChecklist.bank.summaryEn'].en,
    summaryHe: firstMonthRows['firstMonthChecklist.bank.summaryEn'].he,
    target: { tab: 'banking' },
    actionLabelEn: firstMonthRows['firstMonthChecklist.bank.actionLabelEn'].en,
    actionLabelHe: firstMonthRows['firstMonthChecklist.bank.actionLabelEn'].he,
    signal: 'hasBankActivity',
  },
  {
    id: 'opening-balances',
    order: 2,
    titleEn: firstMonthRows['firstMonthChecklist.opening-balances.titleEn'].en,
    titleHe: firstMonthRows['firstMonthChecklist.opening-balances.titleEn'].he,
    summaryEn: firstMonthRows['firstMonthChecklist.opening-balances.summaryEn'].en,
    summaryHe: firstMonthRows['firstMonthChecklist.opening-balances.summaryEn'].he,
    target: { tab: 'transactions' },
    actionLabelEn: firstMonthRows['firstMonthChecklist.opening-balances.actionLabelEn'].en,
    actionLabelHe: firstMonthRows['firstMonthChecklist.opening-balances.actionLabelEn'].he,
    signal: 'hasOpeningBalance',
  },
  {
    id: 'first-invoice',
    order: 3,
    titleEn: firstMonthRows['firstMonthChecklist.first-invoice.titleEn'].en,
    titleHe: firstMonthRows['firstMonthChecklist.first-invoice.titleEn'].he,
    summaryEn: firstMonthRows['firstMonthChecklist.first-invoice.summaryEn'].en,
    summaryHe: firstMonthRows['firstMonthChecklist.first-invoice.summaryEn'].he,
    target: { tab: 'sales' },
    actionLabelEn: firstMonthRows['firstMonthChecklist.first-invoice.actionLabelEn'].en,
    actionLabelHe: firstMonthRows['firstMonthChecklist.first-invoice.actionLabelEn'].he,
    signal: 'hasIssuedInvoice',
  },
  {
    id: 'first-reconciliation',
    order: 4,
    titleEn: firstMonthRows['firstMonthChecklist.first-reconciliation.titleEn'].en,
    titleHe: firstMonthRows['firstMonthChecklist.first-reconciliation.titleEn'].he,
    summaryEn: firstMonthRows['firstMonthChecklist.first-reconciliation.summaryEn'].en,
    summaryHe: firstMonthRows['firstMonthChecklist.first-reconciliation.summaryEn'].he,
    target: { tab: 'reconciliation' },
    actionLabelEn: firstMonthRows['firstMonthChecklist.first-reconciliation.actionLabelEn'].en,
    actionLabelHe: firstMonthRows['firstMonthChecklist.first-reconciliation.actionLabelEn'].he,
    signal: 'hasReconciledStatement',
  },
  {
    id: 'first-vat-report',
    order: 5,
    titleEn: firstMonthRows['firstMonthChecklist.first-vat-report.titleEn'].en,
    titleHe: firstMonthRows['firstMonthChecklist.first-vat-report.titleEn'].he,
    summaryEn: firstMonthRows['firstMonthChecklist.first-vat-report.summaryEn'].en,
    summaryHe: firstMonthRows['firstMonthChecklist.first-vat-report.summaryEn'].he,
    target: { tab: 'reports', sub: 'tax-liability' },
    actionLabelEn: firstMonthRows['firstMonthChecklist.first-vat-report.actionLabelEn'].en,
    actionLabelHe: firstMonthRows['firstMonthChecklist.first-vat-report.actionLabelEn'].he,
    signal: 'hasTaxSetupOrReturn',
  },
];

export function firstMonthStorageKey(userId: string | null | undefined, workspaceId: string | null | undefined): string {
  return `lf_first_month_v1:${userId || 'guest'}:${workspaceId || 'default'}`;
}

export function loadFirstMonthManualState(
  userId: string | null | undefined,
  workspaceId: string | null | undefined,
): Partial<Record<FirstMonthStepId, boolean>> {
  try {
    const raw = localStorage.getItem(firstMonthStorageKey(userId, workspaceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Partial<Record<FirstMonthStepId, boolean>> = {};
    for (const spec of STEP_SPECS) {
      const val = (parsed as Record<string, unknown>)[spec.id];
      if (typeof val === 'boolean') out[spec.id] = val;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveFirstMonthStep(
  userId: string | null | undefined,
  workspaceId: string | null | undefined,
  stepId: FirstMonthStepId,
  done: boolean,
): Partial<Record<FirstMonthStepId, boolean>> {
  const current = loadFirstMonthManualState(userId, workspaceId);
  const next: Partial<Record<FirstMonthStepId, boolean>> = { ...current, [stepId]: done };
  // Let the caller report storage failures instead of displaying an unsaved checkmark.
  localStorage.setItem(firstMonthStorageKey(userId, workspaceId), JSON.stringify(next));
  return next;
}

/**
 * #1226: the marks as stored on the person's profile, for one workspace. Same shape as the browser
 * copy, so the screen reads one value and the browser copy is only the offline fallback. Anything on
 * the row that is not a known step id and a boolean is ignored, never displayed.
 */
export function profileFirstMonthManualState(profile: unknown, workspaceId: string | null | undefined): Partial<Record<FirstMonthStepId, boolean>> {
  const stored = (profile as { firstMonthProgress?: unknown } | null | undefined)?.firstMonthProgress;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
  const forBook = (stored as Record<string, unknown>)[workspaceId || ''];
  if (!forBook || typeof forBook !== 'object' || Array.isArray(forBook)) return {};
  const out: Partial<Record<FirstMonthStepId, boolean>> = {};
  for (const spec of STEP_SPECS) {
    const val = (forBook as Record<string, unknown>)[spec.id];
    if (typeof val === 'boolean') out[spec.id] = val;
  }
  return out;
}

/** The marks stored on the profile for this book; when the profile has none, the browser's. */
export function firstMonthManualState(
  profile: unknown,
  userId: string | null | undefined,
  workspaceId: string | null | undefined,
): Partial<Record<FirstMonthStepId, boolean>> {
  const stored = (profile as { firstMonthProgress?: unknown } | null | undefined)?.firstMonthProgress;
  const hasBook = !!stored && typeof stored === 'object' && !Array.isArray(stored)
    && !!(stored as Record<string, unknown>)[workspaceId || ''];
  return hasBook ? profileFirstMonthManualState(profile, workspaceId) : loadFirstMonthManualState(userId, workspaceId);
}

export function evaluateFirstMonthChecklist(
  signals: FirstMonthSignals,
  manual: Partial<Record<FirstMonthStepId, boolean>>,
): { steps: FirstMonthStep[]; completedCount: number; totalCount: number } {
  const steps: FirstMonthStep[] = STEP_SPECS.map(spec => {
    const detectedDone = Boolean(signals[spec.signal]);
    const manualDone = Boolean(manual[spec.id]);
    return {
      id: spec.id,
      order: spec.order,
      titleEn: spec.titleEn,
      titleHe: spec.titleHe,
      summaryEn: spec.summaryEn,
      summaryHe: spec.summaryHe,
      target: spec.target,
      actionLabelEn: spec.actionLabelEn,
      actionLabelHe: spec.actionLabelHe,
      detectedDone,
      manualDone,
      done: detectedDone || manualDone,
    };
  });
  return {
    steps,
    completedCount: steps.filter(step => step.done).length,
    totalCount: steps.length,
  };
}
