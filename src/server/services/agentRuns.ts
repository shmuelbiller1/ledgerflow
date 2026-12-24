import crypto from 'node:crypto';
import { AgentRunRefused, agentRunIdForJob, hasControlChars, normalizeDocumentIds, sha256 } from './agentRunInput';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { attachServerlessWaitUntil } from '../events/outboxDispatcher';
import {
  backgroundJobDocId,
  backgroundJobPayloadHash,
  claimBackgroundJobs,
  completeBackgroundJob,
  enqueueBackgroundJob,
  findBackgroundJobByKey,
  getBackgroundJob,
  isPermanentFailure,
  pruneBackgroundJobs,
  recoverExpiredBackgroundJobs,
  redactJobError,
  type BackgroundJobRecord,
} from '../jobs/backgroundJobs';
import { progressOf, publicAgentRunView, scrub, toPublicAgentRun } from './agentRunView';
import { openSandboxStepKeys } from '../db/pg/sandboxReviewStore';
import { materializeStagedRun } from './agentRunStaging';
import { ASSISTANT_HOLD_MS, assistantLimitRefusal, assistantUsage } from '../middleware/planCapacity';
import { buildRunStepStages, buildRunStepStagesForRuns, type AgentRunStepStages } from './agentRunStages';
import {
  addDays,
  RUN_KEPT_DAYS,
  billIdFromResult,
  cleanupCancelledDraft,
  commandOrRefuse,
  handleJobFailure,
  EVIDENCE_ALREADY_LINKED,
  linkEvidenceDocument,
  liveFileLink,
  pruneAgentRuns,
  publishAgentRunNotice,
  saveRunFenced,
  saveRunGuarded,
  settleReservation,
  preparedBillNote,
  stepOperationId,
  stepProgress,
  updateRunFenced,
} from './agentRunWorkerSupport';
import {
  assertEvidenceConnectionUsable,
  evidenceBillId,
  hasEvidenceOcrText,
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
export type AgentRunStepStatus = 'pending' | 'analyzed' | 'needs_reading' | 'prepared' | 'staged' | 'skipped_duplicate' | 'failed';

export type StagedBillInput = { bill: Record<string, unknown> & { id: string }; postingDay?: string };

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
  /** #1470 D05: prepared bill input held outside the live books until accepted. */
  staged?: boolean;
  stagedBill?: StagedBillInput;
  /** #1470 D12: human-owned review sandbox step that holds this staged bill. */
  sandboxId?: string;
  sandboxStepId?: string;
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
  /** #1470 D05: worker holds prepared bills staged instead of creating live draft bill rows. */
  staging?: boolean;
  lastError?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  retainUntil?: string | null;
  /** Set while a person has paused the run (agentRunControl.ts). */
  pausedAt?: string | null;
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
    staged?: boolean;
    sandboxId?: string;
    sandboxStepId?: string;
    sandboxUrl?: string;
    note?: string;
    error?: string;
    stages?: AgentRunStepStages;
  }>;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
}

export { AgentRunRefused, agentRunIdForJob };

export { toPublicAgentRun } from './agentRunView';

async function getAgentRunRecord(db: Firestore, workspaceId: string, runId: string): Promise<AgentRunRecord | null> {
  const snap = await db.collection('agentRuns').doc(runId).get();
  const run = snap.data() as AgentRunRecord | undefined;
  if (!run || run.workspaceId !== workspaceId) return null;
  return run;
}

export async function getAgentRun(db: Firestore, workspaceId: string, runId: string, personId?: string): Promise<PublicAgentRun | null> {
  const run = await getAgentRunRecord(db, workspaceId, runId);
  if (!run) return null;
  const stages = await buildRunStepStages(db, run);
  return publicAgentRunView(db, run, personId, stages);
}

