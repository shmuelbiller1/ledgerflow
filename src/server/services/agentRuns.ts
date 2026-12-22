import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { attachServerlessWaitUntil } from '../events/outboxDispatcher';
import {
  backgroundJobDocId,
  backgroundJobPayloadHash,
  cancelledBackgroundJobRecord,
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
import { progressOf, scrub, toPublicAgentRun } from './agentRunView';
import {
  addDays,
  billIdFromResult,
  cleanupCancelledDraft,
  commandOrRefuse,
  handleJobFailure,
  EVIDENCE_ALREADY_LINKED,
  linkEvidenceDocument,
  pruneAgentRuns,
  publishAgentRunNotice,
  saveRunFenced,
  saveRunGuarded,
  settleReservation,
  similarBillsNote,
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
export type AgentRunStepStatus = 'pending' | 'analyzed' | 'needs_reading' | 'prepared' | 'skipped_duplicate' | 'failed';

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

export function agentRunIdForJob(workspaceId: string, jobId: string): string {
  return `run_${sha256(`${workspaceId}\u001f${jobId}`).slice(0, 40)}`;
}

export { toPublicAgentRun } from './agentRunView';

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
  const sortedIds = [...documentIds].sort((a, b) => a.localeCompare(b));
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

  const jobId = backgroundJobDocId(input.workspaceId, EVIDENCE_INTAKE_JOB_KIND, idempotencyKey);
  const runId = agentRunIdForJob(input.workspaceId, jobId);
  const payload = {
    runId,
    documentIds,
    requestHash: requestPayloadHash,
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
    if (existingRun) return { run: toPublicAgentRun(existingRun), created: false };
    throw new AgentRunRefused('That request is already queued.', 409, 'IDEMPOTENCY_CONFLICT');
  }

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
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const runRef = db.collection('agentRuns').doc(input.runId);
  const outcome = await db.runTransaction(async tx => {
    const run = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
    if (!run || run.workspaceId !== input.workspaceId) return { run: null, changed: false };
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return { run, changed: false };
    const jobRef = db.collection('backgroundJobs').doc(run.jobId);
    const job = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (!job || job.workspaceId !== run.workspaceId) return { run, changed: false };
    if (job.status === 'succeeded') return { run, changed: false };
    if (!['dead_letter', 'cancelled'].includes(job.status)) {
      tx.set(jobRef, cancelledBackgroundJobRecord(job, { now, reason: 'Cancelled by the person who started it.' }));
    }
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
    tx.set(runRef, cancelled);
    return { run: cancelled, changed: true };
  });
  if (!outcome.run) return null;
  let result = outcome.run;
  if (outcome.changed || (result.status === 'cancelled' && !result.usageSettled && result.reservationId)) {
    const settled = await settleReservation(db, result, false);
    if (settled.usageSettled !== result.usageSettled) {
      result = await saveRunGuarded(db, settled);
    }
  }
  if (outcome.changed) await publishAgentRunNotice(db, result).catch(() => undefined);
  return toPublicAgentRun(result);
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
async function processEvidenceIntakeJob(db: Firestore, job: BackgroundJobRecord, options: { maxDocuments?: number } = {}): Promise<void> {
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
    if (['prepared', 'skipped_duplicate', 'needs_reading'].includes(step.status)) continue;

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

      // Never replace a link a person already made. Keep it and report the existing bill as a duplicate.
      const existingLinkCollection = typeof canonicalDoc.linkedCollection === 'string' ? canonicalDoc.linkedCollection.trim() : '';
      const existingLinkId = typeof canonicalDoc.linkedId === 'string' ? canonicalDoc.linkedId.trim() : '';
      let linkedBillId: string | undefined;
      if (existingLinkCollection === 'bills' && existingLinkId) {
        const linkedBillSnap = await db.collection('bills').doc(existingLinkId).get();
        const linkedBill = linkedBillSnap.data() as Record<string, unknown> | undefined;
        if (linkedBillSnap.exists && linkedBill?.workspaceId === current.workspaceId) linkedBillId = existingLinkId;
      }
      // A link to a deleted bill is not a live link; the file can be prepared again.
      const hasLiveLink = Boolean(existingLinkCollection && existingLinkId
        && (existingLinkCollection !== 'bills' || linkedBillId));
      if (hasLiveLink) {
        step = {
          ...step,
          status: 'skipped_duplicate',
          canonicalDocumentId: match.canonicalDocumentId,
          ...(linkedBillId ? { billId: linkedBillId, linked: true } : {}),
          note: linkedBillId
            ? `This file is already linked to bill ${existingLinkId}; the existing bill and link were kept.`
            : `This file is already linked to another record (${existingLinkCollection}); the existing link was kept for review.`,
        };
        current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
        current.progress = progressOf(current, 'analyze');
        if (!await updateRunFenced(db, job, current, 'analyze')) return;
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
        if (!await updateRunFenced(db, job, current, 'analyze')) return;
        handledThisPass++;
        continue;
      }

      const proposal = proposeEvidenceBill(normalized, sourceDoc);
      step = { ...step, status: 'analyzed', proposal, canonicalDocumentId: match.canonicalDocumentId };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), phase: 'prepare', updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'prepare');

      // Fence before every live command: a cancelled run or lost lease stops here.
      if (!await updateRunFenced(db, job, current, 'prepare')) return;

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
        if (!await updateRunFenced(db, job, current, 'prepare')) return;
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
        if (!await updateRunFenced(db, job, current, 'prepare')) return;
        handledThisPass++;
        continue;
      }

      const note = await similarBillsNote(db, current.workspaceId, proposal);
      const billData = await commandOrRefuse(db, current.actorUid, current.workspaceId, 'bill.create', stepOperationId(job, 'bill', normalized.contentHash), {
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

      // Checkpoint the created bill before linking; a lost lease or cancel cannot lose its identity.
      step = { ...step, billId: createdBillId };
      current = { ...current, steps: current.steps.map(entry => entry.documentId === docId ? step! : entry), updatedAt: new Date().toISOString() };
      current.progress = progressOf(current, 'prepare');
      if (!await updateRunFenced(db, job, current, 'prepare')) {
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
      if (!await updateRunFenced(db, job, current, 'prepare')) {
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
      if (!await updateRunFenced(db, job, current, current.phase)) return;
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
    retainUntil: addDays(doneAt, 30),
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

/** Non-blocking kick after enqueue; the durable row remains the source of truth if the process exits. */
export function scheduleBackgroundDrain(db: Firestore): void {
  if (process.env.NODE_ENV === 'test' || process.env.LF_DISABLE_BACKGROUND_KICK === '1') return;
  if (activeDrain) {
    // A drain that waits for one run's retry must not hold up work that is ready now.
    activeDrain.again = true;
    activeDrain.wake();
    attachServerlessWaitUntil(activeDrain.task);
    return;
  }
  const drain = { task: Promise.resolve(), again: false, wake: () => {} };
  activeDrain = drain;
  drain.task = Promise.resolve().then(async () => {
    let startedAt = Date.now();
    let retries = 0;
    let retryAt = Number.NaN;
    try {
      while (true) {
        drain.again = false;
        const drainedAt = Date.now();
        const result = await drainBackgroundJobs(db, { workerId: `enqueue_${process.pid}` });
        // A retry that was not due yet stays planned when newer work ended the wait for it.
        const planned = [retryAt, result.nextRetryAt ? Date.parse(result.nextRetryAt) : Number.NaN].filter(at => at > drainedAt);
        retryAt = planned.length ? Math.min(...planned) : Number.NaN;
        if (!drain.again) {
          if (!planned.length) break;
          const waitMs = Math.max(0, retryAt - Date.now());
          // Stay inside the serverless function limit for the early retries; later ones run when someone opens the run, or daily.
          if (retries >= 4 || Date.now() + waitMs - startedAt > 45_000) break;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, waitMs);
            drain.wake = () => { clearTimeout(timer); resolve(); };
          });
        }
        // Another request asked: it brings its own time.
        if (drain.again) { startedAt = Date.now(); retries = 0; } else retries++;
      }
    } catch (err) {
      console.error('[agentRuns] background drain failed:', scrub(err instanceof Error ? err.message : err));
    } finally {
      activeDrain = undefined;
      if (drain.again) scheduleBackgroundDrain(db);
    }
  });
  // On Vercel the function may freeze after the response; waitUntil keeps the drain and early retries alive.
  attachServerlessWaitUntil(drain.task);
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
