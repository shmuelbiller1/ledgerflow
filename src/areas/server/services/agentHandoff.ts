/**
 * E10 (#1470): accountant handoff with explicit review authority, separate projections and a
 * single active decision claim.
 *
 * The consenting person's item stays in their sandbox. An owner explicitly hands named submitted
 * partner evidence items to one workspace accountant for a fixed time. The handoff creates a
 * separate projection sandbox owned by that accountant (never sharing the owner's sandbox or any
 * token), marks the original proposal step rejected so it cannot also be applied, and stores a
 * decision claim row on each immutable evidence record. Only the named accountant with the one
 * active claim can accept or reject the projected item; claiming/consuming is transactional, so
 * two reviewers cannot both apply it.
 */
import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import type { DocumentReference, Firestore, Transaction } from '../db/firestore';
import { isWorkspaceMemberData } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import { isUnresolved, stepsOf, type StoredStep } from '../db/pg/sandboxReviewStore';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../commands/sandboxReview';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { AGENT_EVIDENCE_COLLECTION, AGENT_GRANTS_COLLECTION, AgentGrantRefused, assertAgentGrantUsable, type AgentGrantRecord } from '../auth/agentGrant';
import { PARTNER_HANDOFF_CLAIM_TTL_SECONDS } from '../../lib/agentPartnerContract';
import type { AgentEvidenceRecord } from './agentPartner';
import { notify } from './notificationService';
import { answerClaim, awaitsReturn, beingDecided, returnEndedHandoffItem, settleLostAnswer } from './agentHandoffReturn';

const HANDED_OVER_KEPT_DAYS = 14;

export interface HandoffState {
  id: string;
  workspaceId: string;
  fromUid: string;
  toUid: string;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string;
  status: 'active' | 'revoked' | 'decided' | 'expired';
  updatedAt: string;
  projection?: { sandboxId: string; stepId: string };
  decision?: { byUid: string; at: string; outcome: 'applied' | 'rejected' };
  /** It ended undecided, and the bill went back to the person as a new draft. */
  returnedAt?: string;
}

export interface HandoffDecisionClaim {
  id: string;
  handoffId: string;
  evidenceId: string;
  claimantId: string;
  at: string;
  expiresAt: string;
  state: 'active' | 'applying';
}

export interface HandoffEvidenceRecord extends AgentEvidenceRecord {
  handoff?: HandoffState | null;
  decisionClaim?: HandoffDecisionClaim | null;
  /** Accountants' copies of earlier hand-overs of this bill: they may be closed, never accepted. */
  retiredCopies?: Array<{ sandboxId: string; stepId: string }>;
  returnClaim?: { id: string; expiresAt: string } | null;
  /** Accountants' drafts being filled with this bill right now: nothing in them may be accepted yet. */
  preparingIn?: string[];
}

export interface HandoffView {
  id: string;
  workspaceId: string;
  fromUid: string;
  toUid: string;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string;
  status: HandoffState['status'];
  items: Array<{
    evidenceId: string;
    proposalId: string;
    projectionSandboxId: string;
    stepId: string;
    reviewUrl: string;
    decisionStatus: 'pending' | 'applied' | 'rejected';
    claim: { claimantId: string; expiresAt: string; state: 'active' | 'applying' } | null;
  }>;
}

const handoffCreateSchema = z.object({
  accountantId: z.string().trim().min(1).max(200),
  evidenceIds: z.array(z.string().trim().min(1).max(240)).min(1).max(25).optional(),
  grantId: z.string().trim().min(1).max(240).optional(),
  expiresInHours: z.number().int().min(1).max(72).optional(),
}).strict();

function effectiveHandoffStatus(handoff: HandoffState, now: number): HandoffState['status'] {
  if (handoff.status === 'active' && Date.parse(handoff.expiresAt) <= now) return 'expired';
  return handoff.status;
}

function evidenceRef(db: Firestore, workspaceId: string) {
  return db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', workspaceId);
}

export async function evidenceForWorkspace(db: Firestore, workspaceId: string): Promise<HandoffEvidenceRecord[]> {
  const snap = await evidenceRef(db, workspaceId).get();
  return snap.docs.map(doc => doc.data() as HandoffEvidenceRecord);
}

function reviewUrlOf(handoff: HandoffState, projection: { sandboxId: string; stepId: string }): string {
  return `/?sandboxId=${encodeURIComponent(projection.sandboxId)}&workspaceId=${encodeURIComponent(handoff.workspaceId)}#sandbox-review`;
}