export async function listAgentRuns(db: Firestore, workspaceId: string, limit = 20, personId?: string): Promise<PublicAgentRun[]> {
  const capped = Math.max(1, Math.min(limit, 50));
  const snap = await db.collection('agentRuns')
    .where('workspaceId', '==', workspaceId)
    .orderBy('createdAt', 'desc')
    .limit(capped)
    .get();
  const runs = snap.docs
    .map(doc => doc.data() as AgentRunRecord)
    .filter(run => run.workspaceId === workspaceId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [stagesByRun, linkableStepKeys] = await Promise.all([
    buildRunStepStagesForRuns(db, workspaceId, runs),
    personId ? openSandboxStepKeys(db.pool, workspaceId, personId) : Promise.resolve(new Set<string>()),
  ]);
  return runs.map((run, index) => toPublicAgentRun(run, linkableStepKeys, stagesByRun[index]));
}

/**
 * The one person-triggered action: enqueue the durable job and create its run. The worker calls no
 * model, so it reserves no model turn and does not count against the monthly AI allowance.
 * Repeating the same idempotency key with the same files returns the existing run.
 */
export async function startEvidenceIntakeRun(
  db: Firestore,
  input: {
    workspaceId: string;
    actorUser: RequestUser;
    documentIds: unknown;
    idempotencyKey?: string;
    staging?: unknown;
    now?: Date;
  },
): Promise<{ run: PublicAgentRun; created: boolean }> {
  if (db.sandboxId) throw new AgentRunRefused('Evidence intake requires the live database.', 400, 'LIVE_DATABASE_REQUIRED');
  const documentIds = normalizeDocumentIds(input.documentIds);
  const staging = input.staging === undefined ? false : input.staging;
  if (typeof staging !== 'boolean') throw new AgentRunRefused('The staging choice is not valid.', 400, 'INVALID_INPUT');
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const idempotencyKey = String(input.idempotencyKey || '').trim() || `evidence:${crypto.randomUUID()}`;
  if (idempotencyKey.length > 200 || hasControlChars(idempotencyKey)) {
    throw new AgentRunRefused('The request key is not valid.', 400, 'INVALID_INPUT');
  }
  const sortedIds = [...documentIds].sort((a, b) => a.localeCompare(b));
  const requestPayloadHash = sha256(JSON.stringify(staging ? { sortedIds, staging: true } : { sortedIds }));

  const existingJob = await findBackgroundJobByKey(db, { workspaceId: input.workspaceId, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey });
  if (existingJob) {
    const priorRequestHash = typeof existingJob.payload?.requestHash === 'string'
      ? existingJob.payload.requestHash
      : backgroundJobPayloadHash({ documentIds: existingJob.payload?.documentIds });
    if (priorRequestHash !== requestPayloadHash) {
      throw new AgentRunRefused('That request key was already used with different files.', 409, 'IDEMPOTENCY_CONFLICT');
    }
    const existingRun = await getAgentRunRecord(db, input.workspaceId, agentRunIdForJob(input.workspaceId, existingJob.id));
    if (existingRun) return { run: await publicAgentRunView(db, existingRun, input.actorUser.uid), created: false };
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
      throw new AgentRunRefused(raw.message || 'One of the selected files cannot be used.', raw.status || 400, raw.code || 'INVALID_INPUT');
    }
  }

  const jobId = backgroundJobDocId(input.workspaceId, EVIDENCE_INTAKE_JOB_KIND, idempotencyKey);
  const runId = agentRunIdForJob(input.workspaceId, jobId);
  const payload = {
    runId,
    documentIds,
    requestHash: requestPayloadHash,
    ...(staging ? { staging: true } : {}),
  };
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
    jobId,
    kind: EVIDENCE_INTAKE_JOB_KIND,
    status: 'queued',
    phase: 'queued',
    documentIds,
    progress: progressOf({ documentIds, steps }, 'queued'),
    steps,
    reservationId: null,
    usageSettled: true,
    ...(staging ? { staging: true } : {}),
    lastError: null,
    lastErrorCode: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    startedAt: null,
    completedAt: null,
    retainUntil: null,
  };
  const enqueued: { job: BackgroundJobRecord; created: boolean } = await enqueueBackgroundJob(db, {
    workspaceId: input.workspaceId,
    kind: EVIDENCE_INTAKE_JOB_KIND,
    idempotencyKey,
    payload,
    actorUid: input.actorUser.uid,
    now,
    // The queue row and its run row commit or roll back together.
    onCreate: async (tx, job) => {
      const runRef = db.collection('agentRuns').doc(runId);
      const existingRun = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
      if (existingRun && existingRun.workspaceId !== input.workspaceId) {
        throw new Error('Agent run belongs to another workspace');
      }
      if (existingRun) throw new Error('An agent run already exists for this request.');
      tx.set(runRef, { ...run, jobId: job.id });
    },
  });
  if (!enqueued.created) {
    // A concurrent start won the queue key: return the run it created.
    const existingRun = await getAgentRunRecord(db, input.workspaceId, agentRunIdForJob(input.workspaceId, enqueued.job.id));
    if (existingRun) return { run: await publicAgentRunView(db, existingRun, input.actorUser.uid), created: false };
    throw new AgentRunRefused('That request is already queued.', 409, 'IDEMPOTENCY_CONFLICT');
  }

  try {
    await publishAgentRunNotice(db, run);
  } catch (err) {
    console.warn('[agentRuns] queued notice could not be staged:', scrub(err instanceof Error ? err.message : err));
  }
  scheduleBackgroundDrain(db);
  return { run: await publicAgentRunView(db, run, input.actorUser.uid), created: true };
}

