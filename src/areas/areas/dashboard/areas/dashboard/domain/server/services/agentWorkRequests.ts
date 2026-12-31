/**
 * E03/E07 (#1470): partner work requests, schedules, due-run dispatch and their status views.
 * Kept beside the partner service so the saved work-request records, schedule settings and
 * status lookups share one grant-authorized path without making the partner service a monolith.
 */
import { withDecision } from './agentDecision';
import { lastRestoreAt } from './restoreRules';
import { z } from 'zod';
import { getDb, type Firestore } from '../db/firestore';
import {
  AGENT_EVIDENCE_COLLECTION, AGENT_GRANTS_COLLECTION, AgentGrantRefused, assertAgentGrantUsable, publicGrantView,
  recordAgentGrantError, requireAgentOperation, resolveAgentGrantContext, type AgentAccessClaims,
  type AgentGrantContext, type AgentGrantRecord,
} from '../auth/agentGrant';
import { removeUnusedOAuthClients } from '../auth/agentOAuth';
import { returnEndedHandoffs } from './agentHandoffReturn';
import { questionsStatus } from './agentQuestions';
import { bringNewAbilities } from './agentPermissions';
import { tellUntoldWork, tellWaiting } from './agentWaiting';
import { automationStopped, booksAtRest } from '../../lib/scheduledWork';
import { daysInMonth } from '../../lib/calendarDate';
import {
  PARTNER_AUDIENCE, PARTNER_ISSUER, PARTNER_MAX_WORK_REQUESTS, PARTNER_PAGE_SIZE_DEFAULT, PARTNER_PAGE_SIZE_MAX, PARTNER_QUESTIONS_ID,
  type PartnerGrantPublic, type PartnerSchedule, type PartnerStatusView, type PartnerWorkRequestView,
} from '../../lib/agentPartnerContract';
import {
  canonicalJson, decodeAgentCursor, encodeAgentCursor, parseIdempotencyKey, proposalStatusWithHandoff, proposePartnerBill, runPartnerOperation,
  requirePartnerWriter, sha256, statusViewOf, type AgentEvidenceRecord,
} from './agentPartner';
import { draftStatus } from './agentPrepare';
import { isAssistantWorldScoped } from './agentOperations';

export interface PartnerWorkRequestRecord extends PartnerWorkRequestView {
  idempotencyKey: string;
  requestHash: string;
  accountId?: string;
}

export function publicWorkRequest(record: PartnerWorkRequestView): PartnerWorkRequestView {
  return {
    id: record.id, kind: record.kind, status: record.status, evidenceId: record.evidenceId,
    ...(record.proposalId ? { proposalId: record.proposalId } : {}), ...(record.sandboxId ? { sandboxId: record.sandboxId } : {}),
    ...(record.reviewUrl ? { reviewUrl: record.reviewUrl } : {}), ...(record.note ? { note: record.note } : {}),
    ...(record.scheduleId ? { scheduleId: record.scheduleId } : {}),
    createdAt: record.createdAt, updatedAt: record.updatedAt,
  };
}

