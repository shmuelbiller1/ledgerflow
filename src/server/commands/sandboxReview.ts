import { randomUUID } from 'node:crypto';
import { withEntryOrigin, withRecordedAlone } from '../utils/entryOriginContext';
import { markTurnDraft, type TurnExecution } from '../services/assistantTurnExecution';
import { decisionsIn, recordCorrections, recordOutcome, type RuleOffer } from '../services/rememberedDecisions';
import type { Request } from 'express';
import { assistantClaims } from '../auth/assistantToken';
import { personIsSuspendedOnRunner } from '../../areas/platform/server/personSuspension';
import { meetsTwoStep, requestUser, type RequestUser } from '../auth/requestUser';
import { getDb, isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { validateSandboxId } from '../db/pg/sandbox';
import { sandboxBatch, type SandboxBatch } from '../db/pg/sandboxBatch';
import { boundWorkspace, clearDraft, createBinding, keepDraftOpen, draftBytes, isUnresolved, lockBinding, MAX_PENDING_STEPS, ownsOpenSandbox, saveStep, stepsOf, updateBinding, type StoredStep } from '../db/pg/sandboxReviewStore';
import { draftLimitsInForce, draftWindows } from '../../areas/connect-ai/domain/partnerDraftLimits';
import { AGENT_DRAFT_USAGE_COLLECTION } from '../../lib/agentPartnerContract';
import { buildReviewPlan, planAcceptance, planSelection, summarizeAmounts, CommandRefusalLite, type AcceptanceIntent, type PlanAccount } from './sandboxReviewPlan';
import type { DimensionDefinition } from '../../types';
import { reportFilterLabels } from '../../lib/dimensionUtils';
import { losesPaymentCurrency, protectedMetadata, withBillFields, type ReviewBulkPatch, type ReviewContext, type ReviewReceipt, type ReviewSelectionPlan, type SandboxReview as ReviewResponse } from '../../lib/sandboxReviewContract';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { assertWorkspaceActiveForCommand, CommandRefusal, runCommandAfterCommit, runRegisteredCommand, type CommandAfterCommit } from '../utils/commandExecutor';
import { commandRegistry } from './defaultRegistry';
import type { CommandExecutionOutcome } from './types';
import { requestPayloadHash } from '../utils/idempotency';
import { refKey } from '../db/pg/commandStage';
import { assertDraftOrder, rebuildDraft, saveDraftStep, saveDraftStepOrQuestion, stepFailure, type ReviewActor } from './sandboxRebuild';
import { replayReviewedStep, safeSandboxInverse, stepCommand, stepRisk } from './sandboxStepCommands';
import type { CommandRisk } from './types';
import type { Runner } from '../db/pg/sql';
import type { EntryOrigin } from '../../lib/entryOrigin';
import { recordingRuleOf } from '../../lib/recordingRules';
import { correctionOwnWorkProblem, correctionReadWithRunner } from '../services/recordingCorrections';
import { assertAssistantWorldUnscoped } from '../services/agentOperations';

export interface SandboxReviewOptions {
  /** Checked inside the same transaction, before the accepted steps run: turning a switch off or a revocation stops it. */
  guard?: (runner: Runner) => Promise<void>;
  /** E14/E16: the entries say they were recorded through this connection, never that a person approved them. */
  recording?: Pick<EntryOrigin, 'app' | 'appId' | 'through' | 'switchedOnBy'> & { via: 'app_record' | 'flo_record'; recordedAlone?: boolean };
  /** Runs in the same transaction only after the selected steps are saved, so bookkeeping such as the day total stays with saved work. */
  afterAccepted?: (runner: Runner, acceptedIds: readonly string[]) => Promise<void>;
  /** An app's `add-batch` that is only tried: everything runs, a draft is opened when there is none, and the transaction is undone. */
  tryOut?: boolean;
}

/** Ends a try-out: thrown inside the transaction, so nothing of it stays, and caught by `trySteps`. */
class TriedOut extends Error {
  constructor(readonly steps: StoredStep[]) { super('Tried out'); }
}

export interface SandboxReview extends Omit<ReviewResponse, 'steps'> {
  steps: StoredStep[];
}

/** Adapter so the pure planner calls the service's two-step high-risk gate without importing it. */
function planGate(selected: readonly StoredStep[], intent: AcceptanceIntent, riskOf: (command: string) => CommandRisk): StoredStep[] {
  return highRiskGate(selected, intent as Extract<SandboxReviewIntent, { kind: 'accept' }>, riskOf);
}

type Revision = { revision: string };
export type SandboxReviewIntent =
  | { kind: 'add'; command: string; input: unknown; stepId?: string }
  /**
   * FLO-12: one turn's whole batch ("match these 12 bank lines", "send all the overdue reminders") becomes
   * separate reviewable steps, so the person accepts, edits or drops each one on its own. Each entry is
   * drafted exactly as a single add would be — same admission, same role and effect checks, same overlay
   * transaction — and an entry that cannot be drafted refuses the whole call and leaves nothing behind.
   */
  /** `draftId`: an outside assistant's own call; its steps are added once however often it is sent. Read only for a partner grant. */
  | { kind: 'add-batch'; steps: readonly { command: string; input: unknown; stepId?: string }[]; draftId?: string }
  | { kind: 'review' }
  | ({ kind: 'edit'; stepId: string; input: unknown } & Revision)
  | ({ kind: 'edit-many'; stepIds: readonly string[]; patch: ReviewBulkPatch } & Revision)
  | ({ kind: 'reorder'; stepIds: readonly string[] } & Revision)
  | ({ kind: 'reject'; stepIds?: readonly string[] } & Revision)
  | ({ kind: 'accept'; stepIds?: readonly string[]; confirmRechecked?: readonly string[]; confirmHighRisk?: string } & Revision);

/**
 * SBX-1 requirement 5: a high-risk step is accepted on its own, in two steps.
 *
 * "Accept all" skips it; a selection naming it must name it alone, and must name it a second time as
 * `confirmHighRisk` — the first call answers 409 SANDBOX_HIGH_RISK_CONFIRM with the step's preview, the
 * screen shows the preview and asks again, and only the second call applies. The high-risk flag is the
 * command's own (`risk: 'high'`, the same one the command router asks a second factor for), so admitting
 * such a command as a step later does not need a second rule here. Pure, so it is tested on its own.
 */
export function highRiskGate(selected: readonly StoredStep[], intent: Extract<SandboxReviewIntent, { kind: 'accept' }>,
  riskOf: (command: string) => CommandRisk): StoredStep[] {
  const highRisk = selected.filter(step => riskOf(step.command) === 'high');
  if (highRisk.length === 0) return [...selected];
  if (!intent.stepIds) return selected.filter(step => riskOf(step.command) !== 'high');
  const [step] = highRisk;
  if (highRisk.length > 1 || selected.length > 1) {
    throw new CommandRefusal('Accept a high-risk step on its own', 409, 'SANDBOX_HIGH_RISK_ALONE', { stepId: step.id });
  }
  if (intent.confirmHighRisk !== step.id) {
    throw new CommandRefusal(`Confirm "${step.preview.title}" to apply it`, 409, 'SANDBOX_HIGH_RISK_CONFIRM', { stepId: step.id, preview: step.preview });
  }
  return [step];
}

type Scope = { workspaceId: string; sandboxId: string };

function userLabel(user: RequestUser): string {
  return user.email || user.displayName || user.uid;
}

function person(req: Request, options: { allowAgentGrant?: boolean } = {}): RequestUser {
  const user = requestUser(req);
  if (!user?.uid) throw new CommandRefusal('Sign in required', 401, 'UNAUTHENTICATED');
  if (user.usedApiKeyId || user.developerWorkspaceId || (user.agentGrantId && !options.allowAgentGrant)) {
    throw new CommandRefusal('Only a signed-in person can manage a sandbox', 403, 'PERSON_ONLY');
  }
  return { ...user, admin: false };
}

/**
 * Section E: a partner grant may only draft into the person's sandbox: one bill proposal, or the actions its
 * connection may prepare (E12, agentPrepare.ts). It can never accept, edit, reorder, reject or undo, even in its own sandbox. The live grant is checked
 * again here so a revoked grant cannot finish a draft started just before revocation. Returns the app's
 * name from that grant, never from the request, so the review can say who sent the step.
 */
async function assertPartnerMayDo(user: RequestUser, intent: SandboxReviewIntent, db: Firestore, workspaceId: string): Promise<{ submittedApp: string; submittedAppId: string } | undefined> {
  if (!user.agentGrantId) return undefined;
  const prepares = intent.kind === 'add-batch' && Boolean(intent.draftId);
  if (!prepares && (intent.kind !== 'add' || intent.command !== 'bill.create')) {
    throw new CommandRefusal('A partner grant can only prepare drafts for the person to review', 403, 'PARTNER_CANNOT_COMMIT');
  }
  if (typeof user.agentGrantVersion !== 'number') {
    throw new CommandRefusal('This partner grant is no longer active', 401, 'AGENT_GRANT_REVOKED');
  }
  try {
    const { assertAgentGrantUsable } = await import('../auth/agentGrant');
    const grant = await assertAgentGrantUsable(db, { grantId: user.agentGrantId, workspaceId, personId: user.uid, tokenVersion: user.agentGrantVersion });
    if (intent.kind === 'add-batch') {
      // TB-12 (#2086): the same limits the prepare route reads, checked again on the step the app really sent
      const { partnerMayPrepare, partnerStepRefusal } = await import('../services/agentPrepare');
      const beyond = intent.steps
        .map(step => ({ step, reason: partnerStepRefusal(step.command, step.input, grant.work) }))
        .find(row => row.reason !== null);
      if (beyond) throw new CommandRefusal(beyond.reason!, 403, 'PARTNER_CANNOT_COMMIT', { action: beyond.step.command });
      if (!grant.operations.includes('drafts.prepare') || intent.steps.some(step => !partnerMayPrepare(step.command, grant.work, step.input))) {
        throw new CommandRefusal('This connection cannot prepare that action', 403, 'PARTNER_CANNOT_COMMIT');
      }
    }
    return { submittedApp: grant.clientName, submittedAppId: grant.id };
  } catch (error) {
    const refusal = error as { message?: string; status?: number; code?: string; details?: unknown };
    if (refusal?.code && typeof refusal.status === 'number') {
      throw new CommandRefusal(refusal.message || 'This partner grant is no longer active', refusal.status, refusal.code, refusal.details);
    }
    throw error;
  }
}

/** The intents an assistant token may send: drafting only. Nothing here reaches the real books. */
const ASSISTANT_INTENTS: ReadonlySet<SandboxReviewIntent['kind']> = new Set(['add', 'add-batch', 'review', 'edit', 'reorder', 'reject']);

/** Which fields of a refused step were wrong, so an outside assistant can correct them; nothing of the books is in it. */
function inputProblems(err: unknown): { fields?: Array<{ field: string; problem: string }> } {
  const issues = (err as { issues?: unknown })?.issues ?? (err as { details?: unknown })?.details;
  if (!Array.isArray(issues)) return {};
  const fields = (issues as Array<{ path?: unknown; message?: unknown }>).filter(issue => Array.isArray(issue?.path) && typeof issue.message === 'string')
    .slice(0, 10).map(issue => ({ field: (issue.path as unknown[]).join('.'), problem: String(issue.message) }));
  return fields.length ? { fields } : {};
}

/** FLO-12: how many steps one batch call may draft at once. The sandbox itself holds MAX_PENDING_STEPS. */
export const MAX_BATCH_STEPS = 50;

/** FLO-12: the batch's own shape checks, before anything is drafted. Pure, so it is tested on its own. */
export function assertBatchShape(steps: readonly { command: string }[], pending: number, maxPendingSteps: number = MAX_PENDING_STEPS): void {
  if (steps.length === 0) throw new CommandRefusal('Give at least one step to draft', 400, 'SANDBOX_BATCH_EMPTY');
  if (steps.length > MAX_BATCH_STEPS) {
    throw new CommandRefusal(`Draft at most ${MAX_BATCH_STEPS} steps at once`, 400, 'SANDBOX_BATCH_TOO_LARGE', { max: MAX_BATCH_STEPS });
  }
  if (pending + steps.length > maxPendingSteps) {
    throw new CommandRefusal(`This sandbox has room for ${Math.max(0, maxPendingSteps - pending)} more unresolved steps`, 409, 'SANDBOX_STEP_LIMIT');
  }
}

/**
 * TB-18 (#2086) review: how many unresolved steps one sandbox holds. The ordinary 200 stays the rule; while a set of
 * books' first import is running, the queue it may leave is the one the first-import allowance promised (5,000
 * drafts), or a first import of hundreds would stop at 200 and the larger allowance would mean nothing. The number
 * is the books' own, read from the same counters the draft limits use — never a figure a caller sends.
 */
async function sandboxStepCap(db: Firestore, runner: Runner, workspaceId: string): Promise<number> {
  const { day } = draftWindows(Date.now());
  const { rows } = await runner.query<{ data: { firstImportDay?: string | null } }>(
    `select data from ${db.tableSource(AGENT_DRAFT_USAGE_COLLECTION)} where id = $1`, [workspaceId]);
  const stored = rows[0]?.data;
  // the allowance is running only when these books claimed it *today*; a books that never drafted has the ordinary cap
  const limits = draftLimitsInForce(stored?.firstImportDay ?? null, day);
  return Math.max(MAX_PENDING_STEPS, limits.waitingPause);
}

/**
 * An assistant principal (auth/assistantToken.ts) acts for the person inside the one sandbox its
 * token names. It may draft; it may not accept, undo, reject the whole sandbox or open another one.
 */
function assertAssistantMayDo(user: RequestUser, sandboxId: string, intent: SandboxReviewIntent): void {
  if (!user.assistantSandboxId) return;
  if (user.assistantSandboxId !== sandboxId) throw new CommandRefusal('This assistant token belongs to another sandbox', 403, 'ASSISTANT_SANDBOX_MISMATCH');
  if (!ASSISTANT_INTENTS.has(intent.kind) || (intent.kind === 'reject' && intent.stepIds === undefined)) {
    throw new CommandRefusal('Only the person can accept, undo or close a sandbox', 403, 'ASSISTANT_CANNOT_COMMIT');
  }
}

async function requireLiveAccess(db: Firestore, batch: SandboxBatch, user: RequestUser, workspaceId: string): Promise<Record<string, unknown>> {
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new CommandRefusal('Workspace ID is required', 400, 'WORKSPACE_REQUIRED');
  if (await personIsSuspendedOnRunner(db, batch.runner, user.uid)) {
    throw new CommandRefusal('This person has been suspended by the platform team', 403, 'ACCOUNT_SUSPENDED');
  }
  const workspace = await boundWorkspace(batch.runner, workspaceId);
  if (!workspace || !isWorkspaceMemberData(workspace, user, workspaceId) || !LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, user.uid))) {
    throw new CommandRefusal('You do not have write access to these books', 403, 'ROLE_REQUIRED');
  }
  if (!meetsTwoStep(workspace, user)) {
    throw new CommandRefusal('Sign in with two-step verification for these books', 403, 'TWO_STEP_REQUIRED');
  }
  assertWorkspaceActiveForCommand(workspace, 'sandbox.review');
  return workspace;
}

