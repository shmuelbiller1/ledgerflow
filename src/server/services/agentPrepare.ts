/**
 * #1470 E12 (docs/PLAN.md §21, level "Prepare"): an outside assistant uses Flo's own list of actions to prepare drafts.
 *
 * It finds an action by plain words, sees what the action needs, and sends up to 50 of them at once. They wait in one draft
 * per connection, marked with the app's name, until a person accepts, changes or drops each one. Nothing here records:
 * the drafts go through `reviewSandbox` `add-batch`, the same door Flo uses, with the live grant checked again inside it.
 *
 * Left out for an outside assistant, whatever the person's role allows: actions that need the person's second step, deleting
 * and removing, payroll and employees, closing or opening a month, and the settings of the books. The owner can keep a
 * connection to some kinds of work as well.
 */
import type express from 'express';
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, agentRequestUser, assertAgentGrantUsable, requireAgentOperation,
  type AgentGrantContext, type AgentGrantRecord, type AgentPreparedDraft,
} from '../auth/agentGrant';
import { reviewSandbox, type SandboxReview } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { parentsOf } from '../commands/sandboxRebuild';
import { listOpenSandboxes, stepsOf, type StoredStep } from '../db/pg/sandboxReviewStore';
import type { Runner } from '../db/pg/sql';
import { stepRisk } from '../commands/sandboxStepCommands';
import { CommandRefusal } from '../utils/commandExecutor';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { correctionStepProblem, draftEffectHash, partnerChartAccounts, partnerRecordingGroups, partnerRecordingLimit, recordedTodayCents, recordingDay, stepMayRecordAlone, type PartnerRecordingMode } from './partnerRecording';
import { correctionTargetProblemWithRunner } from './recordingCorrections';
import { CORRECTION_OWN_WORK_WAIT } from '../../lib/recordingRules';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { draftableCommands, findAssistantCommands } from './agentOperations';
import { canonicalJson, chooseProposalSandbox, parseIdempotencyKey, requirePartnerWriter, sha256 } from './agentPartner';
import { cutLongNumbers } from './partnerRecordView';
import { tellWaiting } from './agentWaiting';
import { isSensitiveKey } from './sandboxTools';
import { recordingGroupOf, recordingRuleOf } from '../../lib/recordingRules';
import type { PartnerDraftStep, PartnerDraftView, PartnerStatusView, PartnerWorkKind } from '../../lib/agentPartnerContract';

/** Every area an outside assistant may prepare, and the kind of work it is. An area that is not here is not for it. */
const KIND_OF_AREA = new Map<string, PartnerWorkKind>(Object.entries({
  invoice: 'sales', estimate: 'sales', customer: 'sales', creditnote: 'sales', rma: 'sales', warranty: 'sales', savedlist: 'sales',
  bill: 'purchases', vendor: 'purchases', vendorcredit: 'purchases',
  payment: 'payments', loan: 'payments',
  reconciliations: 'bank', autorule: 'bank',
  journal: 'entries', journaltemplate: 'entries', chartaccount: 'entries', budget: 'entries', asset: 'entries', tag: 'entries', workspace: 'entries',
  inventory: 'stock', inventoryitem: 'stock',
  project: 'projects', time: 'projects', tasks: 'projects',
  record: 'details', document: 'details', entrylink: 'details', stages: 'details', alerts: 'details', watches: 'details',
}));
/** Labels are part of everyday work; every other setting of the books stays with its people. */
const PARTNER_SETTINGS = new Set(['workspace.dimensionnode', 'workspace.dimensionnodes']);
const PERSON_ONLY = new Set(['time.rates', 'savedlist.entityprofiles', 'savedlist.taxprofiles', 'savedlist.allocationrules']);

/** `work` is the owner's choice for this connection; without one it may prepare every kind. */
export function partnerMayPrepare(command: string, work?: readonly PartnerWorkKind[]): boolean {
  const [area] = command.split('.');
  const kind = KIND_OF_AREA.get(area);
  if (!kind || (work && !work.includes(kind)) || PERSON_ONLY.has(command)) return false;
  if (area === 'workspace' && !PARTNER_SETTINGS.has(command)) return false;
  if (/\.(delete|remove)$/.test(command)) return false;
  return stepRisk(command) !== 'high';
}

