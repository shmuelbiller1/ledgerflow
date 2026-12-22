import crypto from 'node:crypto';
import type { Request } from 'express';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { commandRegistry } from '../commands/defaultRegistry';
import { runRegisteredCommand, CommandRefusal } from '../utils/commandExecutor';
import { reserveAssistantModelTurn } from '../middleware/planCapacity';
import { recordAssistantTurn, type AssistantTurnMetric } from './assistantTurn';
import { SecurityService } from '../../services/securityService';
import { stageDomainEventsInTx } from '../events/outboxDispatcher';
import {
  backgroundJobDocId,
  backgroundJobPayloadHash,
  cancelBackgroundJob,
  claimBackgroundJobs,
  completeBackgroundJob,
  enqueueBackgroundJob,
  failBackgroundJob,
  findBackgroundJobByKey,
  getBackgroundJob,
  heartbeatBackgroundJob,
  pruneBackgroundJobs,
  recoverExpiredBackgroundJobs,
  redactJobError,
  type BackgroundJobProgress,
  type BackgroundJobRecord,
} from '../jobs/backgroundJobs';
import {
  assertEvidenceConnectionUsable,
  evidenceBillId,
  matchEvidenceDocument,
  normalizeEvidenceSource,
  proposeEvidenceBill,
  type EvidenceProposal,
  type EvidenceSourceDocument,
} from '../integrations/evidenceIntake';

/**
 * Section D workflow progress and worker. The queue lives in jobs/backgroundJobs.ts (F-24); this
 * service owns the person-visible run, the evidence.prepare_bills handler, usage reservation and
 * settlement, and the redacted run-state notice through the existing outbox.
 *
 * The worker has no assistant path: it writes only non-posting draft bills and document links through
 * the registered person commands (`bill.create`, `document.save`) with the starter's identity and
 * live re-authorization inside the command runner. The assistant's Section C boundary is untouched
 * and no assistant read collection is widened to these private tables.
 */

export const EVIDENCE_INTAKE_JOB_KIND = 'evidence.prepare_bills' as const;

export type AgentRunStatus = 'queued' | 'running' | 'waiting_retry' | 'succeeded' | 'failed' | 'cancelled';
export type AgentRunPhase = 'queued' | 'collect' | 'analyze' | 'prepare' | 'done';
export type AgentRunStepStatus = 'pending' | 'analyzed' | 'prepared' | 'skipped_duplicate' | 'failed';

export interface AgentRunStep {
  documentId: string;
  canonicalDocumentId: string;
  sourceVersion: string;
  contentHash: string;
  name: string;
  status: AgentRunStepStatus;
  matchedBy?: 'external_link' | 'content_hash' | 'new';
  proposal?: EvidenceProposal;
  billId?: string;
  linked?: boolean;
  note?: string;
  error?: string;
}

export interface AgentRunProgress {
  phase: AgentRunPhase;
  total: number;
  processed: number;
  prepared: number;
  skippedDuplicates: number;
  failed: number;
  percent: number;
}

export interface AgentRunRecord {
  id: string;
  workspaceId: string;
  actorUid: string;
  jobId: string;
  kind: typeof EVIDENCE_INTAKE_JOB_KIND;
  status: AgentRunStatus;
  phase: AgentRunPhase;
  documentIds: string[];
  progress: AgentRunProgress;
  steps: AgentRunStep[];
  reservationId?: string | null;
  usageSettled?: boolean;
  lastError?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  retainUntil?: string | null;
}