function currencyOf(workspace: Record<string, unknown> | undefined): string {
  return typeof workspace?.currency === 'string' ? workspace.currency : '';
}

const planAccounts = new WeakMap<object, readonly PlanAccount[]>();

async function planAccountsOf(db: Firestore, workspaceId: string, runner?: SandboxBatch['runner']): Promise<PlanAccount[]> {
  if (runner) {
    // Inside a batch transaction the caller's connection is the only one available; read on it.
    const { rows } = await runner.query<{ id: string; data: Record<string, unknown> }>(
      `select id, data from ${db.tableSource('chartAccounts')} where workspace_id = $1`, [workspaceId]);
    return rows.map(row => ({ ...row.data, id: row.id }) as PlanAccount);
  }
  const snap = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as PlanAccount);
}

function rememberPlanAccounts(workspace: Record<string, unknown> | undefined, accounts: readonly PlanAccount[]): void {
  if (workspace) planAccounts.set(workspace, accounts);
}

function planOptions(workspace: Record<string, unknown> | undefined, revision = '') {
  return {
    workspaceCurrency: currencyOf(workspace), riskOf: stepRisk, revision,
    ...(workspace ? { accounts: planAccounts.get(workspace) } : {}),
    dimensions: Array.isArray(workspace?.dimensions) ? workspace.dimensions as DimensionDefinition[] : undefined,
  };
}