function handoffView(handoff: HandoffState, rows: HandoffEvidenceRecord[], now: number): HandoffView {
  const status = effectiveHandoffStatus(handoff, now);
  return {
    id: handoff.id, workspaceId: handoff.workspaceId, fromUid: handoff.fromUid, toUid: handoff.toUid,
    grantedBy: handoff.grantedBy, grantedAt: handoff.grantedAt, expiresAt: handoff.expiresAt, status,
    items: rows.filter(row => row.handoff?.id === handoff.id).map(row => {
      const projection = row.handoff!.projection!;
      const claim = row.decisionClaim && Date.parse(row.decisionClaim.expiresAt) > now ? row.decisionClaim : null;
      return {
        evidenceId: row.id, proposalId: row.proposal?.proposalId ?? '',
        projectionSandboxId: projection.sandboxId, stepId: projection.stepId,
        reviewUrl: reviewUrlOf(row.handoff!, projection),
        decisionStatus: row.handoff?.decision?.outcome === 'applied' ? 'applied'
          : row.handoff?.decision?.outcome === 'rejected' ? 'rejected' : 'pending',
        claim: claim ? { claimantId: claim.claimantId, expiresAt: claim.expiresAt, state: claim.state } : null,
      };
    }),
  };
}

async function requireSourceGrantActive(db: Firestore, evidence: HandoffEvidenceRecord, now: number, tx?: Transaction): Promise<void> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(evidence.grantId);
  const grant = ((tx ? await tx.get(ref) : await ref.get())).data() as AgentGrantRecord | undefined;
  if (!grant) throw new AgentGrantRefused('The connected app grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
  if (grant.workspaceId !== evidence.workspaceId) throw new AgentGrantRefused('The connected app grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
  await assertAgentGrantUsable(db, { grantId: grant.id, workspaceId: grant.workspaceId, personId: grant.personId, tokenVersion: grant.tokenVersion, now }, tx);
}

async function proposalStepOf(db: Firestore, evidence: HandoffEvidenceRecord): Promise<{ sandboxId: string; step: StoredStep } | null> {
  const proposal = evidence.proposal;
  if (!proposal) return null;
  const steps = await stepsOf(db.pool, proposal.sandboxId);
  const step = steps.find(row => row.id === proposal.stepId);
  if (!step || step.state === 'accepted' || step.state === 'rejected' || step.state === 'undone') return null;
  return { sandboxId: proposal.sandboxId, step };
}

/** Owner explicitly hands immutable submitted evidence to one named workspace accountant. */
export async function createAccountantHandoff(
  db: Firestore,
  workspaceId: string,
  actor: { uid: string; email?: string },
  rawInput: unknown,
  now = Date.now(),
): Promise<HandoffView> {
  const parsed = handoffCreateSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid handoff request', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  if (input.accountantId === actor.uid) throw new AgentGrantRefused('Choose another reviewer for the handoff', 400, 'INVALID_INPUT');
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: actor.uid }, workspaceId)) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  if (roleInWorkspace(workspace, actor.uid) !== 'owner') throw new AgentGrantRefused('Only a workspace owner can hand off review', 403, 'ROLE_REQUIRED');
  if (!isWorkspaceMemberData(workspace, { uid: input.accountantId }, workspaceId)) throw new AgentGrantRefused('The accountant is not a member of this workspace', 404, 'NOT_FOUND');
  const targetRole = roleInWorkspace(workspace, input.accountantId);
  if (!['accountant', 'owner'].includes(targetRole) || !LEDGER_WRITER_ROLES.includes(targetRole)) {
    throw new AgentGrantRefused('The handoff reviewer must be a workspace accountant', 403, 'ROLE_REQUIRED', { role: targetRole });
  }
  const chosen = (row: HandoffEvidenceRecord) => (!input.grantId || row.grantId === input.grantId) && (!input.evidenceIds || input.evidenceIds.includes(row.id));
  // An earlier hand-over that ran out closed the first draft: bring the bill back before handing it over again.
  let all = await evidenceForWorkspace(db, workspaceId);
  const ended = all.filter(row => chosen(row) && awaitsReturn(row, now));
  for (const row of ended) await returnEndedHandoffItem(db, row.id, now);
  if (ended.length) all = await evidenceForWorkspace(db, workspaceId);
  const candidates = all.filter(row => {
    if (row.status !== 'proposed' || !row.proposal) return false;
    if (!chosen(row)) return false;
    const active = row.handoff && effectiveHandoffStatus(row.handoff, now) === 'active';
    return !active;
  });
  if (input.evidenceIds && candidates.length !== input.evidenceIds.length) {
    const found = new Set(candidates.map(row => row.id));
    const missing = input.evidenceIds.filter(id => !found.has(id));
    throw new AgentGrantRefused('Choose unresolved proposed evidence items with no active handoff', 409, 'HANDOFF_ACTIVE', { missing });
  }
  if (!candidates.length) throw new AgentGrantRefused('No unresolved proposed items are available to hand off', 409, 'HANDOFF_ALREADY_DECIDED');
  if (candidates.length > 25) throw new AgentGrantRefused('Hand off at most 25 items at once', 400, 'INVALID_INPUT');

  const prepared: Array<{ evidence: HandoffEvidenceRecord; original: { sandboxId: string; step: StoredStep }; projectionStep: StoredStep; projectionSandboxId: string }> = [];
  for (const evidence of candidates) {
    const original = await proposalStepOf(db, evidence);
    if (!original) throw new AgentGrantRefused('An item was already decided', 409, 'HANDOFF_ALREADY_DECIDED', { evidenceId: evidence.id });
    await requireSourceGrantActive(db, evidence, now);
    prepared.push({ evidence, original, projectionStep: original.step, projectionSandboxId: '' });
  }

  // Separate projection: a new sandbox owned by the accountant, with the immutable step inputs.
  const accountantReq = { user: { uid: input.accountantId, admin: false }, headers: {} } as unknown as express.Request;
  const projection = await openSandbox(accountantReq, workspaceId, db).catch(error => {
    if (error instanceof CommandRefusal) throw new AgentGrantRefused(error.message, error.status, error.code || 'INVALID_INPUT', error.details);
    throw error;
  });
  const at = new Date(now).toISOString();
  const handoffId = `ho_${crypto.createHash('sha256').update(`${workspaceId}\u001f${input.accountantId}\u001f${prepared.map(row => row.evidence.id).sort((a, b) => a.localeCompare(b)).join(',')}\u001f${now}`).digest('hex').slice(0, 32)}`;
  const expiresAt = new Date(now + (input.expiresInHours ?? 24) * 60 * 60 * 1000).toISOString();
  // This record says who may decide the copy: it must outlive the copy (seven days) and the return of the bill.
  const keepUntil = new Date(now + HANDED_OVER_KEPT_DAYS * 86_400_000).toISOString();
  const handoff: HandoffState = {
    id: handoffId, workspaceId, fromUid: actor.uid, toUid: input.accountantId, grantedBy: actor.uid,
    grantedAt: at, expiresAt, status: 'active', updatedAt: at,
  };

  const items: Array<{ evidenceId: string; projection: { sandboxId: string; stepId: string } }> = [];
  const markPreparing = (on: boolean) => db.runTransaction(async tx => {
    const reads = [];
    for (const row of prepared) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(row.evidence.id);
      reads.push({ ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { ref, fresh } of reads) {
      if (!fresh) continue;
      const others = (fresh.preparingIn ?? []).filter(id => id !== projection.id);
      tx.set(ref, { ...fresh, preparingIn: on ? [...others, projection.id] : others }, { merge: false });
    }
  });
  const fillCopies = async () => { for (const row of prepared) {
    const review = await reviewSandbox(accountantReq, { workspaceId, sandboxId: projection.id }, { kind: 'add', command: row.projectionStep.command, input: row.projectionStep.input }, db);
    const evidenceId = row.evidence.id;
    const copied = review.steps.find(step => step.command === 'bill.create'
      && (step.input as { bill?: { metadata?: { evidenceId?: string } } })?.bill?.metadata?.evidenceId === evidenceId);
    if (!copied) throw new AgentGrantRefused('The handoff projection could not be created', 500, 'INTERNAL_ERROR');
    items.push({ evidenceId, projection: { sandboxId: projection.id, stepId: copied.id } });
  } };

  // The owner's original step is no longer theirs to apply; the projection is the only active copy.
  const closeOriginal = async (row: typeof prepared[number]): Promise<void> => {
    const ownerReq = { user: { uid: row.evidence.createdBy || row.evidence.handoff?.fromUid || actor.uid, admin: false }, headers: {} } as unknown as express.Request;
    const original = { workspaceId, sandboxId: row.original.sandboxId };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const current = await reviewSandbox(ownerReq, original, { kind: 'review' }, db);
        const after = await reviewSandbox(ownerReq, original, { kind: 'reject', stepIds: [row.original.step.id], revision: current.revision }, db);
        if (after.outcome !== 'review-changed') return;
      } catch (error) {
        // A sandbox that closed meanwhile holds no open copy. The step itself is checked below.
        if (!(error instanceof CommandRefusal)) throw error;
        break;
      }
    }
    const step = (await stepsOf(db.pool, original.sandboxId)).find(item => item.id === row.original.step.id);
    if (step?.state === 'accepted') throw new AgentGrantRefused('An item was already decided', 409, 'HANDOFF_ALREADY_DECIDED', { evidenceId: row.evidence.id });
  };

  const saveHandoff = () => db.runTransaction(async tx => {
    const reads = [];
    for (const item of items) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(item.evidenceId);
      reads.push({ item, ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { item, ref, fresh } of reads) {
      if (!fresh || fresh.workspaceId !== workspaceId) throw new AgentGrantRefused('Evidence not found', 404, 'EVIDENCE_NOT_FOUND');
      // Two owners can hand over the same item at the same moment: the first one saved wins, and the
      // other copy is closed below, so one bill never has two open review copies.
      if (fresh.handoff && (fresh.handoff.decision || effectiveHandoffStatus(fresh.handoff, now) === 'active')) {
        throw new AgentGrantRefused('This item was handed over a moment ago', 409, 'HANDOFF_ACTIVE', { evidenceId: item.evidenceId });
      }
      const earlier = fresh.handoff?.projection;
      tx.set(ref, {
        ...fresh, ...(fresh.retainUntil < keepUntil ? { retainUntil: keepUntil } : {}),
        handoff: { ...handoff, projection: item.projection }, decisionClaim: null, returnClaim: null, updatedAt: at,
        ...(earlier ? { retiredCopies: [...(fresh.retiredCopies ?? []), earlier] } : {}),
      }, { merge: false });
    }
  });
  // Saved, but a draft could not be closed: end the hand-over, so every bill goes back to its person.
  const endHandoff = async (): Promise<void> => {
    await db.runTransaction(async tx => {
      const reads = [];
      for (const { evidence } of prepared) {
        const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidence.id);
        reads.push({ ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
      }
      for (const { ref, fresh } of reads) {
        if (fresh?.handoff?.id === handoffId) tx.set(ref, { ...fresh, handoff: { ...fresh.handoff, status: 'revoked', updatedAt: at }, updatedAt: at }, { merge: false });
      }
    });
    for (const { evidence } of prepared) await returnEndedHandoffItem(db, evidence.id, now);
  };
  let saved = false;
  try {
    // Before a copy exists: an accept in the accountant's draft is refused until the hand-over is complete.
    await markPreparing(true);
    await fillCopies();
    // Saved before the first draft closes: if anything stops from here on, the record says what to give back.
    await saveHandoff();
    saved = true;
    for (const row of prepared) await closeOriginal(row);
    const copies = await stepsOf(db.pool, projection.id);
    if (items.some(item => !copies.some(step => step.id === item.projection.stepId && isUnresolved(step)))) {
      throw new AgentGrantRefused('The review copy was closed while it was handed over. Hand it over again.', 409, 'HANDOFF_NOT_FOUND');
    }
    await markPreparing(false);
  } catch (error) {
    if (saved) await endHandoff().catch(endError => console.error('[agent] could not end a half-made hand-over', endError instanceof Error ? endError.message : endError));
    await reviewSandbox(accountantReq, { workspaceId, sandboxId: projection.id }, { kind: 'review' }, db)
      .then(open => reviewSandbox(accountantReq, { workspaceId, sandboxId: projection.id }, { kind: 'reject', revision: open.revision }, db))
      .catch(closeError => { if (!(closeError instanceof CommandRefusal)) throw closeError; })
      .then(() => markPreparing(false))
      .catch(closeError => console.error('[agent] could not close an unused review copy', closeError instanceof Error ? closeError.message : closeError));
    throw error;
  }

  // The accountant has no other way to know; the supplier and the amount stay inside the app, as in every notice.
  await notify(db, {
    workspaceId, kind: 'draft.ready', onlyUids: [input.accountantId], actorUid: actor.uid, title: 'Bills were handed to you to decide',
    message: 'Nothing is recorded until you accept it.', eventKey: `handoff:${handoffId}`, recordId: projection.id,
  });
  const rows = await evidenceForWorkspace(db, workspaceId);
  return handoffView({ ...handoff, projection: items[0]?.projection }, rows, now);
}

export async function listAccountantHandoffs(
  db: Firestore,
  workspaceId: string,
  user: { uid: string },
  now = Date.now(),
): Promise<HandoffView[]> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, workspaceId)) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  const rows = await evidenceForWorkspace(db, workspaceId);
  const handoffs = new Map<string, HandoffState>();
  for (const row of rows) {
    if (!row.handoff) continue;
    // Each bill carries its own state: while one of them still waits, the whole hand-over is open.
    if (!handoffs.has(row.handoff.id) || effectiveHandoffStatus(row.handoff, now) === 'active') handoffs.set(row.handoff.id, row.handoff);
  }
  return [...handoffs.values()]
    .filter(handoff => handoff.fromUid === user.uid || handoff.toUid === user.uid)
    .sort((a, b) => (a.grantedAt < b.grantedAt ? 1 : -1))
    .map(handoff => handoffView(handoff, rows, now));
}