/** Bank details, tax and identity numbers are entered by a person; the path of the first one found, or null. */
export function privateField(value: unknown, path = ''): string | null {
  if (!value || typeof value !== 'object') return null;
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && isSensitiveKey(key) && inner !== null && inner !== undefined && inner !== '') return at;
    const found = privateField(inner, at);
    if (found) return found;
  }
  return null;
}

const BOOKS_KEY = /^(workspaceId|.+WorkspaceIds?)$/;

/** The path of the first id of other books inside an input, or null: a connection belongs to one set of books. */
export function otherBooks(value: unknown, workspaceId: string, path = ''): string | null {
  if (!value || typeof value !== 'object') return null;
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && BOOKS_KEY.test(key) && inner !== undefined && inner !== null && [inner].flat().some(id => id !== workspaceId)) return at;
    const found = otherBooks(inner, workspaceId, at);
    if (found) return found;
  }
  return null;
}

/** Some records name the books they belong to. The connection already says which, so the assistant never has to. */
export function inOwnBooks(schema: z.ZodType, input: Record<string, unknown>, workspaceId: string): Record<string, unknown> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return input;
  const missing = parsed.error.issues.filter(issue => issue.path.at(-1) === 'workspaceId');
  if (!missing.length) return input;
  const filled = structuredClone(input);
  for (const issue of missing) {
    let at: unknown = filled;
    for (const key of issue.path.slice(0, -1)) at = (at as Record<PropertyKey, unknown> | undefined)?.[key];
    if (at && typeof at === 'object' && (at as Record<string, unknown>).workspaceId === undefined) (at as Record<string, unknown>).workspaceId = workspaceId;
  }
  return filled;
}

/** What an action needs, without the books' own id, which the server fills in. */
export function withoutBooksId(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter(row => row !== 'workspaceId').map(withoutBooksId);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'workspaceId').map(([key, inner]) => [key, withoutBooksId(inner)]));
}

export const partnerFindInput = z.object({
  words: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(5).optional(),
}).strict();

export const partnerPrepareInput = z.object({
  steps: z.array(z.object({
    action: z.string().min(3).max(120),
    input: z.record(z.string(), z.unknown()),
  }).strict()).min(1).max(50),
}).strict();

function commandsFor(context: AgentGrantContext) {
  return draftableCommands(context.workspace, agentRequestUser(context), context.role).filter(command => partnerMayPrepare(command.name, context.grant.work));
}

export function partnerFindAction(context: AgentGrantContext, raw: unknown): { actions: Array<{ action: string; description: string; inputSchema: unknown }> } {
  requireAgentOperation(context, 'drafts.prepare');
  const parsed = partnerFindInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Say in a few words what to do', 400, 'INVALID_INPUT', parsed.error.issues);
  const commands = commandsFor(context);
  return {
    actions: findAssistantCommands(commands, parsed.data.words, parsed.data.limit ?? 3).map(({ command }) => {
      const found = commands.find(row => row.name === command)!;
      const { sentence, example, refusals } = found.describe;
      return {
        action: command,
        description: [sentence, `Example input: ${JSON.stringify(withoutBooksId(example))}`, ...refusals.map(row => `${row.code}: ${row.when} ${row.next}`)].join('\n'),
        inputSchema: withoutBooksId(z.toJSONSchema(found.input, { io: 'input', unrepresentable: 'any' })),
      };
    }),
  };
}

const DRAFTS_KEPT = 100;
const stepView = (step: StoredStep): PartnerDraftStep => ({
  stepId: step.id, action: step.command, title: cutLongNumbers(step.preview.title), lines: (step.preview.lines ?? []).map(cutLongNumbers),
  status: isUnresolved(step) ? (step.state === 'pending' ? 'awaiting_person_review' : step.state === 'needs-recheck' ? 'needs_recheck' : step.preview.closedMonth ? 'closed_month' : 'failed') : step.state,
  ...(step.failureReason ? { reason: cutLongNumbers(step.failureReason) } : {}),
});

