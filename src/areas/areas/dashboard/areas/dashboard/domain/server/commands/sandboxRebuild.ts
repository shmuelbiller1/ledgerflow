import type { RequestUser } from '../auth/requestUser';
import { FirestoreError } from '../db/firestore';
import { refKey } from '../db/pg/commandStage';
import type { DraftPhase } from '../db/pg/sandboxBatch';
import { clearDraft, draftWritableTables, saveStep, type StoredStep } from '../db/pg/sandboxReviewStore';
import { isRetryable } from '../db/pg/sql';
import { CommandRefusal, errorOutcome } from '../utils/commandExecutor';
import { requestPayloadHash } from '../utils/idempotency';
import { closedMonthFacts, closedMonthPreview } from './closedMonthStep';
import { prepareDraftStep, stepCommand, stepRisk } from './sandboxStepCommands';

export interface ReviewActor { user: RequestUser; workspaceId: string; sandboxId: string; workspace: Record<string, unknown> }
export type StepIntent = Pick<StoredStep, 'id' | 'position' | 'command' | 'input'>;

/** Commands that settle posted balances; one does not depend on another waiting settlement's overlay row.
 * A write-off settles the posted balance the same way (TB-21 keeps its counters apart from paid, and
 * postedState restores them from the posted row), so its reversal is in the set for the same reason. */
const BALANCE_SETTLEMENTS = new Set([
  'payment.receive', 'payment.apply', 'payment.creditapply', 'payment.creditrefund', 'payment.creditsautoapply',
  'invoice.writeoff', 'invoice.writeoffreverse',
]);

export function parentsOf(step: StoredStep, earlier: readonly StoredStep[]): string[] {
  const paths = new Set(step.dependencies.map(refKey));
  const settlement = BALANCE_SETTLEMENTS.has(step.command);
  return earlier.filter(candidate => {
    if (candidate.position >= step.position) return false;
    const shared = candidate.dependencies.filter(dep => dep.written && paths.has(refKey(dep)));
    if (shared.length === 0) return false;
    // A settlement does not wait for another waiting settlement's overlay row when every shared record
    // already exists in the posted books. If the earlier step creates a record the later step uses,
    // the later step still needs that parent.
    const independent = settlement && BALANCE_SETTLEMENTS.has(candidate.command)
      && shared.every(dep => dep.baseVersion !== null);
    return !independent;
  }).map(candidate => candidate.id);
}

/** Known readers cannot be moved before, or left without, the steps that supplied their records. */
export function assertDraftOrder(prior: readonly StoredStep[], next: readonly StoredStep[]): void {
  const positions = new Map(next.map((row, index) => [row.id, index]));
  for (const step of next) {
    for (const parent of parentsOf(step, prior)) {
      if ((positions.get(parent) ?? Infinity) >= positions.get(step.id)!) {
        throw new CommandRefusal('Keep the required earlier step before its dependent step', 409, 'SANDBOX_DEPENDENCY_REQUIRED', { stepId: step.id, requires: parent });
      }
    }
  }
}

export function stepFailure(err: unknown, step: StepIntent): CommandRefusal {
  if (isRetryable(err)) throw err;
  if (err instanceof FirestoreError && err.code === 6) {
    return new CommandRefusal('A record for this step already exists', 409, 'DUPLICATE_RECORD', { stepId: step.id });
  }
  if (err instanceof FirestoreError && err.code === 5) {
    return new CommandRefusal('A required record could not be found', 409, 'NOT_FOUND', { stepId: step.id });
  }
  const refusal = errorOutcome(err, step.command);
  if (!refusal.ok && refusal.status < 500) return new CommandRefusal(refusal.message, refusal.status, refusal.code, { stepId: step.id });
  throw err;
}

export async function saveDraftStep(phase: DraftPhase, actor: ReviewActor, intent: StepIntent, ids: Map<string, string>): Promise<StoredStep> {
  const command = stepCommand(intent.command);
  const writable = new Set(await draftWritableTables(phase.runner));
  const { value, dependencies, allocatedIds } = await phase.stage({ ids, writable }, (db, tx) => prepareDraftStep(actor, db, tx, command, intent.input));
  return { ...intent, input: value.input, preview: { ...value.preview, allocatedIds }, dependencies,
    recordIds: dependencies.filter(ref => ref.written && !ref.fromOverlay && ref.baseVersion === null).map(({ collectionId, id }) => ({ collectionId, id })),
    state: 'pending', inverse: null, failureReason: null };
}

