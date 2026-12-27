import type { CommandRisk } from './types';
import type { StoredStep } from '../db/pg/sandboxReviewStore';
import type { DimensionDefinition } from '../../types';
import { resolveAccountRole } from '../../lib/accountUtils';
import { plainDimensionName } from '../../lib/dimensionUtils';
import { parentsOf } from './sandboxRebuild';
import type { MoneyField, MoneySummary, ReviewPlan, ReviewSelectionPlan, SkippedStep, SkipReason, StepCategory } from '../../lib/sandboxReviewContract';

const MONEY_FIELDS: MoneyField[] = ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'];

export interface PlanAccount {
  id: string;
  name?: string;
  type?: string;
  category?: string;
  subtype?: string;
  role?: string;
}

interface StepAmounts {
  currency: string;
  acceptedCents: number;
  payableCents: number;
  paidCents: number;
  cashCents: number;
  /** Fields this step's posting cannot establish (shown as unavailable). */
  unestablished: MoneyField[];
}

/**
 * The one server selection and eligibility calculation for the sandbox review. The review screen's
 * counts and the acceptance commit both call this pure helpers module, so a displayed count can never
 * disagree with what is accepted. It reads only the stored steps and the command risk function.
 */

export interface AcceptanceIntent {
  stepIds?: readonly string[];
  confirmRechecked?: readonly string[];
  confirmHighRisk?: string;
}

export interface PlanOptions {
  workspaceCurrency: string;
  riskOf: (command: string) => CommandRisk;
  revision?: string;
  /** Workspace chart accounts; used to classify cash lines in journal previews. */
  accounts?: readonly PlanAccount[];
  /** Workspace dimension configuration; only configured required dimensions keep a bill out of ready. */
  dimensions?: readonly DimensionDefinition[];
}

const INTERNAL_AREAS = new Set(['workspace', 'stages', 'alerts', 'savedlist', 'budget', 'journaltemplate']);

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function isRecordStep(step: StoredStep): boolean {
  return !INTERNAL_AREAS.has(step.command.split('.')[0] ?? '');
}

interface RequiredDimensionRule {
  dimensionId: string;
  name: string;
  /** Accounts whose lines need this dimension; null means every line of every posted entry. */
  accountIds: Set<string> | null;
  since: string;
}

/** The workspace's configured required dimensions: required labels and strict posting axes. */
function requiredDimensionRules(dimensions: readonly DimensionDefinition[] | undefined): RequiredDimensionRule[] {
  return (dimensions ?? []).flatMap(axis => {
    if (!axis || !axis.id || axis.id === 'category') return [];
    const everyLine = axis.onlyWhereUsed !== true && (axis.enforceOnPost === true || axis.role === 'attributed' || axis.role === 'self-balancing');
    const rule = axis.requiredOn;
    const name = plainDimensionName({ id: axis.id, name: axis.name || axis.id });
    if (rule && Array.isArray(rule.accountIds) && rule.accountIds.length > 0) {
      return [{ dimensionId: axis.id, name, accountIds: everyLine ? null : new Set(rule.accountIds), since: rule.since || '' }];
    }
    if (everyLine) return [{ dimensionId: axis.id, name, accountIds: null, since: '' }];
    return [];
  });
}

function billDimensionValue(bill: Record<string, unknown>, split: Record<string, unknown> | null, dimensionId: string): string {
  const splitDimensions = asObject(split?.dimensions);
  const fromLine = asText(splitDimensions?.[dimensionId]);
  if (fromLine) return fromLine;
  return dimensionId === 'project' ? asText(bill.projectId) : '';
}

/**
 * The names of the workspace's required dimensions that a bill proposal does not fill. A workspace with no
 * configured requirement returns an empty list, so a projectless bill is normally ready.
 */