export async function revokeAccountantHandoff(
  db: Firestore,
  workspaceId: string,
  actor: { uid: string },
  handoffId: string,
  now = Date.now(),
): Promise<HandoffView> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: actor.uid }, workspaceId)) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  if (roleInWorkspace(workspace, actor.uid) !== 'owner') throw new AgentGrantRefused('Only a workspace owner can revoke a handoff', 403, 'ROLE_REQUIRED');
  const rows = (await evidenceForWorkspace(db, workspaceId)).filter(row => row.handoff?.id === handoffId);
  if (!rows.length) throw new AgentGrantRefused('Handoff not found', 404, 'HANDOFF_NOT_FOUND');
  const at = new Date(now).toISOString();
  await db.runTransaction(async tx => {
    const reads = [];
    for (const row of rows) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(row.id);
      reads.push({ ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { ref, fresh } of reads) {
      if (!fresh?.handoff || fresh.handoff.id !== handoffId || fresh.handoff.decision) continue;
      tx.set(ref, { ...fresh, handoff: { ...fresh.handoff, status: 'revoked', updatedAt: at }, decisionClaim: answerClaim(fresh.decisionClaim), updatedAt: at }, { merge: false });
    }
  });
  for (const row of rows) await returnEndedHandoffItem(db, row.id, now);
  const freshRows = await evidenceForWorkspace(db, workspaceId);
  const first = freshRows.find(row => row.handoff?.id === handoffId)!;
  return handoffView(first.handoff!, freshRows, now);
}

