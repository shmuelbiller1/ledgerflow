/**
 * E10 (#1470): a hand-over that ended (stopped or run out) before the accountant decided gives the
 * bill back. Handing over closes the person's own draft, so without this nobody could ever decide it.
 * The bill comes back as a fresh draft for the person it was prepared for; the accountant's copy can
 * no longer be accepted, and is closed when it still can be.
 */
import crypto from 'node:crypto';
import express from 'express';
import type { Firestore } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import { isUnresolved, listOpenSandboxes, stepsOf, type StoredStep } from '../db/pg/sandboxReviewStore';
import { openSandbox, reviewSandbox } from '../commands/sandboxReview';
import { AGENT_EVIDENCE_COLLECTION } from '../auth/agentGrant';
import { isBillStepForEvidence } from './agentPartner';
import { notify } from './notificationService';
import type { HandoffDecisionClaim, HandoffEvidenceRecord } from './agentHandoff';

const RETURN_CLAIM_MS = 60_000;

/** True while the accountant's accept or reject is being saved: only that answer may settle the item. */
export function beingDecided(claim: HandoffDecisionClaim | null | undefined, now: number): boolean {
  return claim?.state === 'applying' && Date.parse(claim.expiresAt) > now;
}

/** A claim whose accept or reject was sent: it stays until its outcome is read, even after its time ran out. */
export const answerClaim = (claim: HandoffDecisionClaim | null | undefined): HandoffDecisionClaim | null => (claim?.state === 'applying' ? claim : null);

/** What the accountant's copy says was decided. A copy that was only cleared away has no answer. */
function recordedAnswer(step: StoredStep | undefined, claim: HandoffDecisionClaim | null | undefined): 'applied' | 'rejected' | null {
  if (step?.state === 'accepted' || step?.state === 'undone') return 'applied';
  return step?.state === 'rejected' && answerClaim(claim) ? 'rejected' : null;
}

const decided = (row: HandoffEvidenceRecord, outcome: 'applied' | 'rejected', at: string): HandoffEvidenceRecord => ({
  ...row, decisionClaim: null, updatedAt: at,
  handoff: { ...row.handoff!, status: 'decided', decision: { byUid: row.handoff!.toUid, at, outcome }, updatedAt: at },
});