/** #1470 D11: a run that needs a model stops with this code when the AI allowance is used up. */
export const AI_BUDGET_EXPIRED = 'AI_BUDGET_EXPIRED' as const;

/**
 * Expire a run whose allowance was already used up before it could call the model. A background run
 * that makes no model call has no reservation, so it never checks or consumes the allowance and never
 * expires here. The run's own in-flight reservation is left out of the check, then released by the
 * standard failure handler. Returns the refusal message, or null when the run may continue.
 */
async function expireAgentRunBudget(db: Firestore, run: AgentRunRecord, now: Date): Promise<string | null> {
  if (!run.reservationId || run.usageSettled) return null;
  const ws = (await db.collection('workspaces').doc(run.workspaceId).get()).data();
  if (!ws) return null;
  const usage = await assistantUsage(db, run.workspaceId, ws, now);
  if (!usage) return null;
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
    credits: usage.credits ? { ...usage.credits, used: Math.max(0, usage.credits.used - hold) } : undefined,
  };
  return assistantLimitRefusal(base)?.message ?? null;
}

/**
 * Worker handler for evidence.prepare_bills. Every durable step is checkpointed by document; a new
 * worker re-runs only steps not yet prepared, and command idempotency makes a committed-but-unrecorded
 * step safe to replay. Draft bills are never posted and no journal entry is created.
 *
 * Before any live change the worker checks the lease and cancellation, preserves an existing bill or
 * Vault link, and refuses a file with no OCR text or trusted digest. One bad file marks its own step
 * failed and the run continues with the rest.
 */