export interface PublicAgentRun {
  id: string;
  status: AgentRunStatus;
  phase: AgentRunPhase;
  progress: AgentRunProgress;
  steps: Array<{
    documentId: string;
    canonicalDocumentId: string;
    name: string;
    status: AgentRunStepStatus;
    sourceVersion: string;
    matchedBy?: string;
    proposal?: EvidenceProposal;
    billId?: string;
    linked?: boolean;
    note?: string;
    error?: string;
  }>;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export class AgentRunRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.name = 'AgentRunRefused';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function hasControlChars(value: string): boolean {
  return /\s/.test(value) || Array.from(value).some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

export function agentRunIdForJob(workspaceId: string, jobId: string): string {
  return `run_${sha256(`${workspaceId}\u001f${jobId}`).slice(0, 40)}`;
}

function progressOf(run: Pick<AgentRunRecord, 'documentIds' | 'steps'>, phase: AgentRunPhase): AgentRunProgress {
  const total = run.documentIds.length;
  const prepared = run.steps.filter(step => step.status === 'prepared').length;
  const skippedDuplicates = run.steps.filter(step => step.status === 'skipped_duplicate').length;
  const failed = run.steps.filter(step => step.status === 'failed').length;
  const processed = prepared + skippedDuplicates + failed;
  return {
    phase,
    total,
    processed,
    prepared,
    skippedDuplicates,
    failed,
    percent: total === 0 ? 100 : Math.min(100, Math.round((processed / total) * 100)),
  };
}

function scrub(value: unknown, max = 300): string {
  return SecurityService.scrubPII(String(value ?? ''))
    .replace(/Bearer\s+\S+/gi, 'Bearer [masked]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .slice(0, max);
}

export function toPublicAgentRun(run: AgentRunRecord): PublicAgentRun {
  return {
    id: run.id,
    status: run.status,
    phase: run.phase,
    progress: run.progress,
    steps: run.steps.map(step => ({
      documentId: step.documentId,
      canonicalDocumentId: step.canonicalDocumentId,
      name: step.name,
      status: step.status,
      sourceVersion: step.sourceVersion,
      ...(step.matchedBy ? { matchedBy: step.matchedBy } : {}),
      ...(step.proposal ? { proposal: step.proposal } : {}),
      ...(step.billId ? { billId: step.billId } : {}),
      ...(step.linked !== undefined ? { linked: step.linked } : {}),
      ...(step.note ? { note: step.note } : {}),
      ...(step.error ? { error: step.error } : {}),
    })),
    error: run.lastError ? scrub(run.lastError) : null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    startedAt: run.startedAt ?? null,
    completedAt: run.completedAt ?? null,
  };
}

async function getAgentRunRecord(db: Firestore, workspaceId: string, runId: string): Promise<AgentRunRecord | null> {
  const snap = await db.collection('agentRuns').doc(runId).get();
  const run = snap.data() as AgentRunRecord | undefined;
  if (!run || run.workspaceId !== workspaceId) return null;
  return run;
}

export async function getAgentRun(db: Firestore, workspaceId: string, runId: string): Promise<PublicAgentRun | null> {
  const run = await getAgentRunRecord(db, workspaceId, runId);
  return run ? toPublicAgentRun(run) : null;
}

export async function listAgentRuns(db: Firestore, workspaceId: string, limit = 20): Promise<PublicAgentRun[]> {
  const capped = Math.max(1, Math.min(limit, 50));
  const snap = await db.collection('agentRuns')
    .where('workspaceId', '==', workspaceId)
    .orderBy('createdAt', 'desc')
    .limit(capped)
    .get();
  return snap.docs
    .map(doc => doc.data() as AgentRunRecord)
    .filter(run => run.workspaceId === workspaceId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(toPublicAgentRun);
}

async function saveAgentRun(db: Firestore, run: AgentRunRecord): Promise<void> {
  await db.runTransaction(async tx => {
    const ref = db.collection('agentRuns').doc(run.id);
    const existing = (await tx.get(ref)).data() as AgentRunRecord | undefined;
    if (existing && existing.workspaceId !== run.workspaceId) {
      throw new Error('Agent run belongs to another workspace');
    }
    tx.set(ref, run);
  });
}

/** Redacted run-state notice through the existing transactional outbox; no filename, bytes or PII. */
async function publishAgentRunNotice(db: Firestore, run: AgentRunRecord): Promise<void> {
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

function settleMetric(ok: boolean, totalMs: number): AssistantTurnMetric {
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

async function settleReservation(db: Firestore, run: AgentRunRecord, ok: boolean): Promise<AgentRunRecord> {
  if (!run.reservationId || run.usageSettled) return run;
  const startedMs = Date.parse(run.startedAt || run.createdAt);
  const totalMs = Number.isFinite(startedMs) ? Date.now() - startedMs : 0;
  await recordAssistantTurn(db, run.workspaceId, run.actorUid, settleMetric(ok, totalMs), run.reservationId);
  return { ...run, usageSettled: true };
}

function syntheticReq(actorUid: string, opId: string, body: Record<string, unknown>): Request {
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

function normalizeDocumentIds(input: unknown): string[] {
  if (!Array.isArray(input)) throw new AgentRunRefused('Select one or more Gmail Vault files.', 400, 'INVALID_INPUT');
  const ids = Array.from(new Set(input.map(value => String(value ?? '').trim()).filter(Boolean)));
  if (ids.length === 0) throw new AgentRunRefused('Select one or more Gmail Vault files.', 400, 'INVALID_INPUT');
  if (ids.length > 50) throw new AgentRunRefused('Select at most 50 files for one run.', 400, 'INVALID_INPUT');
  if (ids.some(id => id.length > 200 || id.includes('/') || hasControlChars(id))) {
    throw new AgentRunRefused('One of the selected file ids is not valid.', 400, 'INVALID_INPUT');
  }
  return ids;
}

/**
 * The one person-triggered action: reserve usage, enqueue the durable job and create its run.
 * Repeating the same idempotency key with the same files returns the existing run.
 */
export async function startEvidenceIntakeRun(
  db: Firestore,
  input: {
    workspaceId: string;
    actorUser: RequestUser;
    documentIds: unknown;
    idempotencyKey?: string;
    now?: Date;
  },
): Promise<{ run: PublicAgentRun; created: boolean }> {
  if (db.sandboxId) throw new AgentRunRefused('Evidence intake requires the live database.', 400, 'LIVE_DATABASE_REQUIRED');
  const documentIds = normalizeDocumentIds(input.documentIds);
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const idempotencyKey = String(input.idempotencyKey || '').trim() || `evidence:${crypto.randomUUID()}`;
  if (idempotencyKey.length > 200 || hasControlChars(idempotencyKey)) {
    throw new AgentRunRefused('The request key is not valid.', 400, 'INVALID_INPUT');
  }
  const sortedIds = [...documentIds].sort();
  const requestPayloadHash = sha256(JSON.stringify({ sortedIds }));

  const existingJob = await findBackgroundJobByKey(db, { workspaceId: input.workspaceId, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey });
  if (existingJob) {
    const priorRequestHash = typeof existingJob.payload?.requestHash === 'string'
      ? existingJob.payload.requestHash
      : backgroundJobPayloadHash({ documentIds: existingJob.payload?.documentIds });
    if (priorRequestHash !== requestPayloadHash) {
      throw new AgentRunRefused('That request key was already used with different files.', 409, 'IDEMPOTENCY_CONFLICT');
    }
    const existingRun = await getAgentRunRecord(db, input.workspaceId, agentRunIdForJob(input.workspaceId, existingJob.id));
    if (existingRun) return { run: toPublicAgentRun(existingRun), created: false };
    throw new AgentRunRefused('The existing run could not be loaded.', 409, 'RUN_NOT_FOUND');
  }

  // Validate selected files before reserving usage or writing queue state.
  const docs: EvidenceSourceDocument[] = [];
  for (const id of documentIds) {
    const snap = await db.collection('documents').doc(id).get();
    const doc = snap.data() as EvidenceSourceDocument | undefined;
    if (!snap.exists || !doc || doc.workspaceId !== input.workspaceId) {
      throw new AgentRunRefused('One of the selected files is not in this workspace.', 404, 'NOT_FOUND');
    }
    docs.push({ ...doc, id: snap.id });
  }
  for (const doc of docs) {
    try {
      await normalizeEvidenceSource(db, { workspaceId: input.workspaceId, doc, link: null });
    } catch (err) {
      const raw = err as { status?: number; code?: string; message?: string };
      throw new AgentRunRefused(raw.message || 'A selected file is not a valid Gmail Vault file.', raw.status || 400, raw.code || 'INVALID_INPUT');
    }
  }

  const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
  const workspace = wsSnap.data() as Record<string, unknown> | undefined;
  if (!workspace) throw new AgentRunRefused('Workspace not found.', 404, 'NOT_FOUND');

  const reservation = await reserveAssistantModelTurn(db, input.workspaceId, input.actorUser.uid, workspace);
  if ('refusal' in reservation) {
    throw new AgentRunRefused(reservation.refusal.message, 402, reservation.refusal.code, { usage: reservation.refusal.usage });
  }

  const jobId = backgroundJobDocId(input.workspaceId, EVIDENCE_INTAKE_JOB_KIND, idempotencyKey);
  const runId = agentRunIdForJob(input.workspaceId, jobId);
  const payload = {
    runId,
    documentIds,
    reservationId: reservation.id,
    requestHash: requestPayloadHash,
  };
  let enqueued: { job: BackgroundJobRecord; created: boolean };
  try {
    enqueued = await enqueueBackgroundJob(db, {
      workspaceId: input.workspaceId,
      kind: EVIDENCE_INTAKE_JOB_KIND,
      idempotencyKey,
      payload,
      actorUid: input.actorUser.uid,
      now,
    });
  } catch (err) {
    await recordAssistantTurn(db, input.workspaceId, input.actorUser.uid, settleMetric(false, 0), reservation.id);
    throw err;
  }
  if (!enqueued.created) {
    // A concurrent start won the queue key: release this duplicate reservation and return its run.
    await recordAssistantTurn(db, input.workspaceId, input.actorUser.uid, settleMetric(false, 0), reservation.id);
    const existingRun = await getAgentRunRecord(db, input.workspaceId, agentRunIdForJob(input.workspaceId, enqueued.job.id));
    if (existingRun) return { run: toPublicAgentRun(existingRun), created: false };
    throw new AgentRunRefused('That request is already queued.', 409, 'IDEMPOTENCY_CONFLICT');
  }

  const steps: AgentRunStep[] = docs.map(doc => ({
    documentId: doc.id,
    canonicalDocumentId: doc.id,
    sourceVersion: '',
    contentHash: '',
    name: String(doc.name || doc.id).slice(0, 200),
    status: 'pending',
  }));
  const run: AgentRunRecord = {
    id: runId,
    workspaceId: input.workspaceId,
    actorUid: input.actorUser.uid,
    jobId: enqueued.job.id,
    kind: EVIDENCE_INTAKE_JOB_KIND,
    status: 'queued',
    phase: 'queued',
    documentIds,
    progress: progressOf({ documentIds, steps }, 'queued'),
    steps,
    reservationId: reservation.id,
    usageSettled: false,
    lastError: null,
    lastErrorCode: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    startedAt: null,
    completedAt: null,
    retainUntil: null,
  };
  await saveAgentRun(db, run);
  try {
    await publishAgentRunNotice(db, run);
  } catch (err) {
    console.warn('[agentRuns] queued notice could not be staged:', scrub(err instanceof Error ? err.message : err));
  }
  scheduleBackgroundDrain(db);
  return { run: toPublicAgentRun(run), created: true };
}

export async function cancelAgentRun(
  db: Firestore,
  input: { workspaceId: string; runId: string; actorUid: string; now?: Date },
): Promise<PublicAgentRun | null> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const run = await getAgentRunRecord(db, input.workspaceId, input.runId);
  if (!run) return null;
  if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return toPublicAgentRun(run);
  await cancelBackgroundJob(db, { jobId: run.jobId, workspaceId: run.workspaceId, now: new Date(nowIso), reason: 'Cancelled by the person who started it.' });
  const cancelled: AgentRunRecord = {
    ...run,
    status: 'cancelled',
    phase: 'done',
    progress: progressOf(run, 'done'),
    lastError: 'Cancelled by the person who started it.',
    lastErrorCode: 'CANCELLED',
    updatedAt: nowIso,
    completedAt: nowIso,
    retainUntil: addDays(nowIso, 30),
  };
  const settled = await settleReservation(db, cancelled, false);
  await saveAgentRun(db, settled);
  await publishAgentRunNotice(db, settled).catch(() => undefined);
  return toPublicAgentRun(settled);
}

function stepProgress(run: AgentRunRecord, phase: AgentRunPhase): BackgroundJobProgress {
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

async function commandOrRefuse(
  db: Firestore,
  actorUid: string,
  workspaceId: string,
  commandName: 'bill.create' | 'document.save',
  opId: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const definition = commandRegistry.get(commandName);
  if (!definition) throw new CommandRefusal(`Unknown command ${commandName}`, 500, 'UNKNOWN_COMMAND');
  const outcome = await runRegisteredCommand(syntheticReq(actorUid, opId, input), { definition, workspaceId, input }, { getDb: () => db });
  if (!outcome.ok) throw new CommandRefusal(outcome.message, outcome.status, outcome.code ?? 'COMMAND_REFUSED');
  return outcome.data;
}

function billIdFromResult(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const row = data as Record<string, unknown>;
    for (const key of ['documentId', 'id', 'billId']) {
      if (typeof row[key] === 'string' && row[key]) return row[key] as string;
    }
  }
  return fallback;
}

function linkedIdFromResult(data: unknown, fallback: string): string {
  return billIdFromResult(data, fallback);
}

async function updateRunFenced(
  db: Firestore,
  job: BackgroundJobRecord,
  run: AgentRunRecord,
  phase: AgentRunPhase,
): Promise<boolean> {
  const progress = stepProgress(run, phase);
  const beat = await heartbeatBackgroundJob(db, { jobId: job.id, leaseToken: job.leaseToken!, progress });
  if (!beat.ok) return false;
  await saveAgentRun(db, run);
  return true;
}

/**
 * Worker handler for evidence.prepare_bills. Every durable step is checkpointed by document; a new
 * worker re-runs only steps not yet prepared, and command idempotency makes a committed-but-unrecorded
 * step safe to replay. Draft bills are never posted and no journal entry is created.
 */
async function processEvidenceIntakeJob(db: Firestore, job: BackgroundJobRecord, options: { maxDocuments?: number } = {}): Promise<void> {
  const runId = String(job.payload.runId || '');
  const run = await getAgentRunRecord(db, job.workspaceId, runId);
  if (!run) throw Object.assign(new Error('The run record for this job is missing.'), { status: 404, code: 'NOT_FOUND' });
  if (run.status === 'cancelled') return;
  if (run.status === 'succeeded') {
    await completeBackgroundJob(db, { jobId: job.id, leaseToken: job.leaseToken!, progress: stepProgress(run, 'done'), resultSummary: run.progress as unknown as Record<string, unknown> });
    return;
  }

  const nowIso = new Date().toISOString();
  let current: AgentRunRecord = {
    ...run,
    status: 'running',
    phase: 'collect',
    startedAt: run.startedAt || nowIso,
    updatedAt: nowIso,
    lastError: null,
    lastErrorCode: null,
  };
  current.progress = progressOf(current, 'collect');
  if (!await updateRunFenced(db, job, current, 'collect')) return;

  let handledThisPass = 0;
  for (const docId of current.documentIds) {
    if (options.maxDocuments !== undefined && handledThisPass >= options.maxDocuments) return;
    let step = current.steps.find(entry => entry.documentId === docId);
    if (!step) {
      step = {
        documentId: docId,
        canonicalDocumentId: docId,
        sourceVersion: '',
        contentHash: '',
        name: docId,
        status: 'pending',
      };
      current.steps.push(step);
    }
    if (step.status === 'prepared' || step.status === 'skipped_duplicate') continue;

    const snap = await db.collection('documents').doc(docId).get();
    const doc = snap.data() as EvidenceSourceDocument | undefined;
    if (!snap.exists || !doc || doc.workspaceId !== current.workspaceId) {
      throw Object.assign(new Error('The selected source document is missing.'), { status: 404, code: 'NOT_FOUND' });
    }
    const sourceDoc: EvidenceSourceDocument = { ...doc, id: snap.id };
    const normalized = await normalizeEvidenceSource(db, { workspaceId: current.workspaceId, doc: sourceDoc, link: null });
    await assertEvidenceConnectionUsable(db, { workspaceId: current.workspaceId, connectionId: normalized.connectionId });

    const changedAfterSnapshot = Boolean(step.sourceVersion && step.sourceVersion !== normalized.sourceVersion);
    const match = await matchEvidenceDocument(db, { workspaceId: current.workspaceId, normalized });
    if (changedAfterSnapshot) {
      step.note = 'The file changed after it was selected; the new source version was recorded without restarting completed steps.';
    }
    step = { ...step, sourceVersion: normalized.sourceVersion, contentHash: normalized.contentHash, name: normalized.name, canonicalDocumentId: match.canonicalDocumentId, matchedBy: match.matchedBy };
    current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), phase: 'analyze', updatedAt: new Date().toISOString() };
    current.progress = progressOf(current, 'analyze');
    if (!await updateRunFenced(db, job, current, 'analyze')) return;

    // Two proposed steps that resolve to the same canonical document store one bill link and copy nothing.
    const duplicate = current.steps.find(entry => entry.documentId !== docId
      && entry.canonicalDocumentId === match.canonicalDocumentId
      && (entry.status === 'analyzed' || entry.status === 'prepared' || entry.status === 'skipped_duplicate'));
    if (duplicate) {
      step = { ...step, status: 'skipped_duplicate', note: `Same document as ${duplicate.documentId}; one link is kept and the file is not copied.` };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'analyze');
      if (!await updateRunFenced(db, job, current, 'analyze')) return;
      handledThisPass++;
      continue;
    }

    // The canonical document is the existing Vault row matched by content or provider identity.
    const canonicalSnap = await db.collection('documents').doc(match.canonicalDocumentId).get();
    const canonicalDoc = canonicalSnap.data() as EvidenceSourceDocument | undefined;
    if (!canonicalSnap.exists || !canonicalDoc || canonicalDoc.workspaceId !== current.workspaceId) {
      throw Object.assign(new Error('The matched document is not in this workspace.'), { status: 404, code: 'NOT_FOUND' });
    }
    const proposal = proposeEvidenceBill(normalized, sourceDoc);
    step = { ...step, status: 'analyzed', proposal, canonicalDocumentId: match.canonicalDocumentId };
    current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), phase: 'prepare', updatedAt: new Date().toISOString() };
    current.progress = progressOf(current, 'prepare');

    if (!await updateRunFenced(db, job, current, 'prepare')) return;

    const billId = evidenceBillId(current.workspaceId, normalized.contentHash);
    const billOp = `evrun_${sha256(`${job.id}\u001fbill\u001f${normalized.contentHash}`).slice(0, 40)}`;
    const billData = await commandOrRefuse(db, current.actorUid, current.workspaceId, 'bill.create', billOp, {
      bill: {
        id: billId,
        vendorId: `unmatched:${normalized.contentHash.slice(0, 16)}`,
        vendorName: proposal.vendorName,
        number: proposal.number,
        amountCents: proposal.amountCents,
        currency: proposal.currency,
        date: proposal.date,
        dueDate: proposal.dueDate,
        status: 'draft',
        tags: ['Evidence Intake'],
        metadata: {
          evidenceRunId: current.id,
          evidenceDocumentId: match.canonicalDocumentId,
          evidenceContentHash: normalized.contentHash,
        },
      },
      postingDay: proposal.date,
    });
    const createdBillId = billIdFromResult(billData, billId);

    // Reuse attachments.ts' document.save command to link the existing Vault row; never copy bytes.
    const linkOp = `evrun_${sha256(`${job.id}\u001flink\u001f${normalized.contentHash}`).slice(0, 40)}`;
    const linkData = await commandOrRefuse(db, current.actorUid, current.workspaceId, 'document.save', linkOp, {
      id: match.canonicalDocumentId,
      linkedCollection: 'bills',
      linkedId: createdBillId,
      linkedLabel: `Bill ${proposal.number}`.slice(0, 120),
    });
    const linkedId = linkedIdFromResult(linkData, match.canonicalDocumentId);

    step = { ...step, status: 'prepared', billId: createdBillId, linked: linkedId === match.canonicalDocumentId, canonicalDocumentId: linkedId };
    current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
    current.progress = progressOf(current, 'prepare');
    if (!await updateRunFenced(db, job, current, 'prepare')) return;
    handledThisPass++;
  }

  current = {
    ...current,
    status: 'succeeded',
    phase: 'done',
    progress: progressOf(current, 'done'),
    updatedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    retainUntil: addDays(new Date().toISOString(), 30),
    lastError: null,
    lastErrorCode: null,
  };
  const settled = await settleReservation(db, current, true);
  await saveAgentRun(db, settled);
  await publishAgentRunNotice(db, settled).catch(() => undefined);
  await completeBackgroundJob(db, {
    jobId: job.id,
    leaseToken: job.leaseToken!,
    progress: stepProgress(settled, 'done'),
    resultSummary: { ...settled.progress },
  });
}

async function handleJobFailure(
  db: Firestore,
  job: BackgroundJobRecord,
  error: unknown,
  progress?: BackgroundJobProgress,
): Promise<void> {
  const failed = await failBackgroundJob(db, { jobId: job.id, leaseToken: job.leaseToken!, error, progress });
  const runId = String(job.payload.runId || '');
  const run = await getAgentRunRecord(db, job.workspaceId, runId);
  if (!run || ['succeeded', 'cancelled', 'failed'].includes(run.status)) return;
  const redacted = redactJobError(error);
  const nowIso = new Date().toISOString();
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
    await saveAgentRun(db, next);
    await publishAgentRunNotice(db, next).catch(() => undefined);
  } else {
    const next: AgentRunRecord = {
      ...run,
      status: 'waiting_retry',
      lastError: redacted.message,
      lastErrorCode: redacted.code,
      updatedAt: nowIso,
    };
    await saveAgentRun(db, next);
    await publishAgentRunNotice(db, next).catch(() => undefined);
  }
}

