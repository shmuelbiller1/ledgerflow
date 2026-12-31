/**
 * #1470 E14/E16/E18 (docs/PLAN.md §21, §22): recording prepared steps inside the owner's limits, one piece of code for
 * Flo and for outside apps. It does not know who asks: the caller hands over a holder, which says what the owner
 * allowed, reads that again under a lock in the saving transaction, and keeps the day's total.
 *
 * Recording goes through `reviewSandbox` accept, the same path a person's yes takes. What is outside the limits, or in
 * any doubt, stays as a draft.
 */
import type express from 'express';
import type { Firestore } from '../db/firestore';
import type { Runner } from '../db/pg/sql';
import { reviewSandbox, type SandboxReview, type SandboxReviewOptions } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { parentsOf } from '../commands/sandboxRebuild';
import { stepRisk } from '../commands/sandboxStepCommands';
import type { StoredStep } from '../db/pg/sandboxReviewStore';
import { CommandRefusal } from '../utils/commandExecutor';
import type { RecordingLimit } from '../../lib/scheduledWork';
import { postingLock, worldValuesOfPayload } from '../../lib/periodLock';
import { recordingGroupOf, recordingRuleOf, type CorrectionApp, type RecordingGroup, type RecordingWaitCode } from '../../lib/recordingRules';
import { correctionStepProblem, partnerChartAccounts, stepMayRecordAlone } from './partnerRecording';
import { assertAssistantWorldUnscoped, isAssistantWorldScoped } from './agentOperations';

/** What the owner allowed, as it stands now. */
export interface RecordingAllowance { limit: RecordingLimit; groups: readonly RecordingGroup[]; spentToday: number }

export interface RecordingHolder extends RecordingAllowance {
  workspaceId: string;
  sandboxId: string;
  home: string;
  workspace: Record<string, unknown>;
  /** the person in whose name the steps run, so their role is checked as if they pressed accept */
  request: express.Request;
  marks: NonNullable<SandboxReviewOptions['recording']>;
  /** Reads the switch again under a row lock inside the saving transaction. `null`: it no longer allows recording. */
  readAgain(runner: Runner): Promise<RecordingAllowance | null>;
  addToDay(runner: Runner, cents: number): Promise<void>;
}

/** A closed month, also one that owners may still post into: work dated there always waits for a person. */
function closedForAnyone(workspace: Record<string, unknown>, step: StoredStep): boolean {
  const date = step.preview.effectiveDate;
  return Boolean(date) && postingLock(String(date), workspace, '', worldValuesOfPayload(step.input, workspace)) !== null;
}

export interface WaitingStep { stepId: string; code: RecordingWaitCode; group: RecordingGroup | null; reason?: string }
export interface StepsInsideLimits { ids: string[]; converted: Map<string, number>; waiting: WaitingStep[] }

/** The connection a correction must belong to; Flo has none, so its corrections always wait for a person. */
function recorderApp(holder: RecordingHolder): CorrectionApp | undefined {
  return holder.marks.appId ? { appId: holder.marks.appId, ...(holder.marks.app ? { app: holder.marks.app } : {}) } : undefined;
}

/** Only steps the review says are ready, and never a step whose earlier required step is not recorded with it. */
function recordableIds(review: SandboxReview, allowed: ReadonlySet<string>): string[] {
  const ready = new Set(review.plan?.readyStepIds ?? []);
  const active = review.steps.filter(isUnresolved);
  // A changed draft is shown again with its refreshed revision. Confirming that revision accepts a step whose
  // effect changed, which the review marks needs-recheck until it is confirmed again.
  const reconfirmed = new Set(active.filter(step => step.state === 'needs-recheck').map(step => step.id));
  const kept = new Set([...allowed].filter(id => ready.has(id) || reconfirmed.has(id)));
  let dropped = true;
  while (dropped) {
    dropped = false;
    for (const id of [...kept]) {
      const step = active.find(row => row.id === id);
      if (!step || parentsOf(step, active).some(parent => !kept.has(parent))) { kept.delete(id); dropped = true; }
    }
  }
  return review.steps.map(step => step.id).filter(id => kept.has(id));
}