async function processEvidenceIntakeJob(db: Firestore, job: BackgroundJobRecord, options: { maxDocuments?: number; now?: () => Date } = {}): Promise<void> {
  const nowFn = options.now ?? (() => new Date());
  const runId = String(job.payload.runId || '');
  const run = await getAgentRunRecord(db, job.workspaceId, runId);
  if (!run) throw Object.assign(new Error('The run record for this job is missing.'), { status: 404, code: 'NOT_FOUND' });
  if (run.status === 'cancelled') {
    const settled = await settleReservation(db, run, false);
    if (settled.usageSettled !== run.usageSettled) await saveRunGuarded(db, settled);
    return;
  }
  if (run.status === 'succeeded') {
    const settled = await settleReservation(db, run, true);
    if (settled.usageSettled !== run.usageSettled) await saveRunGuarded(db, settled);
    await completeBackgroundJob(db, { jobId: job.id, leaseToken: job.leaseToken!, progress: stepProgress(settled, 'done'), resultSummary: settled.progress as unknown as Record<string, unknown> });
    return;
  }
  const expired = await expireAgentRunBudget(db, run, nowFn());
  if (expired) throw Object.assign(new Error(expired), { status: 402, code: AI_BUDGET_EXPIRED });

  const nowIso = nowFn().toISOString();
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
  if (!await updateRunFenced(db, job, current, 'collect', nowFn())) return;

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
    if (['prepared', 'staged', 'skipped_duplicate', 'needs_reading'].includes(step.status)) continue;

    try {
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
      if (!await updateRunFenced(db, job, current, 'analyze', nowFn())) return;

      // Two proposed steps that resolve to the same canonical document store one bill link and copy nothing.
      const duplicate = current.steps.find(entry => entry.documentId !== docId
        && entry.canonicalDocumentId === match.canonicalDocumentId
        && (entry.status === 'analyzed' || entry.status === 'prepared' || entry.status === 'staged' || entry.status === 'skipped_duplicate'));
      if (duplicate) {
        step = { ...step, status: 'skipped_duplicate', note: `Same document as ${duplicate.documentId}; one link is kept and the file is not copied.` };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'analyze');
        if (!await updateRunFenced(db, job, current, 'analyze', nowFn())) return;
        handledThisPass++;
        continue;
      }

      // The canonical document is the existing Vault row matched by content or provider identity.
      const canonicalSnap = await db.collection('documents').doc(match.canonicalDocumentId).get();
      const canonicalDoc = canonicalSnap.data() as EvidenceSourceDocument | undefined;
      if (!canonicalSnap.exists || !canonicalDoc || canonicalDoc.workspaceId !== current.workspaceId) {
        throw Object.assign(new Error('The matched document is not in this workspace.'), { status: 404, code: 'NOT_FOUND' });
      }

      // Never replace a link a person already made. Keep it and report the existing bill as a duplicate.
      const readRow = async (collection: string, id: string) => (await db.collection(collection).doc(id).get()).data();
      // the same file uploaded twice: either one may be the one someone already used
      const taken = await liveFileLink(readRow, current.workspaceId, canonicalDoc) ?? await liveFileLink(readRow, current.workspaceId, sourceDoc);
      if (taken) {
        step = {
          ...step,
          status: 'skipped_duplicate',
          canonicalDocumentId: match.canonicalDocumentId,
          ...(taken.collection === 'bills' ? { billId: taken.id, linked: true } : {}),
          note: taken.collection === 'bills'
            ? `This file is already linked to bill ${taken.id}; the existing bill and link were kept.`
            : taken.collection === 'transactions'
              ? 'This file is already recorded as a journal entry, so no bill was made from it.'
              : `This file is already linked to another record (${taken.collection}); the existing link was kept for review.`,
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'analyze');
        if (!await updateRunFenced(db, job, current, 'analyze', nowFn())) return;
        handledThisPass++;
        continue;
      }

      // No text means no reliable proposal: keep the file out of the prepared list for a person to read.
      if (!hasEvidenceOcrText(sourceDoc)) {
        step = {
          ...step,
          status: 'needs_reading',
          canonicalDocumentId: match.canonicalDocumentId,
          proposal: undefined,
          note: 'No text could be read from this file. Read it and add the bill details.',
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'analyze');
        if (!await updateRunFenced(db, job, current, 'analyze', nowFn())) return;
        handledThisPass++;
        continue;
      }

      const proposal = proposeEvidenceBill(normalized, sourceDoc);
      step = { ...step, status: 'analyzed', proposal, canonicalDocumentId: match.canonicalDocumentId };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), phase: 'prepare', updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'prepare');

      // Fence before every live command: a cancelled run or lost lease stops here.
      if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) return;

      const billId = evidenceBillId(current.workspaceId, normalized.contentHash);
      const existingBillSnap = await db.collection('bills').doc(billId).get();
      if (existingBillSnap.exists) {
        const existingBill = existingBillSnap.data() as Record<string, unknown> | undefined;
        if (!existingBill || existingBill.workspaceId !== current.workspaceId) {
          throw Object.assign(new Error('The existing bill is not in this workspace.'), { status: 404, code: 'NOT_FOUND' });
        }
        // Leave an existing draft, issued or paid bill exactly as it is, and attach this file to it.
        await linkEvidenceDocument(db, {
          actorUid: current.actorUid,
          workspaceId: current.workspaceId,
          job,
          contentHash: normalized.contentHash,
          documentId: match.canonicalDocumentId,
          billId,
          label: `Bill ${String(existingBill.number || proposal.number)}`,
        });
        const sameRun = existingBill.metadata && typeof existingBill.metadata === 'object'
          && (existingBill.metadata as Record<string, unknown>).evidenceRunId === current.id;
        step = {
          ...step,
          status: sameRun ? 'prepared' : 'skipped_duplicate',
          billId,
          linked: true,
          canonicalDocumentId: match.canonicalDocumentId,
          note: sameRun
            ? 'The bill from this run was already there; it was not written again.'
            : `A bill for this file already exists (${String(existingBill.number || billId)}); the existing bill was kept.`,
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'prepare');
        if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) return;
        handledThisPass++;
        continue;
      }

      // Unclear amount, currency or date: keep the file out of the prepared list for a person to read.
      if (proposal.needsReview.length > 0) {
        step = {
          ...step,
          status: 'needs_reading',
          canonicalDocumentId: match.canonicalDocumentId,
          proposal: undefined,
          note: `Some bill details could not be read clearly (${proposal.needsReview.join(', ')}). Read the file and add the bill details.`,
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'prepare');
        if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) return;
        handledThisPass++;
        continue;
      }

      const note = await preparedBillNote(db, current.workspaceId, proposal, String(sourceDoc.metadata?.ocrText ?? ''));
      const billInput: StagedBillInput = {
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
      };
      if (current.staging) {
        // #1470 D05: no live bill row exists while staged; materialize it into the person's sandbox when allowed.
        let stagedStep: AgentRunStep = {
          ...step, status: 'staged', staged: true, stagedBill: billInput,
          note: `${note ? `${note} ` : ''}Held for review; no bill is recorded yet.`,
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? stagedStep : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'prepare');
        if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) return;
        try {
          await materializeStagedRun(db, { workspaceId: current.workspaceId, runId, actorUser: { uid: current.actorUid }, documentIds: [docId] });
          current = await getAgentRunRecord(db, current.workspaceId, runId) ?? current;
          current.progress = progressOf(current, 'prepare');
        } catch (err) {
          const message = scrub(err instanceof Error ? err.message : err, 180);
          stagedStep = { ...stagedStep, note: `${stagedStep.note ?? ''} ${message}`.trim() };
          current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? stagedStep : entry), updatedAt: new Date().toISOString() };
          current.progress = progressOf(current, 'prepare');
          if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) return;
        }
        handledThisPass++;
        continue;
      }
      const billData = await commandOrRefuse(db, current.actorUid, current.workspaceId, 'bill.create', stepOperationId(job, 'bill', normalized.contentHash), billInput as unknown as Record<string, unknown>);
      const createdBillId = billIdFromResult(billData, billId);

      // Checkpoint the created bill before linking; a lost lease or cancel cannot lose its identity.
      step = { ...step, billId: createdBillId };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'prepare');
      if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) {
        await cleanupCancelledDraft(db, job, runId, current.actorUid, createdBillId);
        return;
      }

      // Reuse attachments.ts' document.save command to link the existing Vault row; never copy bytes.
      try {
        await linkEvidenceDocument(db, {
          actorUid: current.actorUid,
          workspaceId: current.workspaceId,
          job,
          contentHash: normalized.contentHash,
          documentId: match.canonicalDocumentId,
          billId: createdBillId,
          label: `Bill ${proposal.number}`,
        });
      } catch (err) {
        // A failed link must not leave an unlinked draft that can block a period close.
        await commandOrRefuse(db, current.actorUid, current.workspaceId, 'bill.delete', stepOperationId(job, 'cleanup', createdBillId), { id: createdBillId }).catch(() => undefined);
        throw err;
      }

      step = { ...step, status: 'prepared', billId: createdBillId, linked: true, canonicalDocumentId: match.canonicalDocumentId, ...(note ? { note } : {}) };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'prepare');
      if (!await updateRunFenced(db, job, current, 'prepare', nowFn())) {
        await cleanupCancelledDraft(db, job, runId, current.actorUid, createdBillId);
        return;
      }
      handledThisPass++;
    } catch (err) {
      // A temporary database error must stay retryable instead of failing the file for good.
      if (!isPermanentFailure(err)) throw err;
      const redacted = redactJobError(err);
      // a person linked the file first: their link stays, and the draft made for it is already removed
      const taken = (err as { code?: string }).code === EVIDENCE_ALREADY_LINKED;
      step = { ...step!, ...(taken ? { status: 'skipped_duplicate', billId: undefined, note: redacted.message } : { status: 'failed', error: redacted.message }) };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, current.phase);
      if (!await updateRunFenced(db, job, current, current.phase, nowFn())) return;
      handledThisPass++;
    }
  }

  const doneAt = new Date().toISOString();
  const allFailed = current.steps.length > 0 && current.steps.every(step => step.status === 'failed');
  const finalRun: AgentRunRecord = {
    ...current,
    status: allFailed ? 'failed' : 'succeeded',
    phase: 'done',
    progress: progressOf(current, 'done'),
    updatedAt: doneAt,
    completedAt: doneAt,
    retainUntil: addDays(doneAt, RUN_KEPT_DAYS),
    lastError: allFailed ? 'No files could be prepared.' : null,
    lastErrorCode: allFailed ? 'EVIDENCE_ALL_FAILED' : null,
  };
  // A stale or cancelled worker must not publish success.
  if (!await saveRunFenced(db, job, finalRun)) return;
  const settled = await settleReservation(db, finalRun, !allFailed);
  if (settled.usageSettled !== finalRun.usageSettled) {
    await saveRunFenced(db, job, { ...settled, updatedAt: new Date().toISOString() }).catch(() => false);
  }
  await publishAgentRunNotice(db, settled).catch(() => undefined);
  await completeBackgroundJob(db, {
    jobId: job.id,
    leaseToken: job.leaseToken!,
    progress: stepProgress(settled, 'done'),
    resultSummary: { ...settled.progress },
  });
}