function refusalOf(err: unknown): never {
  if (err instanceof CommandRefusalLite) throw new CommandRefusal(err.message, err.status, err.code, err.details);
  throw err;
}

function response(id: string, steps: StoredStep[], outcome: SandboxReview['outcome'] = 'review', accepted: string[] = [], skipped: string[] = [],
  options: { workspace?: Record<string, unknown>; personId?: string; submittedBy?: string | null; receipt?: Omit<ReviewReceipt, 'revision'>; freshAt?: string } = {}): SandboxReview {
  const revision = requestPayloadHash([id, steps]);
  const workspace = options.workspace;
  const plan = buildReviewPlan(steps, planOptions(workspace, revision), planGate);
  const context: ReviewContext = {
    workspaceName: typeof workspace?.name === 'string' ? workspace.name : null,
    currency: currencyOf(workspace),
    submittedBy: options.submittedBy ?? options.personId ?? null,
    source: 'assistant',
    freshAt: options.freshAt ?? new Date().toISOString(),
  };
  const review: SandboxReview = { id, revision, steps, outcome, accepted, skipped, plan, context };
  if (options.receipt) review.receipt = { ...options.receipt, revision };
  return review;
}

/** Internal person-only entry points. No public header, token or route can opt in. */
export async function openSandbox(req: Request, workspaceId: string, db: Firestore = getDb(), forApp = false): Promise<SandboxReview> {
  const user = person(req);
  if (user.assistantSandboxId) throw new CommandRefusal('Only the person can open a sandbox', 403, 'ASSISTANT_CANNOT_COMMIT');
  const binding = { id: randomUUID(), personId: user.uid, workspaceId };
  return db[sandboxBatch](async batch => {
    const workspace = await requireLiveAccess(db, batch, user, workspaceId);
    const created = await createBinding(batch.runner, binding, forApp);
    if (created === 'person-limit') throw new CommandRefusal('You already have three open sandboxes', 409, 'SANDBOX_LIMIT');
    if (created === 'workspace-limit') throw new CommandRefusal('This workspace is at its 50 MB sandbox storage limit', 409, 'SANDBOX_STORAGE_LIMIT');
    return response(binding.id, [], 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
  });
}

function stepIds(ids: readonly string[], steps: readonly StoredStep[]): Set<string> {
  const found = new Set(ids);
  if (found.size !== ids.length || found.size === 0 || ids.some(id => !steps.some(step => step.id === id))) {
    throw new CommandRefusal('Choose existing, distinct draft steps', 400, 'SANDBOX_SELECTION');
  }
  return found;
}

function acceptanceList(steps: StoredStep[], intent: Extract<SandboxReviewIntent, { kind: 'accept' }>, workspace: Record<string, unknown>) {
  try {
    return planAcceptance(steps, intent, planOptions(workspace), planGate);
  } catch (err) {
    return refusalOf(err);
  }
}

/** The person-safe editable view and server-calculated selection plan; never changes a draft or a book. */
export async function previewSandboxSelection(req: Request, scope: Scope,
  intent: { stepIds?: string[]; confirmRechecked?: string[]; revision?: string } = {}, db: Firestore = getDb()): Promise<SandboxReview> {
  const user = person(req);
  if (user.assistantSandboxId) throw new CommandRefusal('Only the person can plan a selection', 403, 'ASSISTANT_CANNOT_COMMIT');
  let id: string;
  try { id = validateSandboxId(scope.sandboxId); }
  catch { throw new CommandRefusal('Expected a sandbox id', 400, 'INVALID_SANDBOX_ID'); }
  const binding = { id, workspaceId: scope.workspaceId, personId: user.uid };
  const workspace = await boundWorkspace(db.pool, scope.workspaceId);
  if (!workspace || !isWorkspaceMemberData(workspace, user, scope.workspaceId) || !LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, user.uid))) {
    throw new CommandRefusal('You do not have write access to these books', 403, 'ROLE_REQUIRED');
  }
  if (!meetsTwoStep(workspace, user)) {
    throw new CommandRefusal('Sign in with two-step verification for these books', 403, 'TWO_STEP_REQUIRED');
  }
  assertWorkspaceActiveForCommand(workspace, 'sandbox.review');
  rememberPlanAccounts(workspace, await planAccountsOf(db, scope.workspaceId));
  if (!await ownsOpenSandbox(db.pool, binding)) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
  const all = await stepsOf(db.pool, id);
  const current = response(id, all, 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
  if (intent.revision && intent.revision !== current.revision) return { ...current, outcome: 'review-changed' };
  if (intent.stepIds) {
    try {
      const selected: ReviewSelectionPlan = planSelection(all,
        { stepIds: intent.stepIds, ...(intent.confirmRechecked ? { confirmRechecked: intent.confirmRechecked } : {}) },
        planOptions(workspace, current.revision), planGate);
      current.plan = { ...current.plan!, selected };
    } catch (err) { refusalOf(err); }
  }
  return current;
}