/** A link that works outside the app and opens exactly this work: the person may read it in their assistant. */
function reviewLink(workspaceId: string, draft: Pick<AgentPreparedDraft, 'id' | 'sandboxId'>): string {
  const path = `/?${new URLSearchParams({ sandboxId: draft.sandboxId, workspaceId, draft: draft.id })}#sandbox-review`;
  try { return `${getTrustedAppUrl()}${path}`; } catch { return path; }
}

const stepsOfDraft = async (db: Firestore, draft: Pick<AgentPreparedDraft, 'id' | 'sandboxId'>) =>
  (await stepsOf(db.pool, draft.sandboxId)).filter(step => step.preview.submittedDraft === draft.id);

function draftView(context: AgentGrantContext, draft: AgentPreparedDraft, steps: StoredStep[], created: boolean): PartnerDraftView {
  const recordedCount = steps.filter(step => step.state === 'accepted').length;
  return {
    draftId: draft.id, sandboxId: draft.sandboxId, reviewUrl: reviewLink(context.workspaceId, draft), created,
    recorded: steps.length > 0 && recordedCount === steps.length, recordedCount,
    revision: draft.effectHash ?? draftEffectHash(draft.id, steps), steps: steps.map(stepView),
  };
}

/** Keeps the exact effect the app showed the person, so a change in between is noticed at record time. */
async function rememberEffect(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft, effectHash: string): Promise<AgentPreparedDraft> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let kept: AgentPreparedDraft = { ...draft, effectHash };
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) return;
    const rows = grant.drafts ?? [];
    const found = rows.find(row => row.id === draft.id);
    if (!found) return;
    kept = { ...found, effectHash };
    tx.set(ref, { ...grant, drafts: rows.map(row => (row.id === draft.id ? kept : row)) }, { merge: false });
  });
  return kept;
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
  return [...kept];
}

/**
 * Records the chosen steps as the person who consented, through reviewSandbox accept, with the switch and grant checked
 * again inside the same transaction. Entries are marked `app_record` through the connection, never as a person's approval.
 */
function dailyAllowedIds(ids: readonly string[], limit: Awaited<ReturnType<typeof partnerRecordingLimit>>, live: AgentGrantRecord,
  converted: ReadonlyMap<string, number>, now: number): string[] {
  if (!limit?.askAbovePerDayCents) return [...ids];
  let spent = recordedTodayCents(live, now);
  const kept: string[] = [];
  for (const id of ids) {
    const cents = converted.get(id) ?? 0;
    if (spent + cents > limit.askAbovePerDayCents) continue;
    spent += cents;
    kept.push(id);
  }
  return kept;
}