export function missingBillDimensions(step: Pick<StoredStep, 'command' | 'input'>, dimensions: readonly DimensionDefinition[] | undefined): string[] {
  if (step.command !== 'bill.create') return [];
  const bill = asObject(asObject(step.input)?.bill);
  if (!bill) return [];
  const rules = requiredDimensionRules(dimensions);
  if (rules.length === 0) return [];
  const splits = Array.isArray(bill.splits)
    ? bill.splits.map(asObject).filter((row): row is Record<string, unknown> => row !== null)
    : [];
  const date = asText(bill.date ?? bill.issueDate).slice(0, 10);
  const missing: string[] = [];
  // a line that names no account posts to the default one, which this check does not know, so it needs the label as well
  for (const rule of rules) {
    if (rule.since && date && date < rule.since) continue;
    const relevant = splits.length > 0
      ? (rule.accountIds ? splits.filter(row => !asText(row.accountId) || rule.accountIds!.has(asText(row.accountId))) : splits)
      : [null];
    if (relevant.length > 0 && relevant.some(row => billDimensionValue(bill, row, rule.dimensionId) === '') && !missing.includes(rule.name)) {
      missing.push(rule.name);
    }
  }
  return missing;
}

/** Identity keys used to detect an exact or probable duplicate proposal. */
function identityKeys(step: StoredStep, workspaceCurrency: string): { strong: string[]; probable: string[] } {
  const wrapper = asObject(step.input);
  const doc = asObject(step.command === 'bill.create' ? wrapper?.bill : step.command === 'invoice.create' ? wrapper?.invoice : null);
  if (!doc) return { strong: [], probable: [] };
  const metadata = asObject(doc.metadata) ?? {};
  const strong: string[] = [];
  for (const key of ['sourceRef', 'sourceDocumentId', 'evidenceRef', 'externalId', 'messageId']) {
    const value = asText(metadata[key]);
    if (value) strong.push(`${step.command}:${key}:${value.toLowerCase()}`);
  }
  const party = asText(doc.vendorId) || asText(doc.customerId);
  const number = asText(doc.number).toLowerCase();
  const date = asText(doc.date) || asText(doc.issueDate);
  const currency = asText(doc.currency) || workspaceCurrency;
  const amount = typeof doc.amountCents === 'number' ? doc.amountCents : '';
  const project = asText(doc.projectId) || '(none)';
  const probable = party && number && date && amount !== ''
    ? [`${step.command}:${party}:${number}:${date}:${currency}:${amount}:${project}`]
    : [];
  return { strong, probable };
}

/** Later proposals that repeat an earlier proposal's evidence or probable identity. */
export function duplicateReasons(steps: readonly StoredStep[], workspaceCurrency: string): Map<string, { firstId: string; kind: 'same-evidence' | 'probable' }> {
  const firstStrong = new Map<string, string>();
  const firstProbable = new Map<string, string>();
  const duplicates = new Map<string, { firstId: string; kind: 'same-evidence' | 'probable' }>();
  // Accepted steps stay evidence anchors: accepting the original must not make its duplicate ready.
  for (const step of steps) {
    if (step.state !== 'accepted') continue;
    const keys = identityKeys(step, workspaceCurrency);
    for (const key of keys.strong) if (!firstStrong.has(key)) firstStrong.set(key, step.id);
    for (const key of keys.probable) if (!firstProbable.has(key)) firstProbable.set(key, step.id);
  }
  for (const step of steps) {
    if (!isUnresolved(step)) continue;
    const keys = identityKeys(step, workspaceCurrency);
    let hit: { firstId: string; kind: 'same-evidence' | 'probable' } | undefined;
    for (const key of keys.strong) {
      const first = firstStrong.get(key);
      if (first && first !== step.id) { hit = { firstId: first, kind: 'same-evidence' }; break; }
    }
    if (!hit) {
      for (const key of keys.probable) {
        const first = firstProbable.get(key);
        if (first && first !== step.id) { hit = { firstId: first, kind: 'probable' }; break; }
      }
    }
    if (hit) { duplicates.set(step.id, hit); continue; }
    for (const key of keys.strong) if (!firstStrong.has(key)) firstStrong.set(key, step.id);
    for (const key of keys.probable) if (!firstProbable.has(key)) firstProbable.set(key, step.id);
  }
  return duplicates;
}

export function isUnresolved(step: StoredStep): boolean {
  return step.state !== 'accepted' && step.state !== 'rejected' && step.state !== 'undone';
}