async function rebuild(batch: SandboxBatch, actor: ReviewActor, steps: StoredStep[], strict: boolean, justMade?: ReadonlySet<string>) {
  return batch.draft(actor.sandboxId, phase => rebuildDraft(phase, actor, steps, strict, undefined, justMade));
}

async function applySelection(batch: SandboxBatch, db: Firestore, actor: ReviewActor, all: StoredStep[], active: StoredStep[],
  intent: Extract<SandboxReviewIntent, { kind: 'accept' }>, callbacks: CommandAfterCommit[], recording?: SandboxReviewOptions['recording'],
  afterAccepted?: SandboxReviewOptions['afterAccepted']): Promise<SandboxReview> {
  const id = actor.sandboxId;
  const planned = acceptanceList(all, intent, actor.workspace);
  const selected = planned.selected;
  // A correction recorded by an app may touch only that app's own work. The target is read in this transaction
  // before any rebuild or save, so a change after the draft was shown is refused with the own-work sentence.
  if (recording) {
    for (const step of selected) {
      if (recordingRuleOf(step.command) !== 'correction') continue;
      const read = await correctionReadWithRunner(db, batch.runner, actor.workspaceId, step);
      if (read && !read.missing && read.entries.length > 0) {
        const problem = correctionOwnWorkProblem(read, { appId: recording.appId, app: recording.app });
        if (problem) throw new CommandRefusal(problem, 409, 'OUTSIDE_LIMITS', { stepId: step.id });
      }
    }
  }
  const { rows, changed } = await rebuild(batch, actor, active, false);
  if (selected.some(step => changed.has(step.id))) {
    return response(id, await stepsOf(batch.runner, id), 'review-changed', [], selected.map(step => step.id), { workspace: actor.workspace, personId: actor.user.uid, submittedBy: userLabel(actor.user) });
  }
  const accepted = new Set(selected.map(step => step.id));
  for (const step of rows.filter(row => accepted.has(row.id))) {
    const command = stepCommand(step.command);
    // exactly the tables the reviewed draft wrote; `expectedLive` then holds the replay to the same records
    // the gate's own record (`quotaMeters`, QT1) is bookkeeping written by the server beside the reviewed
    // writes, as the audit trail is — never a record of the step's own posting
    const writable = new Set([...step.dependencies.filter(ref => ref.written).map(ref => ref.collectionId), 'auditLogs', 'outboxEvents', 'quotaMeters', 'emailEvents']);
    try {
      const { value } = await batch.live({ ids: new Map(Object.entries(step.preview.allocatedIds)), writable,
        expectedLive: { workspaceId: actor.workspaceId, writes: step.dependencies.filter(ref => ref.written), creates: step.recordIds } },
      async (db, tx) => {
        const proposedBill = step.command === 'bill.create'
          ? (step.input as { bill?: { id?: string; metadata?: { partnerGrantId?: string } } } | undefined)?.bill : undefined;
        if (proposedBill?.id && proposedBill.metadata?.partnerGrantId) {
          const existing = await tx.get(db.collection('bills').doc(proposedBill.id));
          if (existing.exists && existing.data()?.workspaceId === actor.workspaceId) {
            throw new CommandRefusal('A bill for this evidence already exists; it was not overwritten', 409, 'EVIDENCE_ALREADY_PROPOSED', {
              existingBillId: proposedBill.id,
            });
          }
        }
        // Check again inside this step's saving transaction, after any earlier step in the same batch has run.
        // It runs for every recorder: Flo has no connection id and marks its work `flo_record`, so its corrections wait.
        if (recording && recordingRuleOf(step.command) === 'correction') {
          const read = await correctionReadWithRunner(db, batch.runner, actor.workspaceId, step);
          const problem = correctionOwnWorkProblem(read, { appId: recording.appId, app: recording.app });
          if (problem) throw new CommandRefusal(problem, 409, 'OUTSIDE_LIMITS', { stepId: step.id });
        }
        // an accepted draft says so on what it posts: whose draft, and which one. Recorded alone or through the app:
        // the owner's switch is the yes, so it is marked through the connection and never as a person's approval.
        const app = step.preview.submittedApp;
        const { recordedAlone, ...originRecording } = recording ?? {};
        const origin: Partial<EntryOrigin> = recording
          ? { ...originRecording, command: command.name, from: { kind: 'draft', id } }
          : { via: app ? 'app_draft' : 'flo_draft', ...(app ? { app, ...(step.preview.submittedAppId ? { appId: step.preview.submittedAppId } : {}) } : {}), command: command.name, from: { kind: 'draft', id } };
        const replayStep = () => withEntryOrigin(origin,
          () => replayReviewedStep(actor, db, tx, command, step.input, callbacks));
        const replay = await (recordedAlone ? withRecordedAlone(replayStep) : replayStep());
        const basis = (preview: typeof replay.preview) => requestPayloadHash([preview.entityId, preview.effectiveDate, preview.ledgerHash, preview.effects,
          // only a command that decides its posting without ledger rows adds anything: every other step's
          // basis is exactly what it was, so stored drafts are not all invalidated by this field
          ...(preview.postingBasis === undefined ? [] : [preview.postingBasis])]);
        if (basis(step.preview) !== basis(replay.preview)) {
          throw new CommandRefusal('The real step differs from the reviewed posting or delivery', 409, 'SANDBOX_POSTING_CHANGED');
        }
        return replay;
      });
      await saveStep(batch.runner, id, { ...step, ...value, state: 'accepted',
        preview: { ...value.preview, allocatedIds: step.preview.allocatedIds, ...(step.preview.beforePerson ? { changedByPerson: true as const } : {}), ...(step.preview.submittedApp ? { submittedApp: step.preview.submittedApp, ...(step.preview.submittedAppId ? { submittedAppId: step.preview.submittedAppId } : {}) } : {}), ...(step.preview.submittedDraft ? { submittedDraft: step.preview.submittedDraft } : {}) } });
    } catch (err) {
      throw stepFailure(err, step);
    }
  }
  // SBX-2 Part 3: the accepted choices join this workspace's remembered decisions, in the same transaction.
  // Work recorded by a switch is nobody's choice: an assistant must not learn from itself.
  const acceptedRows = rows.filter(row => accepted.has(row.id));
  if (!recording) await recordOutcome(batch.runner, actor.workspaceId, acceptedRows, 'accepted');
  const ruleOffers = recording ? [] : await namedOffers(batch.runner, db, actor.workspaceId, await recordCorrections(batch.runner, actor.workspaceId, acceptedRows));
  if (afterAccepted && accepted.size) await afterAccepted(batch.runner, [...accepted]);
  if (accepted.size) await rebuild(batch, actor, rows.filter(row => !accepted.has(row.id)), false,
    new Set(rows.filter(row => accepted.has(row.id)).flatMap(row => row.dependencies.filter(ref => ref.written).map(refKey))));
  const skipped = intent.stepIds ? [] : rows.filter(row => !accepted.has(row.id)).map(row => row.id);
  const final = await stepsOf(batch.runner, id);
  // The receipt reads the committed accepted rows (their live replay previews), never the pre-accept draft.
  const committedAccepted = final.filter(row => accepted.has(row.id));
  const delivery = committedAccepted.some(row => Array.isArray(row.preview.effects) && row.preview.effects.length > 0)
    ? 'pending' : 'none';
  const receipt: Omit<ReviewReceipt, 'revision'> = {
    sandboxId: id,
    decidedBy: actor.user.uid,
    decidedAt: new Date().toISOString(),
    accepted: [...accepted],
    skipped: planned.skipped,
    acceptedRecords: committedAccepted.filter(row => !['workspace', 'stages', 'alerts', 'savedlist', 'budget', 'journaltemplate'].includes(row.command.split('.')[0] ?? '')).length,
    acceptedSteps: committedAccepted.length,
    amounts: summarizeAmounts(committedAccepted, currencyOf(actor.workspace), planOptions(actor.workspace)),
    outcomes: committedAccepted.map(row => row.preview.title),
    delivery,
    empty: accepted.size === 0,
  };
  return { ...response(id, final, accepted.size ? 'accepted' : 'review', [...accepted], skipped, { workspace: actor.workspace, personId: actor.user.uid, receipt }),
    ...(ruleOffers.length ? { ruleOffers } : {}) };
}