export interface DrainResult {
  claimed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  stopped: number;
}

/**
 * Drain runnable work (including expired leases) with fencing. Each call handles at most `maxJobs`
 * so the standalone timer, the daily recovery pass and an enqueue kick stay bounded.
 */
export async function drainBackgroundJobs(
  db: Firestore,
  options: { workerId?: string; limit?: number; maxJobs?: number; now?: () => Date; leaseSeconds?: number; kind?: string; workspaceId?: string; maxDocumentsPerJob?: number } = {},
): Promise<DrainResult> {
  const workerId = options.workerId || `worker_${process.pid}_${crypto.randomUUID().slice(0, 8)}`;
  const maxJobs = Math.max(1, Math.min(100, options.maxJobs ?? 20));
  const limit = Math.max(1, Math.min(25, options.limit ?? 1));
  const nowFn = options.now ?? (() => new Date());
  const result: DrainResult = { claimed: 0, completed: 0, retried: 0, deadLettered: 0, stopped: 0 };
  await recoverExpiredBackgroundJobs(db, nowFn());

  while (result.claimed < maxJobs) {
    const jobs = await claimBackgroundJobs(db, {
      workerId,
      limit: Math.min(limit, maxJobs - result.claimed),
      now: nowFn(),
      leaseSeconds: options.leaseSeconds,
      kind: options.kind ?? EVIDENCE_INTAKE_JOB_KIND,
      workspaceId: options.workspaceId,
    });
    if (jobs.length === 0) break;
    for (const job of jobs) {
      result.claimed++;
      try {
        if (job.kind !== EVIDENCE_INTAKE_JOB_KIND) throw Object.assign(new Error(`Unsupported job kind ${job.kind}`), { status: 400, code: 'INVALID_INPUT' });
        await processEvidenceIntakeJob(db, job, { maxDocuments: options.maxDocumentsPerJob });
        const latest = await getBackgroundJob(db, job.id);
        if (latest?.status === 'succeeded') result.completed++;
        else result.stopped++;
      } catch (err) {
        await handleJobFailure(db, job, err);
        const latest = await getBackgroundJob(db, job.id);
        if (latest?.status === 'dead_letter') result.deadLettered++;
        else if (latest?.status === 'failed_retryable') result.retried++;
        else result.stopped++;
      }
    }
    if (jobs.length < limit) break;
  }
  return result;
}

