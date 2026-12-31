import crypto from 'node:crypto';
import type { Request } from 'express';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { commandRegistry } from '../commands/defaultRegistry';
import { documentSaveCommand } from '../commands/attachments';
import { runRegisteredCommand, CommandRefusal } from '../utils/commandExecutor';
import { stageDomainEventsInTx } from '../events/outboxDispatcher';
import { recordAssistantTurn, type AssistantTurnMetric } from './assistantTurn';
import {
  DEFAULT_LEASE_SECONDS,
  failBackgroundJob,
  getBackgroundJob,
  redactJobError,
  startedByNight,
  type BackgroundJobProgress,
  type BackgroundJobRecord,
} from '../jobs/backgroundJobs';
import { automationStopped, booksAtRest } from '../../lib/scheduledWork';
import { labelsNamedIn, labelThatDiffers } from '../../lib/labelsInText';
import type { DimensionDefinition, DimensionNode } from '../../model/ledger';
import { looksLikeSameBill, sameBillNumber, type ReviewBill } from '../../lib/duplicateBills';
import type { EvidenceProposal } from '../integrations/evidenceIntake';
import { progressOf } from './agentRunView';
import { entryCounts } from './billSourceGuard';
import type { AgentRunPhase, AgentRunRecord } from './agentRuns';
import { ASSISTANT_HOLD_MS, assistantLimitRefusal, assistantUsage } from '../middleware/planCapacity';

/** A finished or cancelled run is kept this long. Daily preparation counts on it to know which files were tried. */
export const RUN_KEPT_DAYS = 30;

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * The operation id of one live step. It carries the attempt: a step that was undone after a failure must run again on
 * the next attempt, and with the same id the command would answer "already done" and write nothing. What stops a second
 * bill is its id, which comes from the file's content.
 */
export function stepOperationId(job: Pick<BackgroundJobRecord, 'id' | 'attempt'>, step: 'bill' | 'link' | 'cleanup', key: string): string {
  return `evrun_${sha256([job.id, job.attempt, step, key].join('\u001f')).slice(0, 40)}`;
}

/** A request in a person's name for work they turned on; `opId` makes the same work happen once. */
export function syntheticReq(actorUid: string, opId: string, body: Record<string, unknown>): Request {
  const headers: Record<string, string> = { 'idempotency-key': opId, 'x-operation-id': opId };
  return {
    method: 'POST',
    path: '/api/v1/commands/agent-run',
    headers,
    header: (name: string) => headers[name.toLowerCase()],
    get: (name: string) => headers[name.toLowerCase()],
    params: {},
    query: {},
    body,
    user: { uid: actorUid } satisfies RequestUser,
  } as unknown as Request;
}

export function stepProgress(run: AgentRunRecord, phase: AgentRunPhase): BackgroundJobProgress {
  const progress = progressOf(run, phase);
  return {
    phase,
    processed: progress.processed,
    total: progress.total,
    prepared: progress.prepared,
    skippedDuplicates: progress.skippedDuplicates,
    failed: progress.failed,
    steps: Object.fromEntries(run.steps.map(step => [step.documentId, {
      status: step.status,
      canonicalDocumentId: step.canonicalDocumentId,
      sourceVersion: step.sourceVersion,
      billId: step.billId ?? null,
    }])),
  };
}

export async function commandOrRefuse(
  db: Firestore,
  actorUid: string,
  workspaceId: string,
  commandName: 'bill.create' | 'bill.delete' | 'document.save',
  opId: string,
  input: Record<string, unknown>,
  definition = commandRegistry.get(commandName),
): Promise<unknown> {
  if (!definition) throw new CommandRefusal(`Unknown command ${commandName}`, 500, 'UNKNOWN_COMMAND');
  const outcome = await runRegisteredCommand(syntheticReq(actorUid, opId, input), { definition, workspaceId, input }, { getDb: () => db });
  if (!outcome.ok) throw new CommandRefusal(outcome.message, outcome.status, outcome.code ?? 'COMMAND_REFUSED');
  return outcome.data;
}

export function billIdFromResult(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const row = data as Record<string, unknown>;
    for (const key of ['documentId', 'id', 'billId']) {
      if (typeof row[key] === 'string' && row[key]) return row[key] as string;
    }
  }
  return fallback;
}