/** The offer names the account as the person knows it. */
async function namedOffers(runner: Runner, db: Firestore, workspaceId: string, offers: RuleOffer[]): Promise<RuleOffer[]> {
  if (!offers.length) return offers;
  const { rows } = await runner.query<{ id: string; name: string | null }>(`select id, data->>'name' as name from ${db.tableSource('chartAccounts')} where workspace_id = $1 and id = any($2::text[])`,
    [workspaceId, offers.map(row => row.value)]);
  return offers.map(row => ({ ...row, valueName: rows.find(found => found.id === row.value)?.name || row.value }));
}

function documentOf(step: Pick<StoredStep, 'command' | 'input'>): Record<string, unknown> | undefined {
  const wrapper = step.input && typeof step.input === 'object' && !Array.isArray(step.input) ? step.input as Record<string, unknown> : undefined;
  const key = step.command === 'bill.create' ? 'bill' : step.command === 'invoice.create' ? 'invoice' : undefined;
  const doc = key && wrapper && wrapper[key] && typeof wrapper[key] === 'object' && !Array.isArray(wrapper[key]) ? wrapper[key] as Record<string, unknown> : undefined;
  return doc;
}

/** Editing a proposed document may never change its record id, workspace, command or source evidence. */
function assertEditableInput(step: StoredStep, next: unknown): void {
  if (losesPaymentCurrency(step.command, step.input, next)) {
    throw new CommandRefusal('Keep an amount on at least one document: the payment takes its currency from it. To leave it out, remove this step.', 409, 'SANDBOX_PAYMENT_CURRENCY', { stepId: step.id });
  }
  const protectedKeys = step.command === 'bill.create' || step.command === 'invoice.create';
  if (!protectedKeys) return;
  const before = documentOf(step);
  const wrapper = next && typeof next === 'object' && !Array.isArray(next) ? next as Record<string, unknown> : undefined;
  const key = step.command === 'bill.create' ? 'bill' : 'invoice';
  const after = wrapper && wrapper[key] && typeof wrapper[key] === 'object' && !Array.isArray(wrapper[key]) ? wrapper[key] as Record<string, unknown> : undefined;
  if (!before || !after) throw new CommandRefusal('The edited document is missing', 400, 'INVALID_INPUT', { stepId: step.id });
  const refuse = (field: string): never => { throw new CommandRefusal(`An edit cannot change ${field}`, 409, 'SANDBOX_PROTECTED_FIELD', { stepId: step.id, field }); };
  const newId = (): never => { throw new CommandRefusal('An edit cannot change the record id', 409, 'SANDBOX_STEP_ID_CHANGED', { stepId: step.id }); };
  if (typeof before.id === 'string' && before.id !== after.id) newId();
  if (step.preview.entityId && before.id !== after.id && after.id !== undefined) newId();
  if (typeof before.workspaceId === 'string' && before.workspaceId !== after.workspaceId) refuse('the workspace');
  const sourceBefore = protectedMetadata(before.metadata);
  const sourceAfter = protectedMetadata(after.metadata);
  if (requestPayloadHash(sourceBefore) !== requestPayloadHash(sourceAfter)) refuse('the source identity');
}