/** The answer was saved in the draft and the process stopped before it was noted here: note it now. */
export async function settleLostAnswer(db: Firestore, evidenceId: string, now = Date.now()): Promise<boolean> {
  const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
  const row = (await ref.get()).data() as HandoffEvidenceRecord | undefined;
  const copy = row?.handoff?.projection;
  const claim = answerClaim(row?.decisionClaim);
  if (!copy || !claim || row?.handoff?.decision || beingDecided(claim, now)) return false;
  const answer = recordedAnswer((await stepsOf(db.pool, copy.sandboxId)).find(item => item.id === copy.stepId), claim);
  if (!answer) return false;
  await db.runTransaction(async tx => {
    const fresh = (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined;
    if (fresh?.handoff && !fresh.handoff.decision && fresh.decisionClaim?.id === claim.id) tx.set(ref, decided(fresh, answer, new Date(now).toISOString()), { merge: false });
  });
  return true;
}

/** The hand-over is over, nobody decided, and the bill has not been given back yet. */
export function awaitsReturn(row: HandoffEvidenceRecord, now: number): boolean {
  const handoff = row.handoff;
  if (!handoff?.projection || handoff.decision || handoff.returnedAt || beingDecided(row.decisionClaim, now)) return false;
  return handoff.status === 'revoked' || handoff.status === 'expired' || (handoff.status === 'active' && Date.parse(handoff.expiresAt) <= now);
}

const requestOf = (uid: string) => ({ user: { uid, admin: false }, headers: {} }) as unknown as express.Request;

/** Gives one bill back. Safe to repeat: a second call, or two at once, never makes a second draft. */
export async function returnEndedHandoffItem(db: Firestore, evidenceId: string, now = Date.now()): Promise<boolean> {
  const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
  const at = new Date(now).toISOString();
  const claimId = crypto.randomUUID();
  const taken: { row?: HandoffEvidenceRecord } = {};
  await db.runTransaction(async tx => {
    taken.row = undefined; // the database may run this again after a clash: the lost try took nothing
    const fresh = (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined;
    if (!fresh || !awaitsReturn(fresh, now)) return;
    if (fresh.returnClaim && Date.parse(fresh.returnClaim.expiresAt) > now) return;
    const next: HandoffEvidenceRecord = {
      ...fresh, returnClaim: { id: claimId, expiresAt: new Date(now + RETURN_CLAIM_MS).toISOString() }, updatedAt: at,
      handoff: { ...fresh.handoff!, status: fresh.handoff!.status === 'active' ? 'expired' : fresh.handoff!.status, updatedAt: at },
    };
    tx.set(ref, next, { merge: false });
    taken.row = next;
  });
  const row = taken.row;
  if (!row) return false;
  const save = (change: (fresh: HandoffEvidenceRecord) => HandoffEvidenceRecord) => db.runTransaction(async tx => {
    const fresh = (await tx.get(ref)).data() as HandoffEvidenceRecord | undefined;
    if (!fresh?.handoff || fresh.returnClaim?.id !== claimId) return;
    tx.set(ref, { ...change(fresh), returnClaim: null }, { merge: false });
  });
  const handoff = row.handoff!;
  const copy = handoff.projection!;
  try {
    const step = (await stepsOf(db.pool, copy.sandboxId)).find(item => item.id === copy.stepId);
    if (!step) throw new Error('the handed-over draft no longer exists');
    // The answer was recorded, only its note here was lost: it stays what the accountant decided.
    const answer = recordedAnswer(step, row.decisionClaim);
    if (answer) {
      await save(fresh => decided(fresh, answer, at));
      return false;
    }
    // The person recorded their own draft while it was being handed over: there is nothing to give back.
    const first = row.proposal ? (await stepsOf(db.pool, row.proposal.sandboxId)).find(item => item.id === row.proposal!.stepId) : undefined;
    if (first?.state === 'accepted' || first?.state === 'undone') {
      await save(fresh => ({ ...fresh, decisionClaim: null, updatedAt: at, handoff: { ...fresh.handoff!, returnedAt: at, updatedAt: at } }));
      await closeAccountantCopy(db, row.workspaceId, handoff.toUid, copy);
      return false;
    }
    const person = row.createdBy;
    const open = (await listOpenSandboxes(db.pool, row.workspaceId, person)).map(item => item.id);
    let back: { sandboxId: string; stepId: string } | undefined;
    for (const sandboxId of open) {
      const found = (await stepsOf(db.pool, sandboxId)).find(item => isUnresolved(item) && isBillStepForEvidence(item, evidenceId));
      if (found) { back = { sandboxId, stepId: found.id }; break; }
    }
    if (!back) {
      const kept = open.find(id => id === row.proposal?.sandboxId) ?? open[0];
      const sandboxId = kept ?? (await openSandbox(requestOf(person), row.workspaceId, db)).id;
      const review = await reviewSandbox(requestOf(person), { workspaceId: row.workspaceId, sandboxId }, { kind: 'add', command: step.command, input: step.input }, db);
      const added = review.steps.find(item => isUnresolved(item) && isBillStepForEvidence(item, evidenceId));
      if (!added) throw new Error('the draft could not be given back');
      back = { sandboxId, stepId: added.id };
    }
    const { sandboxId, stepId } = back;
    await save(fresh => ({
      ...fresh, decisionClaim: null, updatedAt: at, handoff: { ...fresh.handoff!, returnedAt: at, updatedAt: at },
      proposal: {
        ...fresh.proposal!, sandboxId, stepId,
        reviewUrl: `/?sandboxId=${encodeURIComponent(sandboxId)}&workspaceId=${encodeURIComponent(fresh.workspaceId)}#sandbox-review`,
      },
    }));
    await notify(db, {
      workspaceId: row.workspaceId, kind: 'draft.ready', onlyUids: [person], title: 'A bill you handed over is back for you to check',
      message: handoff.status === 'revoked' ? 'Nothing is recorded until you accept it.' : 'Nobody decided on it in time. Nothing is recorded until you accept it.', eventKey: `draft:${stepId}`, recordId: sandboxId,
    });
    await closeAccountantCopy(db, row.workspaceId, handoff.toUid, copy);
    return true;
  } catch (error) {
    // The person may have left the books, or have no room for a draft: it is tried again the next day.
    console.error('[agent] could not give a handed-over bill back', evidenceId, error instanceof Error ? error.message : error);
    await save(fresh => fresh).catch(() => { /* the claim runs out on its own */ });
    return false;
  }
}

/** Tidying only: a copy that stays open is refused by `prepareHandoffAction` whatever happens here. */
async function closeAccountantCopy(db: Firestore, workspaceId: string, uid: string, copy: { sandboxId: string; stepId: string }): Promise<void> {
  try {
    const scope = { workspaceId, sandboxId: copy.sandboxId };
    const { revision, steps } = await reviewSandbox(requestOf(uid), scope, { kind: 'review' }, db);
    const open = steps.filter(isUnresolved).map(step => step.id);
    if (!open.includes(copy.stepId)) return;
    // The last one closes the whole draft, so ended hand-overs do not use up the accountant's three drafts.
    await reviewSandbox(requestOf(uid), scope, { kind: 'reject', ...(open.length > 1 ? { stepIds: [copy.stepId] } : {}), revision }, db);
  } catch (error) {
    if (!(error instanceof CommandRefusal)) console.error('[agent] could not close a handed-over copy', error instanceof Error ? error.message : error);
  }
}

/** Daily: hand-overs that ran out, or whose bill could not be given back when they were stopped. */
export async function returnEndedHandoffs(db: Firestore, now = Date.now()): Promise<number> {
  const { rows } = await db.pool.query<{ id: string }>(
    `select e.id from ${db.tableSource('agentEvidence')} e where jsonb_typeof(e.data->'handoff'->'projection') = 'object'
       and coalesce(jsonb_typeof(e.data->'handoff'->'decision'), 'null') = 'null' and e.data->'handoff'->>'returnedAt' is null
       and (e.data->'handoff'->>'status' in ('revoked', 'expired') or e.data->'handoff'->>'expiresAt' <= $1)
     order by e.data->'handoff'->>'expiresAt' desc limit 200`, [new Date(now).toISOString()]);
  let returned = 0;
  for (const { id } of rows) if (await returnEndedHandoffItem(db, id, now)) returned += 1;
  return returned;
}