/** Which of `steps` may be recorded now, and why each of the others waits. */
export async function stepsInsideLimits(db: Firestore, holder: RecordingHolder, review: SandboxReview, steps: readonly StoredStep[],
  options: { now: number; alsoRecheck?: boolean }): Promise<StepsInsideLimits> {
  const allowed = new Set<string>();
  const converted = new Map<string, number>();
  const waits = new Map<string, WaitingStep>();
  const wait = (step: StoredStep, code: RecordingWaitCode, reason?: string) =>
    waits.set(step.id, { stepId: step.id, code, group: recordingGroupOf(step.command), ...(reason ? { reason } : {}) });
  if (isAssistantWorldScoped(holder.workspace)) {
    for (const step of steps) {
      if (isUnresolved(step)) wait(step, 'rule', 'Recording without a person is unavailable while an assistant world boundary is active.');
    }
    return { ids: [], converted, waiting: [...waits.values()] };
  }
  const accounts = await partnerChartAccounts(db, holder.workspaceId);
  const newParties = new Set<string>();
  const app = recorderApp(holder);
  for (const step of steps) {
    if (step.state !== 'pending' && !(options.alsoRecheck && step.state === 'needs-recheck')) {
      if (isUnresolved(step)) wait(step, 'unsure');
      continue;
    }
    if (closedForAnyone(holder.workspace, step)) { wait(step, 'rule'); continue; }
    // The shared corrections check runs here for every recorder, Flo included. Flo has no connection id
    // and marks its work `flo_record`, so its corrections still wait for a person.
    if (recordingRuleOf(step.command) === 'correction') {
      const problem = await correctionStepProblem(db, holder.workspaceId, step, app, { skipMissing: true });
      if (problem) { wait(step, 'rule', problem); continue; }
    }
    const answer = await stepMayRecordAlone(db, holder.workspaceId, holder.home, step, holder.limit, accounts,
      { now: options.now, groups: holder.groups, newParties, ...(app ? { app } : {}) });
    if (!answer.ok) { wait(step, answer.code ?? 'rule', answer.reason); continue; }
    allowed.add(step.id);
    converted.set(step.id, answer.convertedCents ?? 0);
    // a bill may name the vendor made just before it: both are recorded together, or the bill waits (`parentsOf`)
    if ((step.command === 'customer.create' || step.command === 'vendor.create') && step.preview.entityId) newParties.add(step.preview.entityId);
  }
  let spent = holder.spentToday;
  const perDay = holder.limit.askAbovePerDayCents;
  const inDay = new Set<string>();
  for (const id of recordableIds(review, allowed)) {
    const cents = converted.get(id) ?? 0;
    if (perDay && spent + cents > perDay) { wait(steps.find(step => step.id === id)!, 'day_total'); continue; }
    spent += cents;
    inDay.add(id);
  }
  // once more without the steps the day's total stopped, so nothing is recorded without what it needs
  const ids = recordableIds(review, inDay);
  for (const step of steps) if (allowed.has(step.id) && !ids.includes(step.id) && !waits.has(step.id)) wait(step, 'unsure');
  return { ids, converted, waiting: [...waits.values()] };
}

/**
 * Records the chosen steps through reviewSandbox accept, with the switch checked again inside the same transaction. The
 * entries carry the holder's marks, never a person's approval.
 */