/** An edit keeps the first proposal, and the choices as they were before the person's part of it. An assistant changing its own draft starts that over. */
function editedPreview(step: StoredStep, byAssistant: boolean): StoredStep['preview'] {
  const { beforePerson, ...preview } = step.preview;
  return { ...preview, originalInput: preview.originalInput ?? step.input, ...(byAssistant ? {} : { beforePerson: beforePerson ?? decisionsIn(step.input) }) };
}

async function editDraft(batch: SandboxBatch, db: Firestore, actor: ReviewActor, all: StoredStep[], active: StoredStep[],
  intent: Extract<SandboxReviewIntent, { kind: 'edit' | 'edit-many' | 'reorder' | 'reject' }>, byAssistant = false): Promise<SandboxReview> {
  const id = actor.sandboxId;
  if (intent.kind === 'reject' && intent.stepIds === undefined) {
    await batch.draft(id, phase => clearDraft(phase.runner));
    for (const step of active) await saveStep(batch.runner, id, { ...step, state: 'rejected' });
    // the assistant removing its own draft is not the person's rejection
    if (!byAssistant) await recordOutcome(batch.runner, actor.workspaceId, active, 'rejected');
    return response(id, await stepsOf(batch.runner, id), 'closed', [], [], { workspace: actor.workspace, personId: actor.user.uid, submittedBy: userLabel(actor.user) });
  }
  if (intent.kind === 'edit') {
    stepIds([intent.stepId], active);
    const target = active.find(step => step.id === intent.stepId)!;
    assertEditableInput(target, intent.input);
    const previous = new Map<string, unknown>([[intent.stepId, target.input]]);
    const edited = active.map(step => step.id === intent.stepId
      ? { ...step, input: intent.input, preview: editedPreview(step, byAssistant) }
      : step);
    await batch.draft(id, phase => rebuildDraft(phase, actor, edited, true, previous));
  } else if (intent.kind === 'edit-many') {
    const ids = stepIds(intent.stepIds, active);
    const patch = intent.patch;
    const allowed = ['projectId', 'accountId', 'dimensions'];
    const keys = Object.keys(patch).filter(key => (patch as Record<string, unknown>)[key] !== undefined);
    if (keys.length === 0 || keys.some(key => !allowed.includes(key))) {
      throw new CommandRefusal('Choose a label or category to change', 400, 'SANDBOX_EDIT_FIELDS', { allowed });
    }
    if (patch.projectId && patch.projectId.trim()) {
      const found = await batch.runner.query(`select id from ${db.tableSource('projects')} where workspace_id = $1 and id = $2`, [actor.workspaceId, patch.projectId.trim()]);
      if (found.rowCount !== 1) throw new CommandRefusal('Choose a project in these books', 409, 'SANDBOX_LINK_NOT_FOUND', { field: 'projectId' });
    }
    if (patch.accountId && patch.accountId.trim()) {
      const found = await batch.runner.query(`select id from ${db.tableSource('chartAccounts')} where workspace_id = $1 and id = $2`, [actor.workspaceId, patch.accountId.trim()]);
      if (found.rowCount !== 1) throw new CommandRefusal('Choose an account in these books', 409, 'SANDBOX_LINK_NOT_FOUND', { field: 'accountId' });
    }
    const axes = reportFilterLabels(actor.workspace.dimensions as DimensionDefinition[] | undefined);
    for (const [axis, value] of Object.entries(patch.dimensions ?? {})) {
      // the project label is the bill's own project record, checked above
      const found = axis !== 'project' && axes.some(row => row.id === axis) && await batch.runner.query(`select 1 from ${db.tableSource('dimensionNodes')}
        where workspace_id = $1 and data->>'dimensionId' = $2 and data->>'id' = $3 and data->>'status' is distinct from 'archived'`, [actor.workspaceId, axis, value]);
      if (!found || !found.rowCount) throw new CommandRefusal('Choose an active label in these books', 409, 'SANDBOX_LINK_NOT_FOUND', { field: axis });
    }
    const previous = new Map<string, unknown>();
    const edited = active.map(step => {
      if (!ids.has(step.id)) return step;
      if (step.command !== 'bill.create') throw new CommandRefusal('Bulk label and category edits apply to proposed bills only', 409, 'SANDBOX_EDIT_UNSUPPORTED', { stepId: step.id });
      const next = withBillFields(step.input, patch);
      assertEditableInput(step, next);
      previous.set(step.id, step.input);
      return { ...step, input: next, preview: editedPreview(step, byAssistant) };
    });
    await batch.draft(id, phase => rebuildDraft(phase, actor, edited, true, previous));
  } else {
    const ids = stepIds(intent.stepIds ?? [], active);
    const removed = intent.kind === 'reject' ? active.filter(row => ids.has(row.id)) : [];
    if (intent.kind === 'reorder' && ids.size !== active.length) throw new CommandRefusal('Provide the full draft order', 400, 'SANDBOX_ORDER');
    const next = intent.kind === 'reorder' ? intent.stepIds.map(id => active.find(step => step.id === id)!) : active.filter(row => !ids.has(row.id));
    assertDraftOrder(active, next);
    const last = all.at(-1)?.position ?? 0;
    for (const step of removed) await saveStep(batch.runner, id, { ...step, state: 'rejected' });
    // the assistant removing its own draft is not the person's rejection
    if (!byAssistant) await recordOutcome(batch.runner, actor.workspaceId, removed, 'rejected');
    await rebuild(batch, actor, next.map((step, index) => ({ ...step, position: last + index + 1 })), true);
  }
  return response(id, await stepsOf(batch.runner, id), 'review', [], [], { workspace: actor.workspace, personId: actor.user.uid, submittedBy: userLabel(actor.user) });
}