async function recordPreparedSteps(db: Firestore, context: AgentGrantContext, live: AgentGrantRecord, draft: AgentPreparedDraft,
  review: SandboxReview, stepIds: readonly string[], mode: PartnerRecordingMode, now: number,
  converted: ReadonlyMap<string, number>): Promise<number> {
  if (!stepIds.length) return 0;
  const limit = partnerRecordingLimit(live, mode, context.workspace);
  if (!limit) return 0;
  const personReq = { user: { uid: context.personId, ...(live.personEmail ? { email: live.personEmail } : {}), admin: false }, headers: {} } as unknown as express.Request;
  const riskOf = (id: string) => stepRisk(review.steps.find(step => step.id === id)?.command ?? '');
  const stateOf = (id: string) => review.steps.find(step => step.id === id)?.state;
  const normal = stepIds.filter(id => riskOf(id) !== 'high');
  const chunks: string[][] = [...(normal.length ? [normal] : []), ...stepIds.filter(id => riskOf(id) === 'high').map(id => [id])];
  let accepted = 0;
  for (const chunk of chunks) {
    const chunkCents = chunk.reduce((sum, id) => sum + (converted.get(id) ?? 0), 0);
    let dailyBase: { fresh: AgentGrantRecord; spent: number; day: string } | undefined;
    const guard = async (runner: Runner) => {
      const { rows } = await runner.query<{ data: AgentGrantRecord }>(`select data from ${db.tableSource('agentGrants')} where id = $1 for update`, [live.id]);
      const fresh = rows[0]?.data;
      if (!fresh || fresh.workspaceId !== context.workspaceId || fresh.revokedAt || fresh.status !== 'active'
        || Date.parse(fresh.expiresAt) <= now || fresh.tokenVersion !== live.tokenVersion) {
        throw new AgentGrantRefused('This grant is no longer active', 401, 'AGENT_GRANT_REVOKED');
      }
      const current = partnerRecordingLimit(fresh, mode, context.workspace);
      if (!current || current.byUid !== limit.byUid || current.askAboveCents !== limit.askAboveCents || current.currency !== limit.currency
        || current.askAbovePerDayCents !== limit.askAbovePerDayCents || !fresh.operations.includes('drafts.prepare') || !fresh.operations.includes('drafts.record')) {
        throw new AgentGrantRefused('The owner turned recording off or changed its limit', 409, 'RECORDING_NOT_ENABLED');
      }
      const freshGroups = partnerRecordingGroups(fresh);
      for (const id of chunk) {
        const step = review.steps.find(row => row.id === id);
        const group = recordingGroupOf(step?.command ?? '');
        if (!group || !freshGroups.includes(group)) {
          throw new AgentGrantRefused('This group of work waits for a person', 409, 'OUTSIDE_LIMITS');
        }
        // A correction touches only the connection's own work; the target is read again in this transaction.
        if (step && recordingRuleOf(step.command) === 'correction') {
          const problem = await correctionTargetProblemWithRunner(db, runner, context.workspaceId, step,
            { appId: live.id, app: live.clientName });
          if (problem) throw new AgentGrantRefused(problem, 409, 'OUTSIDE_LIMITS');
        }
      }
      const day = recordingDay(now);
      const spent = recordedTodayCents(fresh, now);
      if (current.askAbovePerDayCents && spent + chunkCents > current.askAbovePerDayCents) {
        throw new AgentGrantRefused('This work is above the owner’s daily limit. It waits as a draft for a person.', 409, 'OUTSIDE_LIMITS');
      }
      dailyBase = { fresh, spent, day };
    };
    const afterAccepted = async (runner: Runner, acceptedIds: readonly string[]) => {
      if (!dailyBase) return;
      const cents = acceptedIds.reduce((sum, id) => sum + (converted.get(id) ?? 0), 0);
      if (cents <= 0) return;
      const next: AgentGrantRecord = { ...dailyBase.fresh, recordingDaily: { day: dailyBase.day, acceptedCents: dailyBase.spent + cents } };
      await runner.query(`update ${db.tableSource('agentGrants')} set data = $2::jsonb where id = $1`, [dailyBase.fresh.id, JSON.stringify(next)]);
    };
    const done = await reviewSandbox(personReq, { workspaceId: context.workspaceId, sandboxId: draft.sandboxId },
      { kind: 'accept', stepIds: chunk, revision: review.revision,
        ...(chunk.some(id => stateOf(id) === 'needs-recheck') ? { confirmRechecked: chunk.filter(id => stateOf(id) === 'needs-recheck') } : {}),
        ...(chunk.length === 1 && riskOf(chunk[0]!) === 'high' ? { confirmHighRisk: chunk[0]! } : {}) }, db, undefined,
      { guard, afterAccepted, recording: { app: live.clientName, appId: live.id, through: live.clientName, switchedOnBy: limit.byUid,
        ...(mode === 'record_alone' ? { recordedAlone: true } : {}) } });
    if (done.outcome === 'review-changed') {
      throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED');
    }
    accepted += done.accepted.length;
  }
  return accepted;
}

/**
 * Keep which draft an idempotency key belongs to before anything is drafted, so an answer lost on the way is found again.
 * The steps carry the draft's id, and the review service adds a draft id only once, also when two copies of a request race.
 */