export const partnerWorkRequestSchema = z.object({
  kind: z.enum(['review_evidence', 'draft_bill']),
  evidenceId: z.string().trim().min(1).max(240),
  accountId: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().max(500).optional(),
  schedule: z.object({
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    timeUtc: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM in UTC'),
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'draft_bill' && !value.accountId) ctx.addIssue({ code: 'custom', path: ['accountId'], message: 'draft_bill needs accountId' });
});

const DAY_MS = 86_400_000;
const pad2 = (value: number) => String(value).padStart(2, '0');
/** Next UTC run at or after `nowMs`, using date-string/epoch arithmetic (no local-time getters). */
export function nextPartnerScheduleRun(frequency: PartnerSchedule['frequency'], timeUtc: string, nowMs = Date.now()): string {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const [hour, minute] = timeUtc.split(':').map(Number);
  const at = (date: string) => Date.parse(`${date}T${pad2(hour)}:${pad2(minute)}:00.000Z`);
  if (frequency === 'daily') {
    const candidate = at(today);
    return new Date(candidate > nowMs ? candidate : candidate + DAY_MS).toISOString();
  }
  if (frequency === 'weekly') {
    const candidate = at(today);
    return new Date(candidate > nowMs ? candidate : candidate + 7 * DAY_MS).toISOString();
  }
  const year = Number(today.slice(0, 4)); const month = Number(today.slice(5, 7)); const day = Number(today.slice(8, 10));
  const candidate = at(today);
  if (candidate > nowMs) return new Date(candidate).toISOString();
  const nextYear = month === 12 ? year + 1 : year; const nextMonth = month === 12 ? 1 : month + 1;
  const nextDay = Math.min(day, daysInMonth(nextYear, nextMonth));
  return new Date(at(`${nextYear}-${pad2(nextMonth)}-${pad2(nextDay)}`)).toISOString();
}

/**
 * The next run after a slot that is over, kept on the schedule's own weekday or day of the month (the day it
 * was made). Counting from "now" would move a weekly schedule to the day after each late run. Missed runs are skipped.
 */
export function nextPartnerSlot(schedule: Pick<PartnerSchedule, 'frequency' | 'timeUtc' | 'nextRunAt' | 'createdAt'>, nowMs: number): string {
  const slot = Date.parse(schedule.nextRunAt);
  if (schedule.frequency === 'daily' || !Number.isFinite(slot)) return nextPartnerScheduleRun(schedule.frequency, schedule.timeUtc, nowMs);
  if (slot > nowMs) return schedule.nextRunAt;
  if (schedule.frequency === 'weekly') return new Date(slot + (Math.floor((nowMs - slot) / (7 * DAY_MS)) + 1) * 7 * DAY_MS).toISOString();
  const anchorDay = Number(schedule.createdAt.slice(8, 10));
  for (let months = Number(schedule.nextRunAt.slice(0, 4)) * 12 + Number(schedule.nextRunAt.slice(5, 7)) - 1; ; months += 1) {
    const year = Math.floor(months / 12); const month = (months % 12) + 1;
    const run = `${year}-${pad2(month)}-${pad2(Math.min(anchorDay, daysInMonth(year, month)))}T${schedule.timeUtc}:00.000Z`;
    if (Date.parse(run) > nowMs) return run;
  }
}

/** A work request that drafts a bill spends the app's daily drafts, whichever door it came through. */
export function workRequestBudget(rawInput: unknown): 'proposal' | 'request' {
  return (rawInput as { kind?: unknown } | null)?.kind === 'draft_bill' ? 'proposal' : 'request';
}

function scheduleIdFor(grantId: string, workRequestId: string): string {
  return `sch_${sha256(`${grantId}\u001f${workRequestId}`).slice(0, 24)}`;
}

async function updateWorkRequest(db: Firestore, grantId: string, workRequestId: string, patch: Partial<PartnerWorkRequestRecord>, now: number): Promise<PartnerWorkRequestRecord | null> {
  let updated: PartnerWorkRequestRecord | null = null;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant) return;
    const records = (grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
    const index = records.findIndex(record => record.id === workRequestId);
    if (index < 0) return;
    // A second try that lost the race must not mark a bill that was drafted as failed.
    if (patch.status === 'failed' && records[index].proposalId) { updated = records[index]; return; }
    const next = { ...records[index], ...patch, updatedAt: new Date(now).toISOString() };
    updated = next;
    const workRequests = [...records]; workRequests[index] = next;
    tx.set(ref, { ...grant, workRequests: workRequests as unknown as PartnerWorkRequestView[] }, { merge: false });
  });
  return updated;
}