export interface DrainResult {
  claimed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  stopped: number;
  /** Earliest nextRunAt of a retryable job from this drain, or null when none is waiting. */
  nextRetryAt: string | null;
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
  const result: DrainResult = { claimed: 0, completed: 0, retried: 0, deadLettered: 0, stopped: 0, nextRetryAt: null };
  await recoverExpiredBackgroundJobs(db, nowFn(), options.workspaceId);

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
        await processEvidenceIntakeJob(db, job, { maxDocuments: options.maxDocumentsPerJob, now: nowFn });
        const latest = await getBackgroundJob(db, job.id);
        if (latest?.status === 'succeeded') result.completed++;
        else result.stopped++;
      } catch (err) {
        await handleJobFailure(db, job, err, undefined, nowFn());
        const latest = await getBackgroundJob(db, job.id);
        if (latest?.status === 'dead_letter') result.deadLettered++;
        else if (latest?.status === 'failed_retryable') {
          result.retried++;
          if (latest.nextRunAt && (!result.nextRetryAt || latest.nextRunAt < result.nextRetryAt)) {
            result.nextRetryAt = latest.nextRunAt;
          }
        } else result.stopped++;
      }
    }
    if (jobs.length < limit) break;
  }
  return result;
}

/** The drain running in this process. `wake` ends its wait for a retry early. */
let activeDrain: { task: Promise<void>; again: boolean; wake: () => void } | undefined;

