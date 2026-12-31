import type { PostedDocumentType, DocumentPostInput } from '../../../server/services/documentPostService';
import { BulkRefusal } from '../../../server/services/ledgerBulkCommit';
import { claimOf, decisionProblem } from '../../../lib/expenseClaims';
import { workspaceRole } from '../../../lib/periodLock';

/**
 * #857: a submitted expense claim changes only by its decision. An update must be exactly the approve or
 * reject the claim screens send, by someone decisionProblem allows (owner or accountant, never the
 * submitting accountant); any other edit, and a delete by anyone but the submitter or an owner/accountant,
 * is refused. Run on the read snapshot and again on the in-transaction one.
 */
function assertClaimDecision(
  collection: PostedDocumentType,
  action: DocumentPostInput['action'],
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
  workspace: unknown,
  uid: string,
): void {
  if (collection !== 'bills') return;
  const incomingClaim = claimOf({ metadata: incoming.metadata } as never);
  const existingClaim = existing ? claimOf(existing as never) : undefined;
  const role = workspaceRole(workspace as never, uid);

  // Expense claims are server-authorized workflow records, not ordinary bills with client-owned
  // decision metadata. A create can be a submitted claim or an unsubmitted receipt draft, never an
  // already-decided claim, and the submitter is the signed-in actor.
  if (!existingClaim && incomingClaim) {
    const state = incomingClaim.state;
    const hasDecision = Boolean(incomingClaim.decidedBy || incomingClaim.decidedAt || incomingClaim.reason);
    if (action !== 'create' || !['draft', 'submitted'].includes(state) || incoming.status !== 'draft' || hasDecision ||
        (state === 'submitted' && incomingClaim.submittedBy !== uid) ||
        (state === 'draft' && incomingClaim.createdBy !== undefined && incomingClaim.createdBy !== uid)) {
      throw new BulkRefusal(403, { error: 'A new expense claim must be a draft or submitted by the signed-in person; only an authorized decision can approve or reject it.' });
    }
    return;
  }
  if (!existingClaim || !existing) return;
  const claim = existingClaim;

  // Once a claim has a decision, later ordinary bill edits cannot replace the decision stamp.
  // A receipt draft may be submitted by the person who created it, but never approved at creation.
  if (existingClaim.state !== 'submitted') {
    const next = incomingClaim;
    // A claim nobody approved stays out of the books, whatever else is changed on it: an ordinary edit is not a decision.
    const undecided = existingClaim.state === 'draft' || existingClaim.state === 'rejected';
    if (undecided && action !== 'delete' && incoming.status !== undefined && ![existing.status, existingClaim.state, 'void'].includes(incoming.status)) {
      throw new BulkRefusal(409, { error: existingClaim.state === 'rejected'
        ? 'This expense claim was rejected, so it stays out of the books. Submit a new claim for it.'
        : 'This expense claim is not submitted yet. Say who paid and submit it; an owner or accountant then decides.' });
    }
    if (existingClaim.state === 'draft' && next?.state === 'submitted' && next.submittedBy === uid && incoming.status === 'draft' &&
        !next.decidedBy && !next.decidedAt && !next.reason) {
      if (!(incoming.vendorId ?? existing.vendorId)) throw new BulkRefusal(400, { error: 'Say who paid before you submit this expense claim.' });
      return;
    }
    if (next && next.state !== existingClaim.state) throw new BulkRefusal(409, { error: 'Expense claim decisions must be made through the approval workflow.' });
    if (next && (next.decidedBy !== existingClaim.decidedBy || next.decidedAt !== existingClaim.decidedAt)) {
      throw new BulkRefusal(409, { error: 'The expense claim decision record is server-managed.' });
    }
    if (incoming.metadata && typeof incoming.metadata === 'object') {
      incoming.metadata = { ...(incoming.metadata as Record<string, unknown>), expenseClaim: existingClaim };
    }
    return;
  }

  if (action === 'delete') {
    if (claim.submittedBy === uid || role === 'owner' || role === 'accountant') return;
    throw new BulkRefusal(403, { error: 'Only the person who submitted this expense claim, or an owner or accountant, can delete it.' });
  }
  const next = claimOf({ metadata: incoming.metadata } as never);
  const decided = next && (next.state === 'approved' || next.state === 'rejected') ? next.state : undefined;
  const allowedKeys = new Set(['status', 'metadata', 'updatedAt']);
  if (!next || !decided || incoming.status !== decided || Object.keys(incoming).some(k => !allowedKeys.has(k))) {
    throw new BulkRefusal(409, { error: 'This expense claim is waiting for approval. Approve or reject it; it cannot be edited until then.' });
  }
  const problem = decisionProblem(claim, role, uid);
  if (problem) throw new BulkRefusal(403, { error: problem });
  // the record of the decision is the server's: the stored metadata and claim, with only the outcome, who
  // decided (the caller), when, and the reason; nothing else the caller sent replaces them (Gitar on #908)
  const reason = typeof next.reason === 'string' ? next.reason.trim().slice(0, 500) : '';
  const prior = (existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}) as Record<string, unknown>;
  const stored: Record<string, unknown> = { ...(claim as unknown as Record<string, unknown>) };
  delete stored.decidedBy; delete stored.decidedAt; delete stored.reason;
  incoming.metadata = { ...prior, expenseClaim: { ...stored, state: decided, decidedBy: uid, decidedAt: new Date().toISOString(), ...(reason ? { reason } : {}) } };
}

export { assertClaimDecision };