export async function recordInsideLimits(db: Firestore, holder: RecordingHolder, review: SandboxReview, { ids, converted }: Pick<StepsInsideLimits, 'ids' | 'converted'>): Promise<string[]> {
  if (!ids.length) return [];
  assertAssistantWorldUnscoped(holder.workspace, 'recording');
  const stepOf = (id: string) => review.steps.find(step => step.id === id);
  const riskOf = (id: string) => stepRisk(stepOf(id)?.command ?? '');
  const normal = ids.filter(id => riskOf(id) !== 'high');
  const chunks: string[][] = [...(normal.length ? [normal] : []), ...ids.filter(id => riskOf(id) === 'high').map(id => [id])];
  const recorded: string[] = [];
  let revision = review.revision;
  for (const chunk of chunks) {
    const centsOf = (list: readonly string[]) => list.reduce((sum, id) => sum + (converted.get(id) ?? 0), 0);
    const guard = async (runner: Runner) => {
      const now = await holder.readAgain(runner);
      if (!now || now.limit.byUid !== holder.limit.byUid || now.limit.askAboveCents !== holder.limit.askAboveCents
        || now.limit.currency !== holder.limit.currency || now.limit.askAbovePerDayCents !== holder.limit.askAbovePerDayCents) {
        throw new CommandRefusal('The owner turned recording off or changed its limit', 409, 'RECORDING_NOT_ENABLED');
      }
      const app = recorderApp(holder);
      for (const id of chunk) {
        const step = stepOf(id);
        const group = recordingGroupOf(step?.command ?? '');
        if (!group || !now.groups.includes(group)) throw new CommandRefusal('This group of work waits for a person', 409, 'OUTSIDE_LIMITS');
        if (step) {
          const problem = await correctionStepProblem(db, holder.workspaceId, step, app);
          if (problem) throw new CommandRefusal(problem, 409, 'OUTSIDE_LIMITS');
        }
      }
      if (now.limit.askAbovePerDayCents && now.spentToday + centsOf(chunk) > now.limit.askAbovePerDayCents) {
        throw new CommandRefusal('This work is above the owner’s daily limit. It waits as a draft for a person.', 409, 'OUTSIDE_LIMITS');
      }
    };
    const afterAccepted = async (runner: Runner, acceptedIds: readonly string[]) => {
      const cents = centsOf(acceptedIds);
      if (cents > 0) await holder.addToDay(runner, cents);
    };
    const recheck = chunk.filter(id => stepOf(id)?.state === 'needs-recheck');
    const done = await reviewSandbox(holder.request, { workspaceId: holder.workspaceId, sandboxId: holder.sandboxId },
      { kind: 'accept', stepIds: chunk, revision, ...(recheck.length ? { confirmRechecked: recheck } : {}),
        ...(chunk.length === 1 && riskOf(chunk[0]!) === 'high' ? { confirmHighRisk: chunk[0]! } : {}) }, db, undefined,
      { guard, afterAccepted, recording: holder.marks });
    if (done.outcome === 'review-changed') {
      throw new CommandRefusal('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED');
    }
    revision = done.revision;
    recorded.push(...done.accepted);
  }
  return recorded;
}

/**
 * Records what is inside the limits, and then looks once more at the rest: a payment on an invoice made just before it
 * can only be judged (its currency, its rate) once that invoice is in the books. Every round reads the draft and the
 * limits again and ends when a round records nothing, so a step that waits for its own reason keeps waiting.
 */
export async function recordInRounds(db: Firestore, holder: RecordingHolder, first: SandboxReview, mine: (step: StoredStep) => boolean, now: number):
  Promise<{ recorded: string[]; waiting: WaitingStep[] }> {
  let review = first;
  let current = holder;
  const recorded: string[] = [];
  for (;;) {
    const steps = review.steps.filter(step => mine(step) && isUnresolved(step));
    const inside = await stepsInsideLimits(db, current, review, steps, { now });
    let done: string[];
    try { done = await recordInsideLimits(db, current, review, inside); }
    catch (error) {
      // the first round is refused as a whole; a later one leaves the rest as a draft
      if (!recorded.length || !(error instanceof CommandRefusal)) throw error;
      return { recorded, waiting: steps.map(step => ({ stepId: step.id, code: 'unsure', group: recordingGroupOf(step.command) })) };
    }
    recorded.push(...done);
    if (!done.length || done.length === steps.length) return { recorded, waiting: inside.waiting };
    current = { ...current, spentToday: current.spentToday + done.reduce((sum, id) => sum + (inside.converted.get(id) ?? 0), 0) };
    review = await reviewSandbox(holder.request, { workspaceId: holder.workspaceId, sandboxId: holder.sandboxId }, { kind: 'review' }, db);
  }
}