export interface Classification {
  category: StepCategory;
  reason?: SkipReason;
  message?: string;
}

export function classifySteps(steps: readonly StoredStep[], options: PlanOptions): {
  classes: Map<string, Classification>;
  duplicates: Map<string, { firstId: string; kind: 'same-evidence' | 'probable' }>;
} {
  const duplicates = duplicateReasons(steps, options.workspaceCurrency);
  const positionOf = new Map(steps.map(step => [step.id, step.position]));
  const classes = new Map<string, Classification>();
  for (const step of steps) {
    if (step.state === 'accepted' || step.state === 'rejected' || step.state === 'undone') {
      classes.set(step.id, { category: 'completed' });
    } else if (step.state === 'failed') {
      classes.set(step.id, { category: 'failed', reason: 'failed', message: step.failureReason || 'Could not be rebuilt' });
    } else if (missingBillDimensions(step, options.dimensions).length > 0) {
      classes.set(step.id, { category: 'needsInput', reason: 'dimension-required', message: `Choose ${missingBillDimensions(step, options.dimensions).join(', ')}` });
    } else if (duplicates.has(step.id)) {
      const duplicate = duplicates.get(step.id)!;
      const firstPosition = positionOf.get(duplicate.firstId) ?? '?';
      classes.set(step.id, {
        category: 'duplicates', reason: 'duplicate',
        message: duplicate.kind === 'same-evidence'
          ? `Duplicate: same evidence as step ${firstPosition}`
          : `Probable duplicate of step ${firstPosition}`,
      });
    } else if (options.riskOf(step.command) === 'high') {
      classes.set(step.id, { category: 'separateConfirmation', reason: 'high-risk', message: 'High-risk: confirm separately' });
    } else if (step.state === 'needs-recheck') {
      classes.set(step.id, { category: 'needsRecheck', reason: 'needs-recheck', message: 'Books changed: recheck' });
    } else if (step.command === 'invoice.email') {
      // "Accept all" would send what nobody opened: a person picks the emails they read, as many together as they like
      classes.set(step.id, { category: 'separateConfirmation', reason: 'read-first', message: 'An email: read it, then choose it to send it' });
    } else {
      classes.set(step.id, { category: 'ready' });
    }
  }
  return { classes, duplicates };
}

const MONEY_INPUT_KEYS = new Set(['amountCents', 'debitCents', 'creditCents', 'totalAmountCents', 'taxAmountCents']);

