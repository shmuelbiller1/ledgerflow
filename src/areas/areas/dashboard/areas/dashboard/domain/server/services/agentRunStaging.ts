import crypto from 'node:crypto';
import type express from 'express';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { openSandbox, reviewSandbox } from '../commands/sandboxReview';
import { isUnresolved, listOpenSandboxes, MAX_PENDING_STEPS, stepsOf } from '../db/pg/sandboxReviewStore';
import { publicAgentRunView } from './agentRunView';
import type { AgentRunRecord, AgentRunStep, PublicAgentRun, StagedBillInput } from './agentRuns';

export interface StagedMaterializeOutcome {
  materialized: boolean;
  reason?: string;
  message?: string;
  sandboxId?: string;
  sandboxStepId?: string;
  billId?: string;
}

export interface MaterializeStagedRunResult {
  run: PublicAgentRun;
  outcomes: Record<string, StagedMaterializeOutcome>;
}

const CAPACITY_CODES = new Set(['SANDBOX_LIMIT', 'SANDBOX_STORAGE_LIMIT', 'SANDBOX_STEP_LIMIT', 'SANDBOX_NOT_FOUND']);

function refusalOf(err: unknown): { code?: string; message?: string; status?: number } {
  return err && typeof err === 'object' ? err as { code?: string; message?: string; status?: number } : {};
}

function personRequest(user: RequestUser): express.Request {
  return { user: { ...user, admin: false }, headers: {} } as unknown as express.Request;
}

function stagedBillOf(step: AgentRunStep): StagedBillInput | undefined {
  if (!step.stagedBill || typeof step.stagedBill !== 'object') return undefined;
  const bill = step.stagedBill.bill;
  if (!bill || typeof bill !== 'object' || typeof bill.id !== 'string' || !bill.id) return undefined;
  return step.stagedBill;
}

function capacityOutcome(err: unknown): StagedMaterializeOutcome | null {
  const refusal = refusalOf(err);
  if (!refusal.code || !CAPACITY_CODES.has(refusal.code)) return null;
  const message = refusal.code === 'SANDBOX_STORAGE_LIMIT'
    ? 'The review sandbox is at its storage limit; the prepared bill stays staged and nothing was lost.'
    : refusal.code === 'SANDBOX_STEP_LIMIT'
      ? 'The review sandbox is full; the prepared bill stays staged and nothing was lost.'
      : 'All review sandboxes are occupied; the prepared bill stays staged and nothing was lost.';
  return { materialized: false, reason: refusal.code === 'SANDBOX_LIMIT' ? 'SANDBOX_FULL' : refusal.code, message };
}

function stepForBill(steps: Awaited<ReturnType<typeof stepsOf>>, billId: string) {
  return steps.find(step => isUnresolved(step) && step.command === 'bill.create'
    && (step.input as { bill?: { id?: string } } | undefined)?.bill?.id === billId);
}

/** Deterministic UUID for a staged review step, so a concurrent or retried materialize cannot add a second one. */
function stagedStepId(sandboxId: string, billId: string, kind: 'bill' | 'link', attempt = 0): string {
  const hash = crypto.createHash('sha256').update(`${sandboxId}\u001f${billId}\u001f${kind}\u001f${attempt}`).digest('hex');
  const uuid = `${hash.slice(0, 12)}4${hash.slice(13, 16)}8${hash.slice(17, 32)}`;
  return `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-${uuid.slice(12, 16)}-${uuid.slice(16, 20)}-${uuid.slice(20, 32)}`;
}

async function linkStepFor(docId: string, billId: string, billInput: StagedBillInput, workspaceId: string, db: Firestore) {
  if (!docId) return undefined;
  const snapshot = await db.collection('documents').doc(docId).get();
  const doc = snapshot.data();
  if (!snapshot.exists || !doc || doc.workspaceId !== workspaceId) return undefined;
  const linkedCollection = typeof doc.linkedCollection === 'string' ? doc.linkedCollection : '';
  const linkedId = typeof doc.linkedId === 'string' ? doc.linkedId : '';
  // Preserve any attachment a person already made; only link an unlinked file or the same bill.
  if ((linkedCollection || linkedId) && !(linkedCollection === 'bills' && linkedId === billId)) return undefined;
  if (linkedCollection === 'bills' && linkedId === billId) return undefined;
  return {
    command: 'document.save',
    input: {
      id: docId,
      linkedCollection: 'bills',
      linkedId: billId,
      linkedLabel: `Bill ${String(billInput.bill.number ?? '')}`.slice(0, 120),
    },
  };
}