/**
 * A change an outside assistant wants in a closed month is not lost (docs/PLAN.md §22): it stays in the draft as a question,
 * written out. Every rebuild tries it again, so it can be accepted once a person opened the month or changed the date.
 */
export async function saveDraftStepOrQuestion(phase: DraftPhase, actor: ReviewActor, intent: StepIntent, ids: Map<string, string>): Promise<StoredStep> {
  await phase.runner.query('savepoint draft_new_step');
  try {
    const drafted = await saveDraftStep(phase, actor, intent, ids);
    await phase.runner.query('release savepoint draft_new_step');
    return drafted;
  } catch (err) {
    const failure = stepFailure(err, intent);
    if (failure.code !== 'PERIOD_LOCKED') throw err;
    await phase.runner.query('rollback to savepoint draft_new_step');
    await phase.runner.query('release savepoint draft_new_step');
    const { value: facts } = await phase.stage({ ids: new Map(), writable: new Set() },
      (db, tx) => closedMonthFacts(db, tx, intent.input, actor.workspaceId, actor.workspace));
    return { ...intent, preview: closedMonthPreview(stepCommand(intent.command), intent.input, facts), dependencies: [], recordIds: [],
      state: 'failed', inverse: null, failureReason: failure.message };
  }
}

/** Records nearly every step reads, and that change all the time for reasons of their own. */
const SHARED_RECORDS = new Set(['workspaces', 'chartAccounts']);

/**
 * What a person looked at: the change itself, its posting, and the records it touches. The settings of the books and the
 * accounts may move on without a new question while the outcome is exactly the same (docs/PLAN.md §22), also when an
 * account was still a draft and is now in the books. So may a record that the accepted steps of this same draft just wrote, in
 * this same saving: the invoice a payment settles is the very one the person looked at. A step of high risk (removing an
 * account) asks also then. Every other record it reads or writes may not: somebody changed the customer of an invoice, so a person looks again.
 */
const basisWith = (justMade: ReadonlySet<string>) => (step: StoredStep) => {
  const builds = justMade.size > 0 && stepRisk(step.command) !== 'high';
  const refs = step.dependencies.map(ref => {
    if (builds && justMade.has(refKey(ref))) return { ...ref, fromOverlay: false, baseVersion: 'accepted' };
    if (ref.written) return ref;
    if (SHARED_RECORDS.has(ref.collectionId) && (ref.fromOverlay || ref.baseVersion !== null)) return { ...ref, fromOverlay: false, baseVersion: 'shared' };
    return ref;
  }).filter(ref => !(ref.read && !ref.written && ref.fromOverlay && ref.baseVersion === null));
  return requestPayloadHash([step.input, refs, step.preview]);
};

async function retryDraftStep(phase: DraftPhase, actor: ReviewActor, step: StoredStep, strict: boolean, blocked: boolean): Promise<StoredStep> {
  if (blocked) return { ...step, state: 'failed', failureReason: 'An earlier required step could not be rebuilt' };
  await phase.runner.query('savepoint draft_replay_step');
  try {
    const rebuilt = await saveDraftStep(phase, actor, step, new Map(Object.entries(step.preview.allocatedIds)));
    // A newly initialized numbering series is shared state, not a permanent new-record reservation.
    const created = new Set(step.recordIds.filter(ref => ref.collectionId !== 'numberingSeries').map(refKey));
    if (rebuilt.dependencies.some(ref => ref.written && (ref.fromOverlay || ref.baseVersion !== null) && created.has(refKey(ref)))) {
      throw new CommandRefusal('A record for this step already exists', 409, 'DUPLICATE_RECORD');
    }
    if (step.preview.entityId && rebuilt.preview.entityId !== step.preview.entityId) {
      throw new CommandRefusal('Editing a step cannot change its record id', 409, 'SANDBOX_STEP_ID_CHANGED');
    }
    await phase.runner.query('release savepoint draft_replay_step');
    // what the rebuild cannot know: the first proposal, and the app that sent it
    const { originalInput, beforePerson, submittedApp, submittedAppId, submittedDraft } = step.preview;
    return { ...rebuilt, preview: { ...rebuilt.preview, ...(originalInput === undefined ? {} : { originalInput }), ...(beforePerson ? { beforePerson } : {}), ...(submittedApp ? { submittedApp, ...(submittedAppId ? { submittedAppId } : {}) } : {}), ...(submittedDraft ? { submittedDraft } : {}) } };
  } catch (err) {
    const failure = stepFailure(err, step);
    if (strict) throw failure;
    await phase.runner.query('rollback to savepoint draft_replay_step');
    await phase.runner.query('release savepoint draft_replay_step');
    const { closedMonth: _was, ...preview } = step.preview;
    return { ...step, preview: failure.code === 'PERIOD_LOCKED' ? { ...preview, closedMonth: true } : preview, state: 'failed', failureReason: failure.message };
  }
}