export async function saveRunGuarded(db: Firestore, run: AgentRunRecord): Promise<AgentRunRecord> {
  return db.runTransaction(async tx => {
    const ref = db.collection('agentRuns').doc(run.id);
    const existing = (await tx.get(ref)).data() as AgentRunRecord | undefined;
    if (existing && existing.workspaceId !== run.workspaceId) throw new Error('Agent run belongs to another workspace');
    if (existing?.status === 'cancelled' && run.status !== 'cancelled') return existing;
    if (existing && ['succeeded', 'failed'].includes(existing.status) && run.status !== existing.status) return existing;
    // paused while a failed try was being written down: the pause stands
    if (existing?.pausedAt && !['succeeded', 'failed', 'cancelled'].includes(run.status)) return existing;
    tx.set(ref, run);
    return run;
  });
}

/** Save a worker step only while this worker still owns the job lease and the run is not cancelled. */
export async function saveRunFenced(db: Firestore, job: BackgroundJobRecord, run: AgentRunRecord): Promise<boolean> {
  return db.runTransaction(async tx => {
    const jobRef = db.collection('backgroundJobs').doc(job.id);
    const latestJob = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (!latestJob || latestJob.status !== 'running' || latestJob.leaseToken !== job.leaseToken) return false;
    const runRef = db.collection('agentRuns').doc(run.id);
    const existing = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
    if (existing && existing.workspaceId !== run.workspaceId) throw new Error('Agent run belongs to another workspace');
    if (existing?.status === 'cancelled' && run.status !== 'cancelled') return false;
    if (existing && ['succeeded', 'failed'].includes(existing.status) && run.status !== existing.status) return false;
    tx.set(runRef, run);
    return true;
  });
}

/** Heartbeat the job lease and save the run together, fenced by the current lease token. */
export async function updateRunFenced(
  db: Firestore,
  job: BackgroundJobRecord,
  run: AgentRunRecord,
  phase: AgentRunPhase,
  now: Date = new Date(),
): Promise<boolean> {
  const progress = stepProgress(run, phase);
  const nowIso = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + DEFAULT_LEASE_SECONDS * 1000).toISOString();
  return db.runTransaction(async tx => {
    const jobRef = db.collection('backgroundJobs').doc(job.id);
    const latestJob = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (!latestJob || latestJob.status !== 'running' || latestJob.leaseToken !== job.leaseToken) return false;
    const runRef = db.collection('agentRuns').doc(run.id);
    const existing = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
    if (existing && existing.workspaceId !== run.workspaceId) throw new Error('Agent run belongs to another workspace');
    if (existing && ['succeeded', 'failed', 'cancelled'].includes(existing.status)) return false;
    tx.set(jobRef, { ...latestJob, progress, leaseExpiresAt, updatedAt: nowIso });
    tx.set(runRef, { ...run, updatedAt: nowIso });
    return true;
  });
}

/**
 * The nightly preparation looks before each file whether the owner stopped automatic work. If so the job waits as it is,
 * with no attempt used up, and goes on with the next file after the stop ends. A run a person started goes on.
 */
export async function pausedByOwner(db: Firestore, job: BackgroundJobRecord, run: AgentRunRecord, now: Date): Promise<boolean> {
  if (!startedByNight(job)) return false;
  return db.runTransaction(async tx => {
    const ws = (await tx.get(db.collection('workspaces').doc(run.workspaceId))).data();
    if (!automationStopped(ws) && !booksAtRest(ws)) return false;
    const jobRef = db.collection('backgroundJobs').doc(job.id);
    const latestJob = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (latestJob?.status !== 'running' || latestJob.leaseToken !== job.leaseToken) return true;
    const at = now.toISOString();
    tx.set(jobRef, { ...latestJob, status: 'queued', attempt: Math.max(0, latestJob.attempt - 1), leaseToken: null, leaseExpiresAt: null, nextRunAt: at, updatedAt: at });
    tx.set(db.collection('agentRuns').doc(run.id), { ...run, status: 'queued', updatedAt: at });
    return true;
  });
}

export const EVIDENCE_ALREADY_LINKED = 'EVIDENCE_ALREADY_LINKED';

type LinkedFile = { linkedCollection?: unknown; linkedId?: unknown; linkedTransactionId?: unknown; [key: string]: unknown };
type RowReader = (collection: string, id: string) => Promise<Record<string, unknown> | undefined>;