let kickScheduled = false;

/** Non-blocking kick after enqueue; the durable row remains the source of truth if the process exits. */
export function scheduleBackgroundDrain(db: Firestore): void {
  if (process.env.NODE_ENV === 'test' || process.env.LF_DISABLE_BACKGROUND_KICK === '1') return;
  if (kickScheduled) return;
  kickScheduled = true;
  setImmediate(() => {
    kickScheduled = false;
    void drainBackgroundJobs(db, { workerId: `enqueue_${process.pid}` }).catch(err => {
      console.error('[agentRuns] background drain failed:', scrub(err instanceof Error ? err.message : err));
    });
  });
}

async function pruneAgentRuns(db: Firestore, now = new Date(), limit = 100): Promise<number> {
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

/**
 * Daily recovery pass registered in jobRegistry.ts: clear expired records past retention, recover
 * expired leases and finish any queued/retryable evidence work left from the day.
 */
export async function runDailyAgentRuns(db?: Firestore): Promise<{ prunedJobs: number; prunedRuns: number; drain: DrainResult }> {
  const live = db ?? (await import('../db/firestore')).getDb();
  const now = new Date();
  const prunedJobs = await pruneBackgroundJobs(live, now);
  const prunedRuns = await pruneAgentRuns(live, now);
  const drain = await drainBackgroundJobs(live, { workerId: 'daily_recovery', maxJobs: 50, limit: 5 });
  return { prunedJobs, prunedRuns, drain };
}