export async function createPartnerWorkRequest(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<{ workRequest: PartnerWorkRequestView; schedule?: PartnerSchedule; created: boolean }> {
  requireAgentOperation(context, 'work.request');
  const parsed = partnerWorkRequestSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid work request', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  if (input.kind === 'draft_bill') requireAgentOperation(context, 'bills.propose');
  requirePartnerWriter(context, 'This person’s role cannot request or draft work for this grant');
  const idempotencyKey = parseIdempotencyKey(idempotencyKeyHeader);
  const requestHash = sha256(canonicalJson(input));
  const recordId = `wr_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${idempotencyKey}`).slice(0, 40)}`;
  const at = new Date(now).toISOString();
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let outcome: { record: PartnerWorkRequestRecord; schedule?: PartnerSchedule; created: boolean } | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const status = grantEffectiveStatusOf(grant, now);
    if (status === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
    if (status === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
    const records = (grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
    const existing = records.find(record => record.id === recordId || record.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.requestHash !== requestHash) throw new AgentGrantRefused('That Idempotency-Key was already used with a different work request', 409, 'IDEMPOTENCY_CONFLICT');
      const existingSchedule = (grant.schedules ?? []).find(schedule => schedule.workRequestId === existing.id);
      outcome = { record: existing, ...(existingSchedule ? { schedule: existingSchedule } : {}), created: false };
      return;
    }
    const evidence = (await tx.get(db.collection(AGENT_EVIDENCE_COLLECTION).doc(input.evidenceId))).data() as AgentEvidenceRecord | undefined;
    if (!evidence || evidence.workspaceId !== context.workspaceId || evidence.grantId !== context.grant.id) {
      throw new AgentGrantRefused('Evidence not found for this grant', 404, 'EVIDENCE_NOT_FOUND');
    }
    if (records.length >= PARTNER_MAX_WORK_REQUESTS) {
      throw new AgentGrantRefused('This grant has reached its saved work request limit', 409, 'WORK_REQUEST_LIMIT', { limit: PARTNER_MAX_WORK_REQUESTS });
    }
    let schedule: PartnerSchedule | undefined;
    if (input.schedule) {
      const scheduleId = scheduleIdFor(context.grant.id, recordId);
      schedule = {
        id: scheduleId, workRequestId: recordId, kind: input.kind, frequency: input.schedule.frequency,
        timeUtc: input.schedule.timeUtc, enabled: true, createdAt: at, updatedAt: at, lastRunAt: null,
        nextRunAt: nextPartnerScheduleRun(input.schedule.frequency, input.schedule.timeUtc, now),
      };
    }
    const record: PartnerWorkRequestRecord = {
      id: recordId, kind: input.kind, status: 'requested', evidenceId: input.evidenceId,
      ...(input.accountId ? { accountId: input.accountId } : {}), ...(input.note ? { note: input.note } : {}),
      ...(schedule ? { scheduleId: schedule.id } : {}), createdAt: at, updatedAt: at,
      idempotencyKey, requestHash,
    };
    tx.set(grantRef, {
      ...grant,
      workRequests: [...records, record] as unknown as PartnerWorkRequestView[],
      schedules: schedule ? [...(grant.schedules ?? []), schedule] : (grant.schedules ?? []),
      updatedAt: at,
    }, { merge: false });
    outcome = { record, ...(schedule ? { schedule } : {}), created: true };
  });
  const result = outcome!;
  // The same request again: answer it, unless its bill was never drafted (the first try failed or was cut off).
  const unfinishedDraft = input.kind === 'draft_bill' && !result.record.proposalId && result.record.status !== 'cancelled';
  if (!result.created && !unfinishedDraft) return { workRequest: publicWorkRequest(result.record), ...(result.schedule ? { schedule: result.schedule } : {}), created: false };

  if (input.kind === 'review_evidence') {
    await tellWaiting(db, context.grant, context.workspace, {
      title: `${context.grant.clientName} asked you to review evidence`, message: input.note || 'Nothing is recorded until you review it.',
      linkTab: 'settings',
    }, now);
    return { workRequest: publicWorkRequest(result.record), ...(result.schedule ? { schedule: result.schedule } : {}), created: true };
  }
  try {
    const proposal = await proposePartnerBill(db, context, { evidenceId: input.evidenceId, accountId: input.accountId! }, idempotencyKey, now);
    const updated = await updateWorkRequest(db, context.grant.id, recordId, {
      status: proposal.proposalStatus as PartnerWorkRequestView['status'], proposalId: proposal.proposalId,
      sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl,
    }, now);
    return { workRequest: publicWorkRequest(updated ?? { ...result.record, proposalId: proposal.proposalId, sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl }), ...(result.schedule ? { schedule: result.schedule } : {}), created: result.created };
  } catch (error) {
    await updateWorkRequest(db, context.grant.id, recordId, { status: 'failed' }, now).catch(() => { /* keep the original refusal */ });
    throw error;
  }
}

function grantEffectiveStatusOf(grant: AgentGrantRecord, now: number): 'active' | 'revoked' | 'expired' {
  if (grant.revokedAt || grant.status === 'revoked') return 'revoked';
  if (grant.status === 'expired' || Date.parse(grant.expiresAt) <= now) return 'expired';
  return 'active';
}

/** The draft can move (a hand-over that ended gives it back as a new one): the evidence knows where it is now. */
async function workRequestView(db: Firestore, record: PartnerWorkRequestRecord): Promise<PartnerWorkRequestView> {
  const view = publicWorkRequest(record);
  if (record.kind !== 'draft_bill' || !record.sandboxId) return view;
  const evidence = (await db.collection(AGENT_EVIDENCE_COLLECTION).doc(record.evidenceId).get()).data() as AgentEvidenceRecord | undefined;
  const draft = evidence?.proposal ?? { sandboxId: record.sandboxId, stepId: record.proposalId || '', reviewUrl: record.reviewUrl };
  const status = await proposalStatusWithHandoff(db, draft, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } });
  return {
    ...view, sandboxId: draft.sandboxId, ...(draft.reviewUrl ? { reviewUrl: draft.reviewUrl } : {}),
    status: (status === 'accepted' || status === 'rejected' ? 'completed' : status) as PartnerWorkRequestView['status'],
  };
}

export async function partnerListWorkRequests(
  db: Firestore,
  context: AgentGrantContext,
  input: { limit?: number } = {},
  now = Date.now(),
): Promise<{ items: PartnerWorkRequestView[] }> {
  requireAgentOperation(context, 'status.read');
  const grant = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const limit = Math.min(Math.max(input.limit ?? PARTNER_PAGE_SIZE_DEFAULT, 1), PARTNER_PAGE_SIZE_MAX);
  const records = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).slice(0, limit);
  const views: PartnerWorkRequestView[] = [];
  for (const record of records) {
    views.push(await workRequestView(db, record));
  }
  return { items: views };
}

/** Owner settings: pause or resume a connected app's schedule. */
export async function setPartnerScheduleEnabled(
  db: Firestore, workspaceId: string, grantId: string, scheduleId: string, enabled: boolean, now = Date.now(),
): Promise<PartnerGrantPublic> {
  let updated: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    const schedules = grant.schedules ?? [];
    const index = schedules.findIndex(schedule => schedule.id === scheduleId);
    if (index < 0) throw new AgentGrantRefused('Schedule not found', 404, 'NOT_FOUND');
    const at = new Date(now).toISOString();
    const next = { ...schedules[index], enabled, updatedAt: at,
      ...(enabled ? { nextRunAt: nextPartnerSlot(schedules[index], now) } : {}) };
    const nextSchedules = [...schedules]; nextSchedules[index] = next;
    updated = { ...grant, schedules: nextSchedules, updatedAt: at };
    tx.set(ref, updated, { merge: false });
  });
  return publicGrantView(updated!, now);
}

/** Owner settings: remove a schedule; the saved work request remains as history. */
export async function removePartnerSchedule(
  db: Firestore, workspaceId: string, grantId: string, scheduleId: string, now = Date.now(),
): Promise<PartnerGrantPublic> {
  let updated: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    const schedules = grant.schedules ?? [];
    if (!schedules.some(schedule => schedule.id === scheduleId)) throw new AgentGrantRefused('Schedule not found', 404, 'NOT_FOUND');
    const at = new Date(now).toISOString();
    const workRequests = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).map(record =>
      record.scheduleId === scheduleId ? (({ scheduleId: _removed, ...rest }) => rest)(record) : record);
    updated = { ...grant, schedules: schedules.filter(schedule => schedule.id !== scheduleId), workRequests: workRequests as unknown as PartnerWorkRequestView[], updatedAt: at };
    tx.set(ref, updated, { merge: false });
  });
  return publicGrantView(updated!, now);
}

/** Run every due schedule once per slot. Revoked grants and disabled schedules never run. */
export async function runDuePartnerWorkRequests(db: Firestore, now = Date.now()): Promise<Array<{ grantId: string; scheduleId: string; workRequestId: string; outcome: string }>> {
  const nowIso = new Date(now).toISOString();
  const dueGrants = await db.collection(AGENT_GRANTS_COLLECTION).where('status', '==', 'active').get();
  const results: Array<{ grantId: string; scheduleId: string; workRequestId: string; outcome: string }> = [];
  for (const doc of dueGrants.docs) {
    const grant = doc.data() as AgentGrantRecord;
    const schedules = (grant.schedules ?? []).filter(schedule => schedule.enabled && schedule.nextRunAt <= nowIso);
    // its turn is not used up: what is due runs once after the owner's stop ends
    const workspace = schedules.length ? (await db.collection('workspaces').doc(grant.workspaceId).get()).data() : undefined;
    if (automationStopped(workspace) || booksAtRest(workspace)) continue;
    for (const schedule of schedules) {
      let claimed: { slot: string; record?: PartnerWorkRequestRecord } | null = null;
      await db.runTransaction(async tx => {
        claimed = null; // a run lost to another worker claimed nothing
        const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grant.id);
        const fresh = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
        if (!fresh || grantEffectiveStatusOf(fresh, now) !== 'active') return;
        const currentSchedules = fresh.schedules ?? [];
        const index = currentSchedules.findIndex(row => row.id === schedule.id && row.enabled && row.nextRunAt <= nowIso);
        if (index < 0) return;
        const slot = currentSchedules[index].nextRunAt;
        const nextSchedule = { ...currentSchedules[index], lastRunAt: nowIso, nextRunAt: nextPartnerSlot(currentSchedules[index], now), updatedAt: nowIso };
        const nextSchedules = [...currentSchedules]; nextSchedules[index] = nextSchedule;
        const records = (fresh.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
        const record = records.find(row => row.id === nextSchedule.workRequestId);
        tx.set(ref, { ...fresh, schedules: nextSchedules }, { merge: false });
        claimed = { slot, ...(record ? { record } : {}) };
      });
      const run = claimed as { slot: string; record?: PartnerWorkRequestRecord } | null;
      if (!run?.record) continue;
      const record = run.record;
      try {
        const claims: AgentAccessClaims = {
          grantId: grant.id, clientId: grant.clientId, personId: grant.personId, workspaceId: grant.workspaceId,
          tokenVersion: grant.tokenVersion, scope: grant.operations, aud: PARTNER_AUDIENCE, iss: PARTNER_ISSUER,
          iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 60,
        };
        const context = await resolveAgentGrantContext(db, claims, now);
        requireAgentOperation(context, 'work.request');
        if (record.kind === 'review_evidence') {
          await tellWaiting(db, grant, context.workspace, {
            title: `${grant.clientName} asked you to review evidence`, message: record.note || 'Nothing is recorded until you review it.',
            linkTab: 'settings',
          }, now);
          await updateWorkRequest(db, grant.id, record.id, { status: 'requested' }, now);
          results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: 'reminded' });
        } else {
          const key = `sched-${schedule.id}-${run.slot.replace(/[^0-9]/g, '').slice(0, 24)}`;
          // A new draft counts against the app's daily allowance, as when it asks itself. Reading an existing one does not.
          const evidence = (await db.collection(AGENT_EVIDENCE_COLLECTION).doc(record.evidenceId).get()).data() as AgentEvidenceRecord | undefined;
          const proposal = await runPartnerOperation(db, context, 'work.request',
            () => proposePartnerBill(db, context, { evidenceId: record.evidenceId, accountId: record.accountId! }, key, now),
            { budgetKind: evidence?.proposal ? 'request' : 'proposal', now });
          await updateWorkRequest(db, grant.id, record.id, {
            status: proposal.proposalStatus as PartnerWorkRequestView['status'], proposalId: proposal.proposalId,
            sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl,
          }, now);
          results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: proposal.created ? 'drafted' : 'existing' });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await recordAgentGrantError(db, grant.id, grant.workspaceId, 'SCHEDULE_RUN_FAILED', message, now);
        await updateWorkRequest(db, grant.id, record.id, { status: 'failed' }, now).catch(() => { /* run already recorded */ });
        results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: `failed:${message.slice(0, 80)}` });
      }
    }
  }
  return results;
}

/** Registered daily job entry point. */
export async function runDailyPartnerWorkRequests(): Promise<void> {
  await runDuePartnerWorkRequests(getDb());
  await returnEndedHandoffs(getDb());
  await removeUnusedOAuthClients(getDb());
  await tellUntoldWork(getDb());
  await bringNewAbilities(getDb());
}

/** Row helper used by status lookup so a work request id resolves to its own view. */
export async function partnerGetWorkRequest(db: Firestore, context: AgentGrantContext, id: string, now = Date.now()): Promise<PartnerWorkRequestView> {
  const grant = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const record = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).find(row => row.id === id);
  if (!record) throw new AgentGrantRefused('Status link not found for this grant', 404, 'NOT_FOUND');
  return workRequestView(db, record);
}

export async function partnerListStatus(
  db: Firestore,
  context: AgentGrantContext,
  input: { cursor?: string; limit?: number },
  now = Date.now(),
): Promise<{ items: PartnerStatusView[]; nextCursor: string | null }> {
  requireAgentOperation(context, 'status.read');
  const limit = Math.min(Math.max(input.limit ?? PARTNER_PAGE_SIZE_DEFAULT, 1), PARTNER_PAGE_SIZE_MAX);
  const offset = input.cursor ? decodeAgentCursor(input.cursor, context.grant.id) : 0;
  const all = await db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', context.workspaceId).get();
  // In a world-scoped workspace a retained draft's preview is refused (draftStatus), but that must
  // not take down the whole status page: scoped draft rows are left out before pagination, while
  // evidence, work-request and question rows stay readable. A draft asked for on its own still
  // gets the refusal from partnerGetStatus.
  const draftRows = isAssistantWorldScoped(context.workspace) ? []
    : (context.grant.drafts ?? []).map(draft => ({ id: draft.id, createdAt: draft.createdAt, view: () => draftStatus(db, context, draft) }));
  const rows = [
    ...all.docs.map(doc => doc.data() as AgentEvidenceRecord).filter(record => record.grantId === context.grant.id)
      .map(record => ({ id: record.id, createdAt: record.createdAt, view: () => statusViewOf(db, record) })),
    ...draftRows,
  ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id)));
  const restoredAt = await lastRestoreAt(db, context.workspaceId);
  // a connection's questions are one row, above its other work on the first page
  const questions = offset === 0 ? await questionsStatus(db, context) : null;
  const page = rows.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  // Re-check the live grant before releasing the page: revocation stops status links too.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  return {
    items: [...(questions ? [questions] : []), ...await Promise.all(page.map(async row => withDecision(await row.view(), restoredAt)))],
    nextCursor: nextOffset < rows.length ? encodeAgentCursor(context.grant.id, nextOffset) : null,
  };
}

export async function partnerGetStatus(db: Firestore, context: AgentGrantContext, id: string, now = Date.now()): Promise<PartnerStatusView> {
  const [view, restoredAt] = await Promise.all([statusOf(db, context, id, now), lastRestoreAt(db, context.workspaceId)]);
  // a finished request says only `completed`: the word is in the proposal behind it
  if (view.kind !== 'work_request' || view.status !== 'completed' || !view.evidenceId) return withDecision(view, restoredAt, view.status === 'failed' ? 'not_prepared' : view.status);
  const evidence = (await db.collection(AGENT_EVIDENCE_COLLECTION).doc(view.evidenceId).get()).data() as AgentEvidenceRecord | undefined;
  return withDecision(view, restoredAt, evidence?.grantId === context.grant.id ? (await statusViewOf(db, evidence)).status : view.status);
}

async function statusOf(db: Firestore, context: AgentGrantContext, id: string, now: number): Promise<PartnerStatusView> {
  requireAgentOperation(context, 'status.read');
  const workRequest = ((context.grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).find(row => row.id === id);
  if (workRequest) {
    const view = await partnerGetWorkRequest(db, context, id, now);
    return {
      id: view.id, kind: 'work_request', status: view.status, evidenceId: view.evidenceId,
      ...(view.proposalId ? { proposalId: view.proposalId } : {}), ...(view.sandboxId ? { sandboxId: view.sandboxId } : {}),
      ...(view.reviewUrl ? { reviewUrl: view.reviewUrl } : {}), workRequestId: view.id,
      createdAt: view.createdAt, updatedAt: view.updatedAt,
    };
  }
  const questions = id === PARTNER_QUESTIONS_ID ? await questionsStatus(db, context) : null;
  // the assistant is told to look here for answers: before it asked anything there is nothing yet, which is not an error
  if (id === PARTNER_QUESTIONS_ID && !questions) return { id, kind: 'questions', status: 'none', questions: [], createdAt: context.grant.createdAt, updatedAt: context.grant.createdAt };
  if (questions) {
    // the answers are private: a connection that ended while they were read gets none
    await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
    return questions;
  }
  const draft = (context.grant.drafts ?? []).find(row => row.id === id);
  if (draft) {
    const view = await draftStatus(db, context, draft);
    await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
    return view;
  }
  const all = await db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', context.workspaceId).get();
  const record = all.docs.map(doc => doc.data() as AgentEvidenceRecord)
    .filter(row => row.grantId === context.grant.id)
    .find(row => row.id === id || row.proposal?.proposalId === id || row.proposal?.stepId === id || row.proposal?.sandboxId === id);
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  if (!record) throw new AgentGrantRefused('Status link not found for this grant', 404, 'NOT_FOUND');
  return statusViewOf(db, record);
}