/** Revocation of the connected app also stops every active handoff that came from its evidence. */
export async function revokeHandoffsForGrant(
  db: Firestore,
  workspaceId: string,
  grantId: string,
  _actor: { uid: string },
  now = Date.now(),
): Promise<void> {
  const rows = (await evidenceForWorkspace(db, workspaceId)).filter(row => row.grantId === grantId && row.handoff && row.handoff.status === 'active');
  if (!rows.length) return;
  const at = new Date(now).toISOString();
  await db.runTransaction(async tx => {
    const reads = [];
    for (const row of rows) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(row.id);
      reads.push({ ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { ref, fresh } of reads) {
      if (!fresh?.handoff || fresh.handoff.status !== 'active') continue;
      tx.set(ref, { ...fresh, handoff: { ...fresh.handoff, status: 'revoked', updatedAt: at }, decisionClaim: answerClaim(fresh.decisionClaim), updatedAt: at }, { merge: false });
    }
  });
  for (const row of rows) await returnEndedHandoffItem(db, row.id, now);
}

/** The named accountant takes the single active decision claim on one projected item. */
export async function claimHandoffItem(
  db: Firestore,
  workspaceId: string,
  handoffId: string,
  evidenceId: string,
  actor: { uid: string },
  now = Date.now(),
): Promise<{ evidenceId: string; claimId: string; expiresAt: string }> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: actor.uid }, workspaceId)) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  if (!LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, actor.uid))) throw new AgentGrantRefused('Only a workspace writer can review handed-off items', 403, 'ROLE_REQUIRED');
  const at = new Date(now).toISOString();
  const claimId = `claim_${crypto.randomUUID()}`;
  // An answer that was recorded, but whose note here was lost, is final: it is not claimed a second time.
  if (await settleLostAnswer(db, evidenceId, now)) throw new AgentGrantRefused('This item was already decided', 409, 'HANDOFF_ALREADY_DECIDED');
  const expiresAt = new Date(now + PARTNER_HANDOFF_CLAIM_TTL_SECONDS * 1000).toISOString();
  let result: { evidenceId: string; claimId: string; expiresAt: string } | undefined;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
    const evidence = (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined;
    if (!evidence || evidence.workspaceId !== workspaceId || evidence.handoff?.id !== handoffId) {
      throw new AgentGrantRefused('Handoff item not found', 404, 'HANDOFF_NOT_FOUND');
    }
    const handoff = evidence.handoff;
    if (handoff.decision || handoff.status === 'decided') throw new AgentGrantRefused('This item was already decided', 409, 'HANDOFF_ALREADY_DECIDED');
    if (handoff.status === 'revoked') throw new AgentGrantRefused('This handoff was revoked', 409, 'HANDOFF_NOT_FOUND');
    if (effectiveHandoffStatus(handoff, now) !== 'active') {
      tx.set(ref, { ...evidence, handoff: { ...handoff, status: 'expired', updatedAt: at } }, { merge: false });
      throw new AgentGrantRefused('This handoff has expired', 409, 'HANDOFF_EXPIRED');
    }
    if (actor.uid !== handoff.toUid) throw new AgentGrantRefused('This handoff belongs to another accountant', 403, 'FORBIDDEN');
    if (evidence.preparingIn?.includes(handoff.projection?.sandboxId ?? '')) throw new AgentGrantRefused('This item is still being handed over. Try again in a moment.', 409, 'HANDOFF_ACTIVE');
    await requireSourceGrantActive(db, evidence, now, tx);
    const current = evidence.decisionClaim;
    if (current && Date.parse(current.expiresAt) > now) {
      if (current.claimantId !== actor.uid) {
        throw new AgentGrantRefused('Another reviewer holds the active decision claim for this item', 409, 'HANDOFF_CLAIM_REQUIRED', { holder: current.claimantId, expiresAt: current.expiresAt });
      }
      result = { evidenceId, claimId: current.id, expiresAt: current.expiresAt };
      return;
    }
    const claim: HandoffDecisionClaim = { id: claimId, handoffId, evidenceId, claimantId: actor.uid, at, expiresAt, state: 'active' };
    tx.set(ref, { ...evidence, decisionClaim: claim, updatedAt: at }, { merge: false });
    result = { evidenceId, claimId, expiresAt };
  });
  return result!;
}