/**
 * The record a file already belongs to: the bill or other record it is linked to, or the journal entry recorded from it.
 * A link to a record that is gone is no link, and neither is one to an entry that was reversed.
 */
export async function liveFileLink(read: RowReader, workspaceId: string, file: LinkedFile | undefined): Promise<{ collection: string; id: string } | null> {
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  for (const [collection, id] of [[text(file?.linkedCollection), text(file?.linkedId)], ['transactions', text(file?.linkedTransactionId)]]) {
    if (!collection || !id) continue;
    const row = await read(collection, id);
    if (row?.workspaceId === workspaceId && (collection !== 'transactions' || entryCounts(row))) return { collection, id };
  }
  return null;
}

/** `document.save` that leaves a file alone when a person linked it to another record while the run was working. */
const linkUnlessTaken: typeof documentSaveCommand = {
  ...documentSaveCommand,
  async handler(ctx, tx, input) {
    const file = (await tx.get(ctx.db.collection('documents').doc(String(input.id)))).data() as LinkedFile | undefined;
    const taken = await liveFileLink(async (collection, id) => (await tx.get(ctx.db.collection(collection).doc(id))).data(), ctx.workspaceId, file);
    if (taken && taken.id !== input.linkedId) {
      throw new CommandRefusal('This file was linked to another record while it was being prepared; that link was kept.', 409, EVIDENCE_ALREADY_LINKED);
    }
    return documentSaveCommand.handler(ctx, tx, input);
  },
};

export async function linkEvidenceDocument(
  db: Firestore,
  input: { actorUid: string; workspaceId: string; job: BackgroundJobRecord; contentHash: string; documentId: string; billId: string; label: string },
): Promise<void> {
  await commandOrRefuse(db, input.actorUid, input.workspaceId, 'document.save', stepOperationId(input.job, 'link', input.contentHash), {
    id: input.documentId,
    linkedCollection: 'bills',
    linkedId: input.billId,
    linkedLabel: input.label.slice(0, 120),
  }, linkUnlessTaken as never);
}

/**
 * What a person should know before issuing the prepared bill: bills already in the books that look like it, and the
 * labels the file names. Cues only: no file is skipped and no label is set because of them.
 */
export async function preparedBillNote(db: Firestore, workspaceId: string, proposal: Pick<EvidenceProposal, 'vendorName' | 'number' | 'date' | 'amountCents' | 'currency'>, content: string): Promise<string | undefined> {
  const [workspaceRow, sameAmount, nodeRows] = await Promise.all([
    db.collection('workspaces').doc(workspaceId).get(),
    db.collection('bills').where('workspaceId', '==', workspaceId).where('amountCents', '==', proposal.amountCents).get(),
    db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).get(),
  ]);
  const workspace = workspaceRow.data() as { currency?: string; dimensions?: DimensionDefinition[]; dimensionNodes?: DimensionNode[] } | undefined;
  // older books keep the values on the workspace itself
  const nodes = nodeRows.empty ? (Array.isArray(workspace?.dimensionNodes) ? workspace.dimensionNodes : [])
    : nodeRows.docs.map(row => ({ ...row.data(), id: String(row.data().id || row.id) }) as DimensionNode);
  const named = labelsNamedIn(content, nodes, Array.isArray(workspace?.dimensions) ? workspace.dimensions : [], proposal.vendorName);
  const home = String(workspace?.currency ?? '');
  const nameOf = (bill: ReviewBill) => `bill ${bill.number || bill.id}`;
  const same: ReviewBill[] = [];
  const apart: string[] = [];
  for (const row of sameAmount.docs) {
    const bill = { ...row.data(), id: row.id } as ReviewBill;
    if (!looksLikeSameBill({ ...bill, currency: bill.currency || home }, proposal)) continue;
    // one supplier number is one bill, whatever its label says
    const other = sameBillNumber(bill, proposal) ? undefined : labelThatDiffers(row.data(), named, nodes);
    if (other) apart.push(`${nameOf(bill)} (${other.named.dimension}: ${other.value})`); else same.push(bill);
  }
  const notes = [
    same.length > 0 && `Looks like ${same.slice(0, 3).map(nameOf).join(', ')}, already in the books. Both were kept; check before you issue this one.`,
    apart.length > 0 && `Same amount as ${apart.slice(0, 3).join(', ')}, but this file names another label, so it is probably a separate bill.`,
    named.length > 0 && `The file names ${named.slice(0, 3).map(label => `${label.dimension}: ${label.value}`).join(', ')}. No label is set on the draft yet.`,
  ].filter(Boolean);
  return notes.length > 0 ? notes.join(' ') : undefined;
}