export interface BackgroundDrainOptions {
  /** Test seams: a virtual clock and sleep keep the retry loop deterministic. */
  sleep?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  maxWaits?: number;
  budgetMs?: number;
  /** Limit the drain to one workspace, as a test needs to leave other workers' jobs alone. */
  workspaceId?: string;
}

/** Non-blocking kick after enqueue; the durable row remains the source of truth if the process exits. */
export function scheduleBackgroundDrain(db: Firestore, options: BackgroundDrainOptions = {}): void {
  if (process.env.NODE_ENV === 'test' || process.env.LF_DISABLE_BACKGROUND_KICK === '1') return;
  if (activeDrain) {
    // A drain that waits for one run's retry must not hold up work that is ready now.
    activeDrain.again = true;
    activeDrain.wake();
    attachServerlessWaitUntil(activeDrain.task);
    return;
  }
  const nowMs = options.nowMs ?? (() => Date.now());
  const budgetMs = options.budgetMs ?? 50_000;
  const maxWaits = options.maxWaits ?? 8;
  const drain = { task: Promise.resolve(), again: false, wake: () => {} };
  activeDrain = drain;
  drain.task = Promise.resolve().then(async () => {
    let startedAt = nowMs();
    let retries = 0;
    let retryAt = Number.NaN;
    try {
      while (true) {
        drain.again = false;
        const drainedAt = nowMs();
        const result = await drainBackgroundJobs(db, { workerId: `enqueue_${process.pid}`, now: () => new Date(nowMs()), workspaceId: options.workspaceId });
        // A retry that was not due yet stays planned when newer work ended the wait for it.
        const planned = [retryAt, result.nextRetryAt ? Date.parse(result.nextRetryAt) : Number.NaN].filter(at => at > drainedAt);
        retryAt = planned.length ? Math.min(...planned) : Number.NaN;
        if (!drain.again) {
          if (!planned.length) break;
          const waitMs = Math.max(0, retryAt - nowMs());
          // Stay inside the serverless function limit. The retry delay cap lets all default attempts finish here (#1470 D09).
          if (retries >= maxWaits || nowMs() + waitMs - startedAt > budgetMs) break;
          if (options.sleep) {
            await options.sleep(waitMs);
          } else {
            await new Promise<void>(resolve => {
              const timer = setTimeout(resolve, waitMs);
              drain.wake = () => { clearTimeout(timer); resolve(); };
            });
          }
        }
        // Another request asked: it brings its own time.
        if (drain.again) { startedAt = nowMs(); retries = 0; } else retries++;
      }
    } catch (err) {
      console.error('[agentRuns] background drain failed:', scrub(err instanceof Error ? err.message : err));
    } finally {
      activeDrain = undefined;
      if (drain.again) scheduleBackgroundDrain(db, options);
    }
  });
  // On Vercel the function may freeze after the response; waitUntil keeps the drain and early retries alive.
  attachServerlessWaitUntil(drain.task);
}

/**
 * Daily recovery pass registered in jobRegistry.ts: clear expired records past retention, recover
 * expired leases and finish any queued/retryable evidence work left from the day.
 */
export async function runDailyAgentRuns(db?: Firestore): Promise<{ prunedJobs: number; prunedRuns: number; scheduled: { started: number; files: number }; drain: DrainResult }> {
  const live = db ?? (await import('../db/firestore')).getDb();
  const now = new Date();
  const prunedJobs = await pruneBackgroundJobs(live, now);
  const prunedRuns = await pruneAgentRuns(live, now);
  // loaded here because it starts its runs through this file
  const scheduled = await (await import('./scheduledBillPreparation')).startScheduledBillPreparation(live, now);
  const drain = await drainBackgroundJobs(live, { workerId: 'daily_recovery', maxJobs: 50, limit: 5 });
  return { prunedJobs, prunedRuns, scheduled, drain };
}