export async function releaseHandoffClaim(
  db: Firestore,
  workspaceId: string,
  handoffId: string,
  evidenceId: string,
  actor: { uid: string },
  now = Date.now(),
): Promise<void> {
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
    const evidence = (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined;
    if (!evidence || evidence.workspaceId !== workspaceId || evidence.handoff?.id !== handoffId) throw new AgentGrantRefused('Handoff item not found', 404, 'HANDOFF_NOT_FOUND');
    if (!evidence.decisionClaim || answerClaim(evidence.decisionClaim)) return;
    if (evidence.decisionClaim.claimantId !== actor.uid) throw new AgentGrantRefused('Another reviewer holds this claim', 403, 'FORBIDDEN');
    tx.set(ref, { ...evidence, decisionClaim: null, updatedAt: new Date(now).toISOString() }, { merge: false });
  });
}

export interface HandoffActionGuard {
  decisions: Array<{ evidenceId: string; handoffId: string; claimId: string; stepId: string; outcome: 'applied' | 'rejected' }>;
  consumedAt: string;
  /** This draft only holds handed-over copies: when the last one is rejected the draft closes, so it stops using up the accountant's three. */
  isCopy?: boolean;
}

/**
 * Called by reviewSandbox before a decision or edit. Projection steps are immutable. The named
 * accountant's accept or reject takes the item's one claim (or uses the one they already hold) in one
 * transaction, so the same item is never decided twice at once. Original owner steps with an active handoff are refused.
 */