async function reserveDraft(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft): Promise<AgentPreparedDraft> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let kept = draft;
  await db.runTransaction(async tx => {
    kept = draft;
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const rows = grant.drafts ?? [];
    const found = rows.find(row => row.id === draft.id);
    if (found && found.requestHash !== draft.requestHash) {
      throw new AgentGrantRefused('That Idempotency-Key was already used with different steps', 409, 'IDEMPOTENCY_CONFLICT');
    }
    if (found && found.sandboxId === draft.sandboxId) { kept = found; return; }
    kept = found ? { ...found, sandboxId: draft.sandboxId } : draft;
    tx.set(ref, { ...grant, drafts: [...rows.filter(row => row.id !== draft.id), kept].slice(-DRAFTS_KEPT) }, { merge: false });
  });
  return kept;
}

export async function partnerPrepareDrafts(db: Firestore, context: AgentGrantContext, raw: unknown, idempotencyKeyHeader: unknown, now = Date.now()): Promise<PartnerDraftView> {
  requireAgentOperation(context, 'drafts.prepare');
  requirePartnerWriter(context, 'This person’s role cannot prepare drafts');
  const parsed = partnerPrepareInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Give 1 to 50 steps, each with an action and its input', 400, 'INVALID_INPUT', parsed.error.issues);
  const key = parseIdempotencyKey(idempotencyKeyHeader);
  const allowed = new Map<string, z.ZodType>(commandsFor(context).map(command => [command.name, command.input]));
  parsed.data.steps.forEach((step, index) => {
    if (!allowed.has(step.action)) throw new AgentGrantRefused(`This connection cannot prepare ${step.action}. Find an action it can prepare first.`, 403, 'OPERATION_NOT_GRANTED', { step: index, action: step.action });
    const field = privateField(step.input);
    if (field) throw new AgentGrantRefused('Bank details and tax or identity numbers are entered by a person in the books. Leave them out.', 422, 'INVALID_INPUT', { step: index, field });
    const books = otherBooks(step.input, context.workspaceId);
    if (books) throw new AgentGrantRefused('This connection works in one set of books only. Leave the id of the books out.', 422, 'INVALID_INPUT', { step: index, field: books });
  });
  const live = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const at = new Date(now).toISOString();
  const id = `dr_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${key}`).slice(0, 40)}`;
  const requestHash = sha256(canonicalJson(parsed.data));
  const earlier = (live.drafts ?? []).find(row => row.id === id);
  if (earlier) {
    if (earlier.requestHash !== requestHash) throw new AgentGrantRefused('That Idempotency-Key was already used with different steps', 409, 'IDEMPOTENCY_CONFLICT');
    const steps = await stepsOfDraft(db, earlier);
    if (steps.length) return draftView(context, earlier, steps, false);
  }
  const personReq = { user: { uid: context.personId, ...(context.grant.personEmail ? { email: context.grant.personEmail } : {}), admin: false }, headers: {} } as unknown as express.Request;
  const open = earlier && (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).some(row => row.id === earlier.sandboxId);
  const sandboxId = open ? earlier.sandboxId : await chooseProposalSandbox(db, context, live, personReq, at);
  const draft = await reserveDraft(db, context, { id, requestHash, sandboxId, createdAt: earlier?.createdAt ?? at });
  let steps: StoredStep[];
  try {
    const review = await reviewSandbox({ user: agentRequestUser(context), headers: {} } as unknown as express.Request, { workspaceId: context.workspaceId, sandboxId },
      { kind: 'add-batch', steps: parsed.data.steps.map(step => ({ command: step.action, input: inOwnBooks(allowed.get(step.action)!, step.input, context.workspaceId) })), draftId: id }, db);
    steps = (review.steps as StoredStep[]).filter(step => step.preview.submittedDraft === id);
  } catch (error) {
    if (error instanceof CommandRefusal) throw new AgentGrantRefused(cutLongNumbers(error.message), error.status, error.code || 'INVALID_INPUT', error.details);
    throw error;
  }
  const preparedEffect = draftEffectHash(id, steps);
  let keptDraft = await rememberEffect(db, context, draft, preparedEffect);
  // E14: record alone inside the owner's limits. Anything outside them, or any doubt, waits as a draft.
  const home = bookCurrencyFrom(context.workspace) ?? '';
  const limit = partnerRecordingLimit(live, 'record_alone', context.workspace);
  if (limit && home && live.operations.includes('drafts.record') && steps.some(isUnresolved)) {
    try {
      const personReq = { user: { uid: context.personId, ...(live.personEmail ? { email: live.personEmail } : {}), admin: false }, headers: {} } as unknown as express.Request;
      const fresh = await reviewSandbox(personReq, { workspaceId: context.workspaceId, sandboxId }, { kind: 'review' }, db);
      const freshSteps = fresh.steps.filter(step => step.preview.submittedDraft === id);
      if (draftEffectHash(id, freshSteps) !== preparedEffect) {
        throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED');
      }
      const allowed = new Set<string>();
      const converted = new Map<string, number>();
      const accounts = await partnerChartAccounts(db, context.workspaceId);
      const groups = partnerRecordingGroups(live);
      const app = { appId: live.id, app: live.clientName };
      for (const step of freshSteps) {
        if (step.state !== 'pending') continue;
        const answer = await stepMayRecordAlone(db, context.workspaceId, home, step, limit, accounts, { now, groups, app });
        if (answer.ok) { allowed.add(step.id); converted.set(step.id, answer.convertedCents ?? 0); }
      }
      const ids = dailyAllowedIds(recordableIds(fresh, allowed), limit, live, converted, now);
      if (ids.length && await recordPreparedSteps(db, context, live, keptDraft, fresh, ids, 'record_alone', now, converted) > 0) {
        steps = await stepsOfDraft(db, keptDraft);
        keptDraft = await rememberEffect(db, context, keptDraft, draftEffectHash(id, steps));
      }
    } catch (error) {
      // Switched off, limit lowered or work changed meanwhile: it simply waits as a draft.
      if (!(error instanceof AgentGrantRefused) && !(error instanceof CommandRefusal)) throw error;
      steps = await stepsOfDraft(db, keptDraft);
      keptDraft = await rememberEffect(db, context, keptDraft, draftEffectHash(id, steps));
    }
  }
  if (steps.some(isUnresolved)) await tellWaiting(db, live, context.workspace, {
    title: `${live.clientName} prepared work for you to check`,
    message: steps.some(step => step.preview.closedMonth) ? 'Nothing is recorded until you accept it. A closed month is part of it: only you can open that month.' : 'Nothing is recorded until you accept it.',
    recordId: sandboxId,
  }, now);
  return draftView(context, keptDraft, steps, true);
}

export const partnerRecordInput = z.object({ revision: z.string().trim().min(1).max(200) }).strict();

/**
 * E16 (docs/PLAN.md §22): record what the person approved on the outside app's screen, in two steps. The app sends the
 * draft id and the exact effect it showed; if anything changed in between, it is refused with the current effect to show
 * again. Work outside the owner's limits waits as a draft and the app gets the link. The entries are marked through the
 * connection, never as a person's approval.
 */
export async function partnerRecordDraft(db: Firestore, context: AgentGrantContext, draftIdRaw: unknown, raw: unknown, now = Date.now()): Promise<PartnerDraftView> {
  requireAgentOperation(context, 'drafts.record');
  requirePartnerWriter(context, 'This person’s role cannot record work');
  const parsedId = z.string().trim().min(1).max(100).safeParse(draftIdRaw);
  if (!parsedId.success) throw new AgentGrantRefused('Expected a draft id', 400, 'INVALID_INPUT', parsedId.error.issues);
  const parsed = partnerRecordInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Invalid record input', 400, 'INVALID_INPUT', parsed.error.issues);
  const live = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const draft = (live.drafts ?? []).find(row => row.id === parsedId.data);
  if (!draft) throw new AgentGrantRefused('Draft not found', 404, 'NOT_FOUND');
  let steps = await stepsOfDraft(db, draft);
  if (!steps.length) throw new AgentGrantRefused('Nothing was prepared under this draft id', 404, 'NOT_FOUND');
  if (steps.every(step => step.state === 'accepted')) return draftView(context, draft, steps, false);
  const currentHash = draftEffectHash(draft.id, steps);
  if (parsed.data.revision !== currentHash) {
    throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED',
      { draft: draftView(context, { ...draft, effectHash: currentHash }, steps, false) });
  }
  const limit = partnerRecordingLimit(live, 'through_app', context.workspace);
  if (!limit || !live.operations.includes('drafts.prepare')) {
    throw new AgentGrantRefused('The owner has not turned on recording what you approve in this app', 409, 'RECORDING_NOT_ENABLED');
  }
  const home = bookCurrencyFrom(context.workspace) ?? '';
  const personReq = { user: { uid: context.personId, ...(live.personEmail ? { email: live.personEmail } : {}), admin: false }, headers: {} } as unknown as express.Request;
  const fresh = await reviewSandbox(personReq, { workspaceId: context.workspaceId, sandboxId: draft.sandboxId }, { kind: 'review' }, db);
  const mine = fresh.steps.filter(step => step.preview.submittedDraft === draft.id);
  const reviewedHash = draftEffectHash(draft.id, mine);
  if (reviewedHash !== currentHash) {
    throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED',
      { draft: draftView(context, { ...draft, effectHash: reviewedHash }, mine, false) });
  }
  const app = { appId: live.id, app: live.clientName };
  // A correction of a person's entry or another app's entry waits for a person before any rebuild or save.
  for (const step of mine) {
    if (step.state !== 'pending' && step.state !== 'needs-recheck') continue;
    if (recordingRuleOf(step.command) !== 'correction') continue;
    // Missing targets may be created by an earlier step of the same draft; the record loop below waits for those.
    const problem = await correctionStepProblem(db, context.workspaceId, step, app, { skipMissing: true });
    if (problem) {
      throw new AgentGrantRefused(problem, 409, 'OUTSIDE_LIMITS',
        { draft: draftView(context, { ...draft, effectHash: currentHash }, mine, false) });
    }
  }
  const allowed = new Set<string>();
  const converted = new Map<string, number>();
  const accounts = await partnerChartAccounts(db, context.workspaceId);
  const groups = partnerRecordingGroups(live);
  let ownWorkRefusal: string | undefined;
  for (const step of mine) {
    if (step.state !== 'pending' && step.state !== 'needs-recheck') continue;
    const answer = await stepMayRecordAlone(db, context.workspaceId, home, step, limit, accounts, { now, groups, app });
    if (answer.ok) { allowed.add(step.id); converted.set(step.id, answer.convertedCents ?? 0); }
    else if (answer.reason === CORRECTION_OWN_WORK_WAIT) ownWorkRefusal = answer.reason;
  }
  const ids = dailyAllowedIds(recordableIds(fresh, allowed), limit, live, converted, now);
  if (!ids.length) {
    if (mine.every(step => !isUnresolved(step))) return draftView(context, draft, mine, false);
    throw new AgentGrantRefused(ownWorkRefusal ?? 'This work is outside the owner’s limits. It waits as a draft for a person.', 409, 'OUTSIDE_LIMITS',
      { draft: draftView(context, { ...draft, effectHash: currentHash }, mine, false) });
  }
  try {
    await recordPreparedSteps(db, context, live, draft, fresh, ids, 'through_app', now, converted);
  } catch (error) {
    if (error instanceof CommandRefusal) throw new AgentGrantRefused(cutLongNumbers(error.message), error.status, error.code || 'INVALID_INPUT', error.details);
    throw error;
  }
  steps = await stepsOfDraft(db, draft);
  const kept = await rememberEffect(db, context, draft, draftEffectHash(draft.id, steps));
  return draftView(context, kept, steps, false);
}

/** How a draft stands: every step's own answer, and one word for all of them. */
export async function draftStatus(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft): Promise<PartnerStatusView> {
  const steps = await stepsOfDraft(db, draft);
  const states = new Set(steps.map(step => stepView(step).status));
  const status = steps.length === 0 ? 'not_prepared' : steps.some(isUnresolved) ? 'awaiting_person_review' : states.size === 1 ? [...states][0] : 'decided';
  return {
    id: draft.id, kind: 'draft', status, sandboxId: draft.sandboxId, reviewUrl: reviewLink(context.workspaceId, draft),
    steps: steps.map(stepView), createdAt: draft.createdAt, updatedAt: draft.createdAt,
  };
}