/** True when an edit changes only the bill's labels (project or any other dimension), compared with the input it replaces. */
function labelOnlyEdit(command: string, previousInput: unknown, currentInput: unknown): boolean {
  if (command !== 'bill.create') return false;
  const linesOf = (input: unknown) => {
    const splits = (input as { bill?: { splits?: unknown } } | null)?.bill?.splits;
    return Array.isArray(splits) ? splits as Array<{ accountId?: unknown }> : [];
  };
  // a label on a bill without lines adds one line without an account, which posts exactly as no line does
  const [line, ...others] = linesOf(currentInput);
  const lineForLabel = linesOf(previousInput).length === 0 && line !== undefined && others.length === 0 && !line.accountId;
  const withoutLabels = (input: unknown) => {
    const wrapper = input && typeof input === 'object' && !Array.isArray(input) ? { ...(input as Record<string, unknown>) } : undefined;
    const bill = wrapper && wrapper.bill && typeof wrapper.bill === 'object' && !Array.isArray(wrapper.bill) ? { ...(wrapper.bill as Record<string, unknown>) } : undefined;
    if (!wrapper || !bill) return input;
    delete bill.projectId;
    delete bill.dimensions;
    if (lineForLabel) delete bill.splits;
    if (Array.isArray(bill.splits)) bill.splits = bill.splits.map(row => ({ ...row, dimensions: undefined }));
    return { ...wrapper, bill };
  };
  return requestPayloadHash(previousInput) !== requestPayloadHash(currentInput)
    && requestPayloadHash(withoutLabels(previousInput)) === requestPayloadHash(withoutLabels(currentInput));
}

/**
 * Re-run commands, never copy overlay rows, even for a human edit or a version recheck. `strict` refuses the whole change when
 * a step stops working because of it; a step that already did not work before never holds up a change to another one.
 * `justMade` names the records written by the steps a person accepted in this same transaction.
 */
export async function rebuildDraft(phase: DraftPhase, actor: ReviewActor, steps: readonly StoredStep[], strict: boolean, edited: ReadonlyMap<string, unknown> = new Map(),
  justMade: ReadonlySet<string> = new Set()) {
  const basis = basisWith(justMade);
  await clearDraft(phase.runner);
  const changed = new Set<string>();
  const failed = new Set<string>();
  const rows: StoredStep[] = [];
  for (const step of steps) {
    const parents = parentsOf(step, steps);
    const fresh = await retryDraftStep(phase, actor, step, strict && (step.state !== 'failed' || edited.has(step.id)), parents.some(id => failed.has(id)));
    const editedHere = edited.has(step.id);
    const liveChanged = basis(step) !== basis(fresh) || parents.some(id => changed.has(id)) || (step.state === 'failed' && fresh.state !== 'failed') || (step.state !== 'failed' && fresh.state === 'failed');
    if (fresh.state === 'failed') failed.add(step.id);
    if (!editedHere && liveChanged) changed.add(step.id);
    if (fresh.state !== 'failed') {
      if (editedHere) {
        // A person already saw the new preview for this edit. A label-only change that keeps every
        // recorded figure leaves the step ready, unless the books had moved under it before the edit. A failed
        // non-document step fixed by an edit is ready too, but an effect-changing edit to a bill or
        // invoice still asks for a fresh explicit decision even when it recovers a failed step.
        const labelOnly = step.state !== 'needs-recheck' && labelOnlyEdit(step.command, edited.get(step.id), step.input)
          && requestPayloadHash(step.preview.accounts) === requestPayloadHash(fresh.preview.accounts);
        const fixedFailedNonDocument = step.state === 'failed' && step.command !== 'bill.create' && step.command !== 'invoice.create';
        fresh.state = labelOnly || fixedFailedNonDocument ? 'pending' : 'needs-recheck';
      } else if (liveChanged || step.state === 'needs-recheck') {
        fresh.state = 'needs-recheck';
      }
    }
    await saveStep(phase.runner, actor.sandboxId, fresh);
    rows.push(fresh);
  }
  return { rows, changed };
}