async function materializeOne(
  db: Firestore,
  input: { workspaceId: string; actorUser: RequestUser; step: AgentRunStep },
): Promise<StagedMaterializeOutcome> {
  const billInput = stagedBillOf(input.step);
  if (!billInput) return { materialized: false, reason: 'NO_STAGED_BILL', message: 'This step has no staged bill to review.' };
  const billId = billInput.bill.id;
  const existingBill = await db.collection('bills').doc(billId).get();
  if (existingBill.exists && existingBill.data()?.workspaceId === input.workspaceId) {
    return { materialized: true, billId, message: 'The staged bill was already accepted into the books.' };
  }

  const req = personRequest(input.actorUser);
  const open = await listOpenSandboxes(db.pool, input.workspaceId, input.actorUser.uid);
  const ordered = input.step.sandboxId
    ? [...open.filter(sandbox => sandbox.id === input.step.sandboxId), ...open.filter(sandbox => sandbox.id !== input.step.sandboxId)]
    : open;
  // Recover a step whose draft committed before the run checkpoint (or after a lost response): one
  // stable bill identity means one review step, in whichever open sandbox already holds it.
  for (const sandbox of ordered) {
    const existingStep = stepForBill(await stepsOf(db.pool, sandbox.id), billId);
    if (existingStep) return { materialized: true, sandboxId: sandbox.id, sandboxStepId: existingStep.id };
  }

  const metadata = billInput.bill.metadata && typeof billInput.bill.metadata === 'object'
    ? billInput.bill.metadata as Record<string, unknown> : {};
  const docId = typeof metadata.evidenceDocumentId === 'string' ? metadata.evidenceDocumentId : '';
  const linkStep = await linkStepFor(docId, billId, billInput, input.workspaceId, db);

  const draftIn = async (sandboxId: string): Promise<StagedMaterializeOutcome> => {
    const existing = await stepsOf(db.pool, sandboxId);
    const waiting = stepForBill(existing, billId);
    if (waiting) return { materialized: true, sandboxId, sandboxStepId: waiting.id };
    // A rejected draft keeps its row and step id, so the next materialization gets the next attempt id.
    let attempt = existing.filter(step => step.command === 'bill.create'
      && (step.input as { bill?: { id?: string } } | undefined)?.bill?.id === billId).length;
    let billStepId = '';
    let linkStepId = '';
    do {
      billStepId = stagedStepId(sandboxId, billId, 'bill', attempt);
      linkStepId = stagedStepId(sandboxId, billId, 'link', attempt);
      attempt += 1;
    } while (existing.some(step => step.id === billStepId || step.id === linkStepId));
    const steps = [
      { command: 'bill.create', input: billInput, stepId: billStepId },
      ...(linkStep ? [{ ...linkStep, stepId: linkStepId }] : []),
    ];
    const review = await reviewSandbox(req, { workspaceId: input.workspaceId, sandboxId }, { kind: 'add-batch', steps }, db);
    const step = review.steps.find(row => row.id === billStepId);
    if (!step) throw Object.assign(new Error('The staged bill step was not drafted in the sandbox.'), { status: 500, code: 'STAGED_BILL_MISSING' });
    return { materialized: true, sandboxId, sandboxStepId: step.id };
  };

  for (const sandbox of ordered) {
    if (sandbox.pendingSteps >= MAX_PENDING_STEPS) continue;
    try {
      return await draftIn(sandbox.id);
    } catch (err) {
      const refusal = refusalOf(err);
      if (refusal.code === 'SANDBOX_NOT_FOUND' || refusal.code === 'SANDBOX_STEP_LIMIT') continue;
      const capacity = capacityOutcome(err);
      if (capacity) return capacity;
      throw err;
    }
  }

  let openedId: string;
  try {
    openedId = (await openSandbox(req, input.workspaceId, db)).id;
  } catch (err) {
    const capacity = capacityOutcome(err);
    if (capacity) return capacity;
    throw err;
  }
  try {
    return await draftIn(openedId);
  } catch (err) {
    const capacity = capacityOutcome(err);
    if (capacity) return capacity;
    throw err;
  }
}

/**
 * #1470 D05/D12: put staged prepared bills into the person's review sandbox with fresh access.
 * No live bill exists until the person accepts the sandbox step. Occupied slots or a stale sandbox
 * keep the staged bill in the run; a retry uses an open sandbox with room or opens a fresh one.
 */
export async function materializeStagedRun(
  db: Firestore,
  input: { workspaceId: string; runId: string; actorUser: RequestUser; documentIds?: string[]; now?: Date },
): Promise<MaterializeStagedRunResult | null> {
  const initial = (await db.collection('agentRuns').doc(input.runId).get()).data() as AgentRunRecord | undefined;
  if (!initial || initial.workspaceId !== input.workspaceId) return null;
  const targets = initial.steps.filter(step => step.status === 'staged' && stagedBillOf(step)
    && (!input.documentIds || input.documentIds.includes(step.documentId)));
  const outcomes: Record<string, StagedMaterializeOutcome> = {};
  for (const step of targets) {
    const outcome = await materializeOne(db, { workspaceId: input.workspaceId, actorUser: input.actorUser, step });
    outcomes[step.documentId] = outcome;
    const note = outcome.materialized ? step.note : outcome.message;
    const live = outcome.materialized && outcome.billId !== undefined;
    await db.runTransaction(async tx => {
      const ref = db.collection('agentRuns').doc(input.runId);
      const latest = (await tx.get(ref)).data() as AgentRunRecord | undefined;
      if (!latest || latest.workspaceId !== input.workspaceId) return;
      const steps = latest.steps.map(row => {
        if (row.documentId !== step.documentId || row.status !== 'staged') return row;
        if (live) {
          return { ...row, status: 'prepared' as const, staged: false, stagedBill: undefined, billId: outcome.billId };
        }
        if (outcome.materialized) {
          return { ...row, sandboxId: outcome.sandboxId, sandboxStepId: outcome.sandboxStepId, ...(note ? { note } : {}) };
        }
        return { ...row, ...(note ? { note } : {}) };
      });
      tx.set(ref, { ...latest, steps, updatedAt: (input.now ?? new Date()).toISOString() });
    });
  }
  const final = (await db.collection('agentRuns').doc(input.runId).get()).data() as AgentRunRecord | undefined;
  if (!final || final.workspaceId !== input.workspaceId) return null;
  return { run: await publicAgentRunView(db, final, input.actorUser.uid), outcomes };
}

export function allStagedMaterialized(outcomes: Record<string, StagedMaterializeOutcome>): boolean {
  return Object.values(outcomes).every(outcome => outcome.materialized);
}