function hasMoneyInput(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 4) return false;
  if (Array.isArray(value)) return value.some(item => hasMoneyInput(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(([key, field]) => {
    if (typeof field === 'number' && field !== 0 && MONEY_INPUT_KEYS.has(key)) return true;
    return field !== null && typeof field === 'object' && hasMoneyInput(field, depth + 1);
  });
}

/** Authoritative posting lines from the preview, when the preview has them. */
function previewLedgerLines(step: StoredStep): Array<{ accountId: string; amountCents: number }> | null {
  if (!Array.isArray(step.preview.accounts)) return null;
  const lines = step.preview.accounts.flatMap(raw => {
    const line = asObject(raw);
    const accountId = asText(line?.accountId);
    const amountCents = typeof line?.amountCents === 'number' && Number.isFinite(line.amountCents) ? Math.round(line.amountCents) : Number.NaN;
    return accountId && Number.isFinite(amountCents) ? [{ accountId, amountCents }] : [];
  });
  return lines.length > 0 ? lines : null;
}

function cashAccountsOf(accounts: readonly PlanAccount[] | undefined): Set<string> {
  return new Set((accounts ?? []).filter(account => resolveAccountRole(account as never) === 'cash').map(account => account.id));
}

function currencyOfInput(wrapper: Record<string, unknown> | null, workspaceCurrency: string): string {
  const transaction = asObject(wrapper?.transaction);
  return asText(transaction?.currency) || asText(wrapper?.currency) || workspaceCurrency;
}

/**
 * Amounts by currency for one step. Documents and payments use their own rules; any other step with
 * authoritative preview posting lines reports the cash-account delta from those lines. A step with no
 * usable posting lines reports unavailable fields instead of a false zero.
 */
function amountsOf(step: StoredStep, workspaceCurrency: string, accounts: readonly PlanAccount[] | undefined): StepAmounts {
  const wrapper = asObject(step.input);
  const ledger = previewLedgerLines(step);
  const chartKnown = accounts !== undefined;
  const cashAccounts = cashAccountsOf(accounts);
  const cashDelta = (lines: Array<{ accountId: string; amountCents: number }>) =>
    lines.filter(line => cashAccounts.has(line.accountId)).reduce((sum, line) => sum + line.amountCents, 0);
  const knownDocument = step.command === 'bill.create' || step.command === 'invoice.create';
  if (knownDocument) {
    const doc = asObject(step.command === 'bill.create' ? wrapper?.bill : wrapper?.invoice);
    if (!doc) return { currency: workspaceCurrency, acceptedCents: 0, payableCents: 0, paidCents: 0, cashCents: 0, unestablished: [] };
    const currency = asText(doc.currency) || workspaceCurrency;
    const amount = typeof doc.amountCents === 'number' ? Math.max(0, Math.round(doc.amountCents)) : 0;
    const paid = typeof doc.amountPaidCents === 'number' ? Math.max(0, Math.round(doc.amountPaidCents)) : 0;
    const status = asText(doc.status);
    const posts = !['draft', 'void', 'cancelled', 'rejected'].includes(status);
    const cashCents = chartKnown && ledger ? cashDelta(ledger) : 0;
    if (step.command === 'bill.create') {
      return { currency, acceptedCents: amount, payableCents: posts ? Math.max(0, amount - paid) : 0, paidCents: paid, cashCents, unestablished: [] };
    }
    return { currency, acceptedCents: amount, payableCents: 0, paidCents: paid, cashCents, unestablished: [] };
  }
  if (step.command === 'payment.receive') {
    const amount = typeof wrapper?.amountCents === 'number' ? Math.max(0, Math.round(wrapper.amountCents)) : 0;
    const outgoing = typeof wrapper?.vendorId === 'string' && wrapper.vendorId.trim() !== '';
    const currency = asText(wrapper?.currency) || workspaceCurrency;
    return { currency, acceptedCents: amount, payableCents: 0, paidCents: amount, cashCents: outgoing ? -amount : amount, unestablished: [] };
  }
  if (ledger) {
    const currency = currencyOfInput(wrapper, workspaceCurrency);
    const acceptedCents = ledger.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
    if (!chartKnown) {
      return { currency, acceptedCents, payableCents: 0, paidCents: 0, cashCents: 0, unestablished: ['cashCents'] };
    }
    return { currency, acceptedCents, payableCents: 0, paidCents: 0, cashCents: cashDelta(ledger), unestablished: [] };
  }
  return {
    currency: currencyOfInput(wrapper, workspaceCurrency), acceptedCents: 0, payableCents: 0, paidCents: 0, cashCents: 0,
    unestablished: hasMoneyInput(step.input) ? [...MONEY_FIELDS] : [],
  };
}

export function summarizeAmounts(steps: readonly StoredStep[], workspaceCurrency: string, options: Pick<PlanOptions, 'accounts'> = {}): MoneySummary[] {
  const byCurrency = new Map<string, MoneySummary>();
  for (const step of steps) {
    const row = amountsOf(step, workspaceCurrency, options.accounts);
    const sum = byCurrency.get(row.currency) ?? {
      currency: row.currency, acceptedCents: 0, payableCents: 0, paidCents: 0, cashCents: 0,
      calculatedFields: [...MONEY_FIELDS], unestablishedFields: [], unestablishedStepIds: [],
    };
    sum.acceptedCents += row.acceptedCents;
    sum.payableCents += row.payableCents;
    sum.paidCents += row.paidCents;
    sum.cashCents += row.cashCents;
    for (const field of row.unestablished) {
      sum.calculatedFields = sum.calculatedFields.filter(name => name !== field);
      if (!sum.unestablishedFields.includes(field)) sum.unestablishedFields.push(field);
    }
    if (row.unestablished.length > 0 && !sum.unestablishedStepIds.includes(step.id)) sum.unestablishedStepIds.push(step.id);
    byCurrency.set(row.currency, sum);
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export function stepIdsOf(ids: readonly string[], active: readonly StoredStep[]): Set<string> {
  const found = new Set(ids);
  if (found.size !== ids.length || found.size === 0 || ids.some(id => !active.some(step => step.id === id))) {
    throw new CommandRefusalLite('Choose existing, distinct draft steps', 400, 'SANDBOX_SELECTION');
  }
  return found;
}

/** A refusal shape the service maps to its own CommandRefusal without this module importing the executor. */
export class CommandRefusalLite extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: unknown) {
    super(message);
    this.name = 'CommandRefusal';
  }
}

export interface AcceptancePlan {
  selected: StoredStep[];
  prerequisiteIds: string[];
  skipped: SkippedStep[];
  amounts: MoneySummary[];
  recordCount: number;
  stepCount: number;
}

/**
 * The single acceptance planning function. `highRiskGate` (the two-step confirmation rule) is passed
 * in so this module remains free of the route/service layer.
 */
export function planAcceptance(
  steps: readonly StoredStep[],
  intent: AcceptanceIntent,
  options: PlanOptions,
  highRiskGate: (selected: readonly StoredStep[], intent: AcceptanceIntent, riskOf: (command: string) => CommandRisk) => StoredStep[],
): AcceptancePlan {
  const active = steps.filter(isUnresolved);
  const byId = new Map(active.map(step => [step.id, step]));
  const { classes } = classifySteps(steps, options);
  const explicit = intent.stepIds ? stepIdsOf(intent.stepIds, active) : null;
  const confirmed = new Set(intent.confirmRechecked ?? []);
  const permitted = (step: StoredStep) => step.state === 'pending' || (step.state === 'needs-recheck' && explicit !== null && confirmed.has(step.id));
  const categoryOf = (step: StoredStep) => classes.get(step.id)?.category;
  const allReady = (step: StoredStep) => permitted(step) && categoryOf(step) === 'ready';
  const assertSelectable = (step: StoredStep) => {
    const row = classes.get(step.id);
    if (row?.category === 'duplicates') {
      throw new CommandRefusalLite(row.message || 'This step repeats earlier evidence', 409, 'SANDBOX_DUPLICATE_EXCLUDED', { stepId: step.id });
    }
    if (row?.category === 'needsInput') {
      throw new CommandRefusalLite(row.message || 'This step needs more information', 409, 'SANDBOX_INPUT_REQUIRED', { stepId: step.id });
    }
    if (!permitted(step) && explicit !== null && !explicit.has(step.id) && !step.failureReason) {
      // The person pressed Accept on another step: say which one it needs, or they cannot know what to open.
      const { position, preview: { title } } = step;
      throw new CommandRefusalLite(`This needs step ${position} first (${title}). The books changed after it was prepared: look at that step and accept it, then this one`,
        409, 'SANDBOX_RECHECK_REQUIRED', { stepId: step.id });
    }
    if (!permitted(step)) {
      throw new CommandRefusalLite(step.failureReason || 'Open and confirm the rechecked step before accepting', 409, 'SANDBOX_RECHECK_REQUIRED', { stepId: step.id });
    }
  };

  const chosen = new Set<string>();
  const explicitClosure = new Set<string>();
  for (const step of active) {
    if (explicit ? !explicit.has(step.id) : !permitted(step)) continue;
    const closure = new Set([step.id]);
    for (const predecessor of active.toReversed()) {
      if (closure.has(predecessor.id)) for (const parent of parentsOf(predecessor, active)) closure.add(parent);
    }
    if (explicit) {
      for (const id of closure) {
        const row = byId.get(id);
        if (row) assertSelectable(row);
      }
      for (const id of closure) { chosen.add(id); explicitClosure.add(id); }
    } else {
      if (!allReady(step)) continue;
      if ([...closure].every(id => { const row = byId.get(id); return row !== undefined && allReady(row); })) {
        for (const id of closure) chosen.add(id);
      }
    }
  }
  if (explicit) {
    // A selected step must not silently pull in an excluded parent.
    for (const id of explicitClosure) {
      const row = byId.get(id);
      if (row && categoryOf(row) !== 'ready' && categoryOf(row) !== 'needsRecheck') assertSelectable(row);
    }
  }
  const gated = highRiskGate(active.filter(step => chosen.has(step.id)), intent, options.riskOf);
  const kept = new Set(gated.map(step => step.id));
  const selected = active.filter(step => kept.has(step.id) && parentsOf(step, active).every(parent => kept.has(parent)));
  const selectedIds = new Set(selected.map(step => step.id));
  const prerequisiteIds = explicit
    ? [...explicitClosure].filter(id => selectedIds.has(id) && !explicit.has(id))
    : [];
  const skipped: SkippedStep[] = [];
  for (const step of active) {
    if (selectedIds.has(step.id)) continue;
    const row = classes.get(step.id);
    if (row && row.category !== 'ready') {
      skipped.push({ stepId: step.id, reason: row.reason ?? 'needs-recheck', message: row.message ?? 'Not ready' });
    } else if (explicit) {
      skipped.push({ stepId: step.id, reason: 'not-selected', message: 'Not selected' });
    } else {
      skipped.push({ stepId: step.id, reason: 'dependency', message: 'Depends on an earlier step that is not ready' });
    }
  }
  return {
    selected,
    prerequisiteIds,
    skipped,
    amounts: summarizeAmounts(selected, options.workspaceCurrency, options),
    recordCount: selected.filter(isRecordStep).length,
    stepCount: selected.length,
  };
}

/** The display plan: exact eligible counts, categories, amounts and reasons from the same classification. */
export function buildReviewPlan(steps: readonly StoredStep[], options: PlanOptions, highRiskGate: (selected: readonly StoredStep[], intent: AcceptanceIntent, riskOf: (command: string) => CommandRisk) => StoredStep[]): ReviewPlan {
  const { classes } = classifySteps(steps, options);
  const categories: ReviewPlan['categories'] = {
    ready: [], needsInput: [], duplicates: [], separateConfirmation: [], completed: [], needsRecheck: [], failed: [],
  };
  for (const step of steps) {
    const category = classes.get(step.id)?.category ?? 'ready';
    categories[category].push(step.id);
  }
  let all: AcceptancePlan | undefined;
  try {
    all = planAcceptance(steps, { stepIds: undefined }, options, highRiskGate);
  } catch {
    all = undefined;
  }
  const ready = all?.selected ?? [];
  // A step whose dependency closure includes an excluded step cannot be accepted on its own:
  // show it under Needs your input with its skipped reason instead of in the Ready group.
  if (all) {
    for (const row of all.skipped) {
      if (row.reason !== 'dependency') continue;
      categories.ready = categories.ready.filter(id => id !== row.stepId);
      if (!categories.needsInput.includes(row.stepId)) categories.needsInput.push(row.stepId);
    }
  }
  const plan: ReviewPlan = {
    revision: options.revision ?? '',
    readyStepIds: ready.map(step => step.id),
    readyRecordCount: ready.filter(isRecordStep).length,
    readyStepCount: ready.length,
    categories,
    skipped: all?.skipped ?? [],
    amounts: all?.amounts ?? [],
  };
  return plan;
}

/** Plan an explicit selection without committing it; used by the selection preview route and the screen. */
export function planSelection(steps: readonly StoredStep[], intent: AcceptanceIntent, options: PlanOptions, highRiskGate: (selected: readonly StoredStep[], intent: AcceptanceIntent, riskOf: (command: string) => CommandRisk) => StoredStep[]): ReviewSelectionPlan {
  const plan = planAcceptance(steps, intent, options, highRiskGate);
  return {
    stepIds: plan.selected.map(step => step.id),
    prerequisiteIds: plan.prerequisiteIds,
    recordCount: plan.recordCount,
    stepCount: plan.stepCount,
    skipped: plan.skipped,
    amounts: plan.amounts,
  };
}