/** One transaction (serializable when accepting) owns the selection, all accepted ledger writes, and the remaining
 * overlay. A failed selection queues no delivery. Only the winning attempt can run callbacks. */
export async function reviewSandbox(req: Request, scope: Scope, intent: SandboxReviewIntent, db: Firestore = getDb(), execution?: TurnExecution, options?: SandboxReviewOptions): Promise<SandboxReview> {
  const user = person(req, { allowAgentGrant: true });
  let id: string;
  try { id = validateSandboxId(scope.sandboxId); }
  catch { throw new CommandRefusal('Expected a sandbox id', 400, 'INVALID_SANDBOX_ID'); }
  assertAssistantMayDo(user, id, intent);
  const submittedApp = await assertPartnerMayDo(user, intent, db, scope.workspaceId);
  const binding = { id, workspaceId: scope.workspaceId, personId: user.uid };
  const addId = intent.kind === 'add' && intent.stepId ? intent.stepId : randomUUID();
  const ids = new Map<string, string>();
  // E10: projection steps need an active claim and original handed-off steps cannot be decided again.
  const handoff = await import('../services/agentHandoff');
  const handoffGuard = await handoff.prepareHandoffAction(db, scope.workspaceId, id, user, intent);
  let result: SandboxReview;
  let callbacks: CommandAfterCommit[];
  let committed = false;
  try {
  ({ result, callbacks } = await db[sandboxBatch](async batch => {
    const started = Date.now();
    const workspace = await requireLiveAccess(db, batch, user, binding.workspaceId);
    // Assistant drafts, draft previews, and recording without a person are refused under a world boundary
    // against the live workspace row; a signed-in person reviewing pre-existing drafts is unaffected.
    if (options?.recording) {
      assertAssistantWorldUnscoped(workspace, 'recording');
    } else if (user.assistantSandboxId || user.agentGrantId || execution || options?.tryOut) {
      assertAssistantWorldUnscoped(workspace, intent.kind === 'review' || options?.tryOut ? 'preview' : 'draft');
    }
    rememberPlanAccounts(workspace, await planAccountsOf(db, binding.workspaceId, batch.runner));
    const actor = { user, workspace, workspaceId: binding.workspaceId, sandboxId: id };
    if (!await lockBinding(batch.runner, binding) && !(options?.tryOut && await createBinding(batch.runner, binding, true) === 'created')) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
    // Inside this transaction: a switch turned off, a limit lowered or a grant revoked meanwhile stops the record.
    if (options?.guard) await options.guard(batch.runner);
    if (execution) {
      if ((intent.kind !== 'add' && intent.kind !== 'add-batch') || execution.workspaceId !== binding.workspaceId || execution.userId !== user.uid || execution.sandboxId !== id) {
        throw new CommandRefusal('Invalid turn binding', 403, 'TURN_BINDING');
      }
      await markTurnDraft(batch.runner, execution);
    }
    const all = await stepsOf(batch.runner, id);
    const current = response(id, all, 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
    const callbacks: CommandAfterCommit[] = [];
    if (intent.kind !== 'add' && intent.kind !== 'add-batch' && intent.kind !== 'review' && intent.revision !== current.revision) return { result: { ...current, outcome: 'review-changed' } as SandboxReview, callbacks };
    const active = all.filter(isUnresolved);
    const issuedRole = assistantClaims(req)?.role;
    const draftOf = intent.kind === 'add' ? [intent.command]
      : intent.kind === 'add-batch' ? intent.steps.map(entry => entry.command)
      : intent.kind === 'edit' ? [active.find(step => step.id === intent.stepId)?.command] : [];
    for (const command of draftOf) {
      if (issuedRole === undefined || !command) continue;
      if (!stepCommand(command).roles.some(role => role === issuedRole)) {
        throw new CommandRefusal('This command is outside the role granted to this assistant token', 403, 'ROLE_REQUIRED');
      }
    }
    let result: SandboxReview;
    const maxPendingSteps = intent.kind === 'add' || intent.kind === 'add-batch' ? await sandboxStepCap(db, batch.runner, binding.workspaceId) : MAX_PENDING_STEPS;
    if (intent.kind === 'add') {
      if (active.length >= maxPendingSteps) throw new CommandRefusal(`This sandbox has ${maxPendingSteps} unresolved steps`, 409, 'SANDBOX_STEP_LIMIT');
      await batch.draft(id, async phase => {
        const step = { id: addId, position: (all.at(-1)?.position ?? 0) + 1, command: intent.command, input: intent.input, attemptId: execution?.attemptId ?? null };
        try {
          const drafted = await saveDraftStep(phase, actor, step, ids);
          Object.assign(drafted.preview, submittedApp);
          await saveStep(phase.runner, id, drafted);
        }
        catch (err) { throw stepFailure(err, step); }
      });
      result = response(id, await stepsOf(batch.runner, id), 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
    } else if (intent.kind === 'add-batch') {
      const draftId = submittedApp ? intent.draftId : undefined;
      // the same call sent again (its answer was lost, or two copies raced for the lock): its steps are already here
      if (draftId && all.some(step => step.preview.submittedDraft === draftId)) return { result: current, callbacks };
      assertBatchShape(intent.steps, active.length, maxPendingSteps);
      // one overlay transaction for the whole batch: a step that cannot draft refuses the call and leaves
      // nothing behind, exactly like a single add
      await batch.draft(id, async phase => {
        // Positions stay contiguous even when an entry is skipped as a duplicate: the old
        // `base + index + 1` counted skipped entries, leaving gaps in the review order.
        let nextPosition = all.at(-1)?.position ?? 0;
        const seenIds = new Set(all.map(existing => existing.id));
        for (const [index, entry] of intent.steps.entries()) {
          if (entry.stepId && seenIds.has(entry.stepId)) continue;
          const assignedId = entry.stepId ?? randomUUID();
          seenIds.add(assignedId);
          nextPosition += 1;
          const step = { id: assignedId, position: nextPosition, command: entry.command, input: entry.input, attemptId: execution?.attemptId ?? null };
          // each entry allocates its own new record ids: the slot map is per step, so two entries of the
          // same command never propose the same new document id
          try {
            const drafted = await (draftId ? saveDraftStepOrQuestion : saveDraftStep)(phase, actor, step, new Map());
            if (submittedApp) Object.assign(drafted.preview, submittedApp, draftId ? { submittedDraft: draftId } : {});
            await saveStep(phase.runner, id, drafted);
          } catch (err) {
            const failure = stepFailure(err, step);
            // an outside assistant knows its steps by their place in the call, not by an id it never got
            throw draftId ? new CommandRefusal(failure.message, failure.status, failure.code, { step: index, action: entry.command, ...inputProblems(err) }) : failure;
          }
        }
      });
      if (options?.tryOut) throw new TriedOut((await stepsOf(batch.runner, id)).filter(step => step.preview.submittedDraft === draftId));
      result = response(id, await stepsOf(batch.runner, id), 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
    } else if (intent.kind === 'review') {
      await rebuild(batch, actor, active, false);
      result = response(id, await stepsOf(batch.runner, id), 'review', [], [], { workspace, personId: user.uid, submittedBy: userLabel(user) });
    } else if (intent.kind === 'accept') {
      result = await applySelection(batch, db, actor, all, active, intent, callbacks, options?.recording, options?.afterAccepted);
    } else {
      const clearsCopy = intent.kind === 'reject' && handoffGuard.isCopy && active.every(step => intent.stepIds?.includes(step.id));
      result = await editDraft(batch, db, actor, all, active, clearsCopy ? { kind: 'reject', revision: intent.revision } : intent, issuedRole !== undefined || assistantClaims(req) !== undefined);
    }
    const closed = result.outcome === 'closed';
    if (submittedApp) await keepDraftOpen(batch.runner, id);
    const bytes = closed ? 0 : await batch.draft(id, phase => draftBytes(phase.runner));
    if (!await updateBinding(batch.runner, binding, bytes, Date.now() - started, closed)) {
      throw new CommandRefusal('This workspace would exceed its 50 MB sandbox storage limit', 409, 'SANDBOX_STORAGE_LIMIT');
    }
    return { result, callbacks };
  }, { draftOnly: intent.kind !== 'accept' }));
  committed = true;
  const { done, open } = handoff.settledHandoffDecisions(handoffGuard, result.steps);
  await handoff.finishHandoffAction(db, done);
  await handoff.restoreHandoffClaims(db, open);
  await runCommandAfterCommit(callbacks);
  return result;
  } catch (error) {
    // After the commit the entry is recorded: reopening the item would offer it for recording again.
    if (!committed) await handoff.restoreHandoffClaims(db, handoffGuard).catch(() => { /* the claim expires on its own */ });
    throw error;
  }
}

/** What an app's steps would be as a draft, in order, each seeing the ones before it. Refuses as the real call does; keeps nothing. */
export async function trySteps(req: Request, scope: Scope, intent: Extract<SandboxReviewIntent, { kind: 'add-batch' }> & { draftId: string }, db: Firestore): Promise<StoredStep[]> {
  try {
    await reviewSandbox(req, scope, intent, db, undefined, { tryOut: true });
  } catch (error) {
    if (error instanceof TriedOut) return error.steps;
    throw error;
  }
  return []; // not reached: a try-out always ends above
}

/**
 * Undo after accepting (CMD-1 part 3): claim the step under the sandbox lock, then run its recorded
 * inverse as the person through the central command runner. Restore `accepted` if the inverse fails.
 * Nothing here reads or writes the overlay; an assistant token is refused.
 */
export async function undoSandboxStep(req: Request, scope: Scope, stepId: string, db: Firestore = getDb()): Promise<{ step: StoredStep; outcome: CommandExecutionOutcome }> {
  const user = person(req);
  if (user.assistantSandboxId) throw new CommandRefusal('Only the person can undo an accepted step', 403, 'ASSISTANT_CANNOT_COMMIT');
  let id: string;
  try { id = validateSandboxId(scope.sandboxId); }
  catch { throw new CommandRefusal('Expected a sandbox id', 400, 'INVALID_SANDBOX_ID'); }
  const binding = { id, workspaceId: scope.workspaceId, personId: user.uid };
  const { step, inverse, definition } = await db[sandboxBatch](async batch => {
    await requireLiveAccess(db, batch, user, binding.workspaceId);
    if (!await lockBinding(batch.runner, binding)) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
    const found = (await stepsOf(batch.runner, id)).find(row => row.id === stepId);
    if (!found) throw new CommandRefusal('Choose an existing step', 404, 'SANDBOX_STEP_NOT_FOUND');
    if (found.state !== 'accepted') throw new CommandRefusal('Only an accepted step can be undone', 409, 'SANDBOX_STEP_NOT_ACCEPTED', { state: found.state });
    if (!found.inverse) throw new CommandRefusal('This step recorded no inverse; undo it by hand', 409, 'SANDBOX_NO_INVERSE');
    const inverse = found.inverse;
    // Older accepted steps may still contain inverses that are now excluded or high-risk.
    // The direct undo endpoint has no high-risk preview/confirmation gate.
    if (!safeSandboxInverse(inverse.command)) {
      throw new CommandRefusal('This undo requires a dedicated screen or a new reviewed step', 409, 'SANDBOX_NO_INVERSE');
    }
    const definition = commandRegistry.get(inverse.command);
    if (!definition) throw new CommandRefusal(`Unknown command: ${inverse.command}`, 409, 'COMMAND_NOT_FOUND');
    await saveStep(batch.runner, id, { ...found, state: 'undone', failureReason: null });
    return { step: found, inverse, definition };
  });
  const restoreAccepted = async () => db[sandboxBatch](async batch => {
    if (!await lockBinding(batch.runner, binding)) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
    const current = (await stepsOf(batch.runner, id)).find(row => row.id === stepId);
    if (current?.state === 'undone') await saveStep(batch.runner, id, { ...step, state: 'accepted', failureReason: null });
  });
  let outcome: CommandExecutionOutcome;
  try {
    outcome = await runRegisteredCommand(req, { definition, workspaceId: binding.workspaceId, input: inverse.input }, { getDb: () => db });
  } catch (err) {
    await restoreAccepted().catch(restoreErr => console.error('[sandbox] undo restore failed', restoreErr));
    throw err;
  }
  if (!outcome.ok) {
    await restoreAccepted().catch(restoreErr => console.error('[sandbox] undo restore failed', restoreErr));
    return { step, outcome };
  }
  const undone: StoredStep = { ...step, state: 'undone', failureReason: null };
  return { step: undone, outcome };
}