/** Redacted run-state notice through the existing transactional outbox; no filename, bytes or PII. */
export async function publishAgentRunNotice(db: Firestore, run: AgentRunRecord): Promise<void> {
  if (db.sandboxId) return;
  const occurredAt = new Date().toISOString();
  const id = `evt_run_${sha256(`${run.id}\u001f${run.status}\u001f${run.phase}`).slice(0, 48)}`;
  await db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(id);
    if ((await tx.get(ref)).exists) return;
    stageDomainEventsInTx(db, tx, [{
      id,
      type: 'command.committed',
      version: 1,
      workspaceId: run.workspaceId,
      actorUid: run.actorUid,
      commandName: 'agent.run',
      entityType: 'agentRuns',
      entityId: run.id,
      occurredAt,
      payload: {
        runId: run.id,
        kind: run.kind,
        status: run.status,
        phase: run.phase,
        progress: run.progress,
        ...(run.lastErrorCode ? { errorCode: run.lastErrorCode } : {}),
      },
    }], { now: new Date(occurredAt) });
  });
}

export function settleMetric(ok: boolean, totalMs: number): AssistantTurnMetric {
  return {
    path: 'model',
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    toolsOffered: 0,
    toolsCalled: [],
    toolCacheHits: 0,
    answerMs: 0,
    totalMs: Math.max(0, Math.round(totalMs)),
    costCents: 0,
    ok,
  };
}

export async function settleReservation(db: Firestore, run: AgentRunRecord, ok: boolean): Promise<AgentRunRecord> {
  if (!run.reservationId || run.usageSettled) return run;
  const startedMs = Date.parse(run.startedAt || run.createdAt);
  const totalMs = Number.isFinite(startedMs) ? Date.now() - startedMs : 0;
  await recordAssistantTurn(db, run.workspaceId, run.actorUid, settleMetric(ok, totalMs), run.reservationId);
  return { ...run, usageSettled: true };
}

async function findRun(db: Firestore, workspaceId: string, runId: string): Promise<AgentRunRecord | null> {
  const snap = await db.collection('agentRuns').doc(runId).get();
  const run = snap.data() as AgentRunRecord | undefined;
  return run && run.workspaceId === workspaceId ? run : null;
}

export async function handleJobFailure(
  db: Firestore,
  job: BackgroundJobRecord,
  error: unknown,
  progress?: BackgroundJobProgress,
  now: Date = new Date(),
): Promise<void> {
  const failed = await failBackgroundJob(db, { jobId: job.id, leaseToken: job.leaseToken!, error, progress, now });
  if (!failed.ok) return;
  // a row without its payload fails alone: a throw here would end the drain, and with it the work behind this row
  const payload = job.payload ?? {};
  const runId = String(payload.runId || '');
  const run = runId ? await findRun(db, job.workspaceId, runId) : null;
  if (!run) {
    // A row without its run still releases the usage hold it was created with.
    const reservationId = typeof payload.reservationId === 'string' ? payload.reservationId : '';
    if (reservationId) await recordAssistantTurn(db, job.workspaceId, job.actorUid, settleMetric(false, 0), reservationId);
    return;
  }
  if (['succeeded', 'cancelled', 'failed'].includes(run.status)) {
    if (!run.usageSettled && run.reservationId) {
      const settled = await settleReservation(db, run, false);
      if (settled.usageSettled !== run.usageSettled) await saveRunGuarded(db, settled);
    }
    return;
  }
  const redacted = redactJobError(error);
  const nowIso = now.toISOString();
  if (failed.deadLettered) {
    let next: AgentRunRecord = {
      ...run,
      status: 'failed',
      phase: 'done',
      progress: progressOf(run, 'done'),
      lastError: redacted.message,
      lastErrorCode: redacted.code,
      updatedAt: nowIso,
      completedAt: nowIso,
      retainUntil: addDays(nowIso, 90),
    };
    next = await settleReservation(db, next, false);
    const saved = await saveRunGuarded(db, next);
    await publishAgentRunNotice(db, saved).catch(() => undefined);
  } else {
    const next: AgentRunRecord = {
      ...run,
      status: 'waiting_retry',
      lastError: redacted.message,
      lastErrorCode: redacted.code,
      updatedAt: nowIso,
    };
    const saved = await saveRunGuarded(db, next);
    await publishAgentRunNotice(db, saved).catch(() => undefined);
  }
}