export async function prepareHandoffAction(
  db: Firestore,
  workspaceId: string,
  sandboxId: string,
  actor: { uid: string },
  intent: SandboxReviewIntent,
  now = Date.now(),
): Promise<HandoffActionGuard> {
  const all = await evidenceForWorkspace(db, workspaceId);
  if (intent.kind !== 'add' && intent.kind !== 'review' && intent.kind !== 'reject' && all.some(row => row.preparingIn?.includes(sandboxId))) {
    throw new CommandRefusal('This draft is still being handed over. Try again in a moment.', 409, 'HANDOFF_ACTIVE');
  }
  const retired = all.flatMap(row => (row.retiredCopies ?? []).filter(copy => copy.sandboxId === sandboxId));
  const rows = all.filter(row => {
    const projectionMatch = row.handoff?.projection?.sandboxId === sandboxId;
    const originalMatch = row.proposal?.sandboxId === sandboxId;
    return Boolean(row.handoff && (projectionMatch || originalMatch));
  });
  if (!rows.length && !retired.length) return { decisions: [], consumedAt: new Date(now).toISOString() };
  const isDecision = intent.kind === 'accept' || intent.kind === 'reject';
  const selected = new Set<string>();
  if (intent.kind === 'edit') selected.add(intent.stepId);
  else if (intent.kind === 'edit-many' || intent.kind === 'reorder' || intent.kind === 'accept' || intent.kind === 'reject') {
    for (const stepId of intent.stepIds ?? []) selected.add(stepId);
  }
  // Accept or reject without stepIds covers every unresolved step in the sandbox, so each open item needs its claim.
  if (isDecision && intent.stepIds === undefined) {
    const open = new Set((await stepsOf(db.pool, sandboxId)).filter(isUnresolved).map(step => step.id));
    for (const row of rows) {
      const copy = row.handoff?.projection;
      if (copy?.sandboxId === sandboxId && !row.handoff!.decision && open.has(copy.stepId)) selected.add(copy.stepId);
    }
    for (const copy of retired) if (open.has(copy.stepId)) selected.add(copy.stepId);
  }
  // The bill of a retired copy went back or on to somebody else: accepting it here would record it twice.
  if (intent.kind !== 'reject' && retired.some(copy => selected.has(copy.stepId))) {
    throw new CommandRefusal('This hand-over ended; the bill is reviewed elsewhere', 409, 'HANDOFF_NOT_FOUND');
  }
  // An answer that was recorded, but whose note was lost, is final: note it before a second one is taken.
  if (isDecision) for (const row of rows) {
    if (row.decisionClaim && row.handoff!.projection?.sandboxId === sandboxId && selected.has(row.handoff!.projection.stepId)) await settleLostAnswer(db, row.id, now);
  }
  const decisions: HandoffActionGuard['decisions'] = [];
  const at = new Date(now).toISOString();
  const consumedAt = at;
  await db.runTransaction(async tx => {
    decisions.length = 0; // the database may run this again after a clash
    const reads = [];
    for (const row of rows) {
      const handoff = row.handoff!;
      const projection = handoff.projection;
      const isProjection = projection?.sandboxId === sandboxId;
      const isOriginal = row.proposal?.sandboxId === sandboxId;
      const stepId = isProjection ? projection!.stepId : row.proposal!.stepId;
      const touches = selected.has(stepId) || (intent.kind === 'reorder' && isProjection);
      if (!touches) continue;
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(row.id);
      reads.push({ row, ref, isProjection, isOriginal, stepId, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    // Plan every write first. All reads on the transaction connection, including each item's
    // source-grant check, must finish before the first write is queued.
    const writes: Array<{ ref: DocumentReference; data: Record<string, unknown> }> = [];
    const pending: Array<{ row: HandoffEvidenceRecord; ref: DocumentReference; fresh: HandoffEvidenceRecord; stepId: string; claim: HandoffDecisionClaim }> = [];
    for (const { row, ref, isOriginal, stepId, fresh } of reads) {
      if (!fresh?.handoff) continue;
      if (isOriginal) {
        const handoffStatus = effectiveHandoffStatus(fresh.handoff, now);
        // Handing over closes the person's own draft while the accountant's copy is not open yet.
        if (intent.kind === 'reject' && fresh.preparingIn?.includes(fresh.handoff.projection?.sandboxId ?? '')) continue;
        if (handoffStatus === 'active') throw new CommandRefusal('This item was handed to an accountant; decide it in the accountant projection', 409, 'HANDOFF_ACTIVE', { handoffId: fresh.handoff.id });
        if (fresh.handoff.decision) throw new CommandRefusal('This item was already decided', 409, 'HANDOFF_ALREADY_DECIDED', { handoffId: fresh.handoff.id });
        continue;
      }
      if (!isDecision) throw new CommandRefusal('Handed-off items are immutable in the accountant projection', 409, 'HANDOFF_ITEM_IMMUTABLE', { stepId });
      // Clearing an ended copy away decides nothing: the bill itself went back to the person.
      if (intent.kind === 'reject' && !fresh.handoff.decision && effectiveHandoffStatus(fresh.handoff, now) !== 'active') {
        if (fresh.decisionClaim && !beingDecided(fresh.decisionClaim, now)) writes.push({ ref, data: { ...fresh, decisionClaim: null, updatedAt: at } });
        continue;
      }
      if (fresh.handoff.status === 'revoked') throw new CommandRefusal('This handoff was revoked', 409, 'HANDOFF_NOT_FOUND');
      if (effectiveHandoffStatus(fresh.handoff, now) !== 'active') throw new CommandRefusal('This handoff has expired', 409, 'HANDOFF_EXPIRED');
      if (fresh.handoff.decision) throw new CommandRefusal('This item was already decided', 409, 'HANDOFF_ALREADY_DECIDED');
      if (actor.uid !== fresh.handoff.toUid) throw new CommandRefusal('This handoff belongs to another accountant', 403, 'FORBIDDEN');
      if (fresh.preparingIn?.includes(sandboxId)) throw new CommandRefusal('This draft is still being handed over. Try again in a moment.', 409, 'HANDOFF_ACTIVE');
      const held = fresh.decisionClaim && Date.parse(fresh.decisionClaim.expiresAt) > now ? fresh.decisionClaim : null;
      if (held && (held.claimantId !== actor.uid || held.state !== 'active')) {
        throw new CommandRefusal('This item is being decided right now. Try again in a moment.', 409, 'HANDOFF_CLAIM_REQUIRED');
      }
      // Pressing Accept or Reject is the claim: the review page needs no step before it.
      const claim: HandoffDecisionClaim = held ?? { id: `claim_${crypto.randomUUID()}`, handoffId: fresh.handoff.id, evidenceId: row.id, claimantId: actor.uid, at, expiresAt: at, state: 'active' };
      pending.push({ row, ref, fresh, stepId, claim });
    }
    for (const { fresh } of pending) {
      try {
        await requireSourceGrantActive(db, fresh, now, tx);
      } catch (error) {
        if (error instanceof AgentGrantRefused) throw new CommandRefusal(error.message, error.status, error.code, error.details);
        throw error;
      }
    }
    for (const { ref, data } of writes) tx.set(ref, data, { merge: false });
    for (const { row, ref, fresh, stepId, claim } of pending) {
      tx.set(ref, { ...fresh, decisionClaim: { ...claim, state: 'applying', expiresAt: new Date(now + 60_000).toISOString() }, updatedAt: at }, { merge: false });
      decisions.push({ evidenceId: row.id, handoffId: fresh.handoff!.id, claimId: claim.id, stepId, outcome: intent.kind === 'accept' ? 'applied' : 'rejected' });
    }
  });
  return { decisions, consumedAt, isCopy: retired.length > 0 || rows.some(row => row.handoff?.projection?.sandboxId === sandboxId) };
}

/**
 * Splits the claimed items by what the sandbox really holds now. An accept can come back without applying
 * anything (the review changed, or a step was skipped); such an item must stay open, never read "applied".
 */
export function settledHandoffDecisions(guard: HandoffActionGuard, steps: ReadonlyArray<Pick<StoredStep, 'id' | 'state'>>): { done: HandoffActionGuard; open: HandoffActionGuard } {
  const stateOf = new Map(steps.map(step => [step.id, step.state]));
  const isDone = (decision: HandoffActionGuard['decisions'][number]) =>
    stateOf.get(decision.stepId) === (decision.outcome === 'applied' ? 'accepted' : 'rejected');
  return {
    done: { ...guard, decisions: guard.decisions.filter(isDone) },
    open: { ...guard, decisions: guard.decisions.filter(decision => !isDone(decision)) },
  };
}

export async function finishHandoffAction(db: Firestore, guard: HandoffActionGuard, now = Date.now()): Promise<void> {
  if (!guard.decisions.length) return;
  const at = new Date(now).toISOString();
  await db.runTransaction(async tx => {
    const reads = [];
    for (const decision of guard.decisions) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(decision.evidenceId);
      reads.push({ decision, ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { decision, ref, fresh } of reads) {
      if (!fresh?.handoff || fresh.handoff.id !== decision.handoffId) continue;
      tx.set(ref, {
        ...fresh,
        handoff: { ...fresh.handoff, status: 'decided', decision: { byUid: fresh.handoff.toUid, at, outcome: decision.outcome }, updatedAt: at },
        decisionClaim: null, updatedAt: at,
      }, { merge: false });
    }
  });
}

export async function restoreHandoffClaims(db: Firestore, guard: HandoffActionGuard, now = Date.now()): Promise<void> {
  if (!guard.decisions.length) return;
  const at = new Date(now).toISOString();
  await db.runTransaction(async tx => {
    const reads = [];
    for (const decision of guard.decisions) {
      const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(decision.evidenceId);
      reads.push({ decision, ref, fresh: (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined });
    }
    for (const { decision, ref, fresh } of reads) {
      if (!fresh?.decisionClaim || fresh.decisionClaim.id !== decision.claimId || fresh.decisionClaim.state !== 'applying') continue;
      tx.set(ref, { ...fresh, decisionClaim: { ...fresh.decisionClaim, state: 'active', expiresAt: new Date(now + PARTNER_HANDOFF_CLAIM_TTL_SECONDS * 1000).toISOString() }, updatedAt: at }, { merge: false });
    }
  });
}