export async function pruneAgentRuns(db: Firestore, now = new Date(), limit = 100): Promise<number> {
  if (db.sandboxId) return 0;
  const snap = await db.collection('agentRuns').where('status', 'in', ['succeeded', 'failed', 'cancelled']).get();
  let removed = 0;
  for (const doc of snap.docs) {
    if (removed >= limit) break;
    const run = doc.data() as AgentRunRecord;
    if (!run.retainUntil || Date.parse(run.retainUntil) > now.getTime()) continue;
    await doc.ref.delete();
    removed++;
  }
  return removed;
}

export async function cleanupCancelledDraft(
  db: Firestore,
  job: BackgroundJobRecord,
  runId: string,
  actorUid: string,
  billId: string,
): Promise<void> {
  const [runSnap, freshJob] = await Promise.all([
    db.collection('agentRuns').doc(runId).get(),
    getBackgroundJob(db, job.id),
  ]);
  const freshRun = runSnap.data() as AgentRunRecord | undefined;
  if (freshRun?.status !== 'cancelled' && freshJob?.status !== 'cancelled') return;
  await commandOrRefuse(db, actorUid, job.workspaceId, 'bill.delete', stepOperationId(job, 'cleanup', billId), { id: billId }).catch(() => undefined);
}

/** A stopped run whose worker was gone (paused, or it crashed) may have saved a draft it never wrote down. */
export async function cleanupUnrecordedDrafts(db: Firestore, run: AgentRunRecord): Promise<void> {
  const job = await getBackgroundJob(db, run.jobId);
  if (!job) return;
  const recorded = new Set(run.steps.map(step => step.billId).filter(Boolean));
  const bills = await db.collection('bills').where('workspaceId', '==', run.workspaceId).where('metadata.evidenceRunId', '==', run.id).get();
  for (const bill of bills.docs) {
    if (!recorded.has(bill.id) && bill.data()?.status === 'draft') await cleanupCancelledDraft(db, job, run.id, run.actorUid, bill.id);
  }
}

/** #1470 D11: a run that needs a model stops with this code when the AI allowance is used up. */
export const AI_BUDGET_EXPIRED = 'AI_BUDGET_EXPIRED' as const;

/**
 * Expire a run whose allowance was already used up before it could call the model. A background run
 * that makes no model call has no reservation, so it never checks or consumes the allowance and never
 * expires here. The run's own in-flight reservation is left out of the check, then released by the
 * standard failure handler. Returns the refusal message, or null when the run may continue.
 */
export async function expireAgentRunBudget(db: Firestore, run: AgentRunRecord, now: Date): Promise<string | null> {
  if (!run.reservationId || run.usageSettled) return null;
  const ws = (await db.collection('workspaces').doc(run.workspaceId).get()).data();
  if (!ws) return null;
  const usage = (await assistantUsage(db, run.workspaceId, ws, now))!;
  const own = (await db.collection('billingLedgerTraces').doc(run.reservationId).get()).data() as
    { aiCredits?: unknown; timestamp?: unknown; assistantTurn?: { reserved?: unknown } } | undefined;
  // assistantUsage counts a row's model turn for the whole month, including a lapsed reservation,
  // but counts the reservation's credit hold only while it has not lapsed. Subtract the own model turn
  // whenever it is in this month; subtract the own credit hold only while it is still counted there.
  const at = typeof own?.timestamp === 'string' ? own.timestamp : '';
  const inMonth = own?.assistantTurn?.reserved === true && at.slice(0, 7) === usage.month;
  const held = inMonth && at >= new Date(now.getTime() - ASSISTANT_HOLD_MS).toISOString();
  const ownCredits = Number(own?.aiCredits);
  const hold = held && Number.isFinite(ownCredits) ? Math.max(0, ownCredits) : 0;
  const base = {
    ...usage,
    modelTurns: Math.max(0, usage.modelTurns - (inMonth ? 1 : 0)),
    credits: { ...usage.credits!, used: Math.max(0, usage.credits!.used - hold) },
  };
  return assistantLimitRefusal(base)?.message ?? null;
}
