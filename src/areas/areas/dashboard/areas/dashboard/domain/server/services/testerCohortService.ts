/**
 * #1335 E7: tester cohort lifecycle view — purpose, grant start/end, live vs isolated environment
 * label, feedback capture and a bounded, confirmed test-environment reset.
 *
 * The reset NEVER touches a live workspace or billing facts. It requires an explicit isolated
 * test marker on the workspace (`environment` is `sandbox` or `demo` AND `isTestEnvironment` is
 * true), the tester must own it, and it must have no Stripe subscription. Audit rows, the
 * workspace row and all billing fields are preserved.
 */
import { isWaitingGrantId } from './waitingGrants';
import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { platformGrantActive } from '../../lib/entitlements';
import { maskCardNumbers } from '../../lib/cardNumberMask';
import { listPlatformGrants, ownedWorkspaces, workspaceOwnerUids } from './platformGrantService';
import { writeServerAuditLog } from './auditLogService';

export const RESETTABLE_COLLECTIONS = [
  'customers', 'vendors', 'transactions', 'invoices', 'bills', 'payments', 'creditNotes', 'estimates',
  'projects', 'inventory', 'bankLines', 'reconciliations', 'journalEntries', 'supportTickets', 'supportMessages',
] as const;
export const RESET_CONFIRMATION = 'RESET TEST ENVIRONMENT';
const RESET_ROW_CAP = 2000;

const ID_SHAPE = /^[A-Za-z0-9_.:-]{1,200}$/;
function httpError(status: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

export interface ResetEligibility {
  eligible: boolean;
  reason: string | null;
  liveAccount: boolean;
}

/** Pure eligibility rule for a tester environment reset (also used by the UI label). */
export function testerResetEligibility(wsData: Record<string, unknown> | null | undefined): ResetEligibility {
  if (!wsData || typeof wsData !== 'object') return { eligible: false, reason: 'Workspace not found', liveAccount: false };
  const status = String(wsData.subscriptionStatus || '').toLowerCase();
  const liveAccount = Boolean(wsData.stripeSubscriptionId)
    || ['active', 'trialing', 'past_due', 'unpaid', 'paused'].includes(status)
    || Boolean(wsData.subscriptionPlan && String(wsData.subscriptionPlan) !== 'free');
  if (liveAccount) {
    return { eligible: false, reason: 'This workspace has live billing facts or a paid subscription; its books are never reset.', liveAccount: true };
  }
  const env = String(wsData.environment || '').toLowerCase();
  if (!(env === 'sandbox' || env === 'demo') || wsData.isTestEnvironment !== true) {
    return { eligible: false, reason: 'This workspace is not marked as an isolated test environment; real books cannot be reset.', liveAccount: false };
  }
  return { eligible: true, reason: null, liveAccount: false };
}

export interface TesterCohortRow {
  uid: string;
  email: string;
  grant: {
    id: string; kind: 'tester'; purpose: string | null; reason: string; scope: string;
    grantedAt: string; expiresAt: string | null; grantedBy: string;
  };
  lifecycle: 'active' | 'ending_soon' | 'ended' | 'revoked';
  liveAccount: boolean;
  workspaces: Array<{
    id: string; name: string; environment: string | null;
    liveAccount: boolean; resetEligible: boolean; resetBlockedReason: string | null;
  }>;
  feedback: Array<{ id: string; outcome: string; message: string; followUpOptIn: boolean; createdAt: string; workspaceId: string | null }>;
}

/** One row per tester grant (newest first), with stored workspaces and feedback. Bounded. */
export async function listTesterCohort(db: Firestore, now = new Date()): Promise<TesterCohortRow[]> {
  const grants = (await listPlatformGrants(db)).filter(g => g.kind === 'tester' && !isWaitingGrantId(g.id)).slice(0, 100);
  const rows: TesterCohortRow[] = [];
  for (const g of grants) {
    const active = platformGrantActive(g, now);
    const endsAt = g.expiresAt ? Date.parse(g.expiresAt) : null;
    const lifecycle: TesterCohortRow['lifecycle'] = g.status === 'revoked' ? 'revoked'
      : !active ? 'ended'
      : endsAt !== null && endsAt - now.getTime() <= 7 * 86_400_000 ? 'ending_soon' : 'active';
    const owned = await ownedWorkspaces(db, g.uid);
    const workspaces = owned.slice(0, 50).map(w => {
      const data = w.data() || {};
      const check = testerResetEligibility(data);
      return {
        id: w.id,
        name: String(data.name || w.id),
        environment: typeof data.environment === 'string' ? data.environment : null,
        liveAccount: check.liveAccount,
        resetEligible: check.eligible && workspaceOwnerUids(data).includes(g.uid) && check.liveAccount === false,
        resetBlockedReason: check.reason,
      };
    });
    let feedback: TesterCohortRow['feedback'];
    try {
      const snap = await db.collection('testerFeedback').where('uid', '==', g.uid).orderBy('createdAt', 'desc').limit(20).get();
      feedback = snap.docs.map(d => d.data() as Record<string, unknown>).map(d => ({
        id: String(d.id), outcome: String(d.outcome || ''), message: String(d.message || ''),
        followUpOptIn: d.followUpOptIn === true, createdAt: String(d.createdAt || ''),
        workspaceId: typeof d.workspaceId === 'string' ? d.workspaceId : null,
      })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch { feedback = []; }
    rows.push({
      uid: g.uid,
      email: g.email || '',
      grant: {
        id: g.id, kind: 'tester', purpose: g.purpose ?? null, reason: g.reason, scope: g.scope,
        grantedAt: g.grantedAt, expiresAt: g.expiresAt ?? null, grantedBy: g.grantedBy?.email || '',
      },
      lifecycle,
      liveAccount: workspaces.some(w => w.liveAccount),
      workspaces,
      feedback,
    });
  }
  return rows;
}

export interface TesterFeedbackRecord {
  id: string; uid: string; workspaceId: string | null; outcome: 'positive' | 'neutral' | 'issue';
  message: string; followUpOptIn: boolean; createdBy: { uid: string; email: string }; createdAt: string;
}

/** Capture feedback about a tester (or by a tester). The person must have a tester grant. */
export async function addTesterFeedback(
  db: Firestore, actor: { uid: string; email: string },
  input: { uid: string; outcome: string; message: string; workspaceId?: string; followUpOptIn?: boolean },
): Promise<TesterFeedbackRecord> {
  if (!ID_SHAPE.test(String(input.uid || ''))) throw httpError(400, 'Invalid user id');
  if (!['positive', 'neutral', 'issue'].includes(input.outcome)) throw httpError(400, 'Outcome must be positive, neutral or issue');
  const message = maskCardNumbers(String(input.message || '').trim());
  if (!message) throw httpError(400, 'Write the feedback first');
  if (message.length > 2000) throw httpError(400, 'Feedback can be at most 2000 characters');
  const grants = await db.collection('platformGrants').where('uid', '==', input.uid).where('kind', '==', 'tester').limit(1).get();
  if (grants.empty) {
    throw httpError(404, 'This person is not in the tester cohort');
  }
  let workspaceId: string | null = null;
  if (input.workspaceId) {
    if (!ID_SHAPE.test(input.workspaceId)) throw httpError(400, 'Invalid workspace id');
    const ws = await db.collection('workspaces').doc(input.workspaceId).get();
    if (!ws.exists) throw httpError(404, 'Workspace not found');
    if (!workspaceOwnerUids(ws.data() || {}).includes(input.uid)) throw httpError(403, 'This tester does not own that workspace');
    workspaceId = input.workspaceId;
  }
  const id = `tf_${crypto.randomUUID()}`;
  const record: TesterFeedbackRecord = {
    id, uid: input.uid, workspaceId, outcome: input.outcome as TesterFeedbackRecord['outcome'],
    message, followUpOptIn: input.followUpOptIn === true,
    createdBy: { uid: actor.uid, email: actor.email }, createdAt: new Date().toISOString(),
  };
  await db.collection('testerFeedback').doc(id).set(record);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'TESTER_FEEDBACK_RECORDED', entityType: 'testerFeedback', entityId: id,
    details: { description: `Recorded tester feedback (${record.outcome}) for ${input.uid}`, feedbackId: id, uid: input.uid, outcome: record.outcome },
  }, { db });
  return record;
}

export interface ResetPreview {
  eligible: boolean;
  blockedReason: string | null;
  liveAccount: boolean;
  counts: Record<string, number>;
  totalRows: number;
  tooLarge: boolean;
}

async function loadWorkspaceForReset(db: Firestore, uid: string, workspaceId: string): Promise<{ data: Record<string, unknown>; eligibility: ResetEligibility }> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  if (!snap.exists) throw httpError(404, 'Workspace not found');
  const data = snap.data() || {};
  if (!workspaceOwnerUids(data).includes(uid)) throw httpError(403, 'This workspace is not owned by that tester');
  return { data, eligibility: testerResetEligibility(data) };
}

/** Preview exactly which test-environment rows a reset would remove (no writes). */
export async function previewTesterEnvironmentReset(db: Firestore, uid: string, workspaceId: string): Promise<ResetPreview> {
  if (!ID_SHAPE.test(uid) || !ID_SHAPE.test(workspaceId)) throw httpError(400, 'Invalid user or workspace id');
  const { eligibility } = await loadWorkspaceForReset(db, uid, workspaceId);
  const counts: Record<string, number> = {};
  let totalRows = 0;
  let tooLarge = false;
  for (const name of RESETTABLE_COLLECTIONS) {
    const snap = await db.collection(name).where('workspaceId', '==', workspaceId).limit(RESET_ROW_CAP).get();
    counts[name] = snap.docs.length;
    totalRows += snap.docs.length;
    if (snap.docs.length >= RESET_ROW_CAP) tooLarge = true;
  }
  return {
    eligible: eligibility.eligible && !tooLarge,
    blockedReason: eligibility.reason || (tooLarge ? `More than ${RESET_ROW_CAP} rows in one collection; reset is bounded and refuses silently deleting a large book.` : null),
    liveAccount: eligibility.liveAccount,
    counts, totalRows, tooLarge,
  };
}

/** Confirmed reset of an isolated tester environment. Refuses live books and billing facts. */
export async function resetTesterEnvironment(
  db: Firestore, actor: { uid: string; email: string },
  input: { uid: string; workspaceId: string; reason: string; confirmation: string },
): Promise<{ resetId: string; status: 'completed' | 'partial'; deleted: Record<string, number>; totalDeleted: number; failures: string[] }> {
  if (input.confirmation !== RESET_CONFIRMATION) {
    throw httpError(400, `Type "${RESET_CONFIRMATION}" to confirm the reset`);
  }
  const reason = String(input.reason || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  const preview = await previewTesterEnvironmentReset(db, input.uid, input.workspaceId);
  if (!preview.eligible) throw httpError(409, preview.blockedReason || 'This workspace cannot be reset', 'RESET_REFUSED');

  const deleted: Record<string, number> = {};
  const failures: string[] = [];
  let totalDeleted = 0;
  for (const name of RESETTABLE_COLLECTIONS) {
    deleted[name] = 0;
    try {
      const snap = await db.collection(name).where('workspaceId', '==', input.workspaceId).limit(RESET_ROW_CAP).get();
      for (const doc of snap.docs) {
        try {
          await db.collection(name).doc(doc.id).delete();
          deleted[name] += 1;
          totalDeleted += 1;
        } catch {
          failures.push(`${name}:${doc.id}`);
        }
      }
    } catch {
      failures.push(name);
    }
  }
  const resetId = `tr_${crypto.randomUUID()}`;
  const status: 'completed' | 'partial' = failures.length ? 'partial' : 'completed';
  await db.collection('testerEnvironmentResets').doc(resetId).set({
    id: resetId, uid: input.uid, workspaceId: input.workspaceId, reason, status,
    deleted, totalDeleted, failures: failures.slice(0, 20),
    resetBy: { uid: actor.uid, email: actor.email }, createdAt: new Date().toISOString(),
  });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: actor.uid, email: actor.email,
    action: 'TESTER_ENVIRONMENT_RESET', entityType: 'workspace', entityId: input.workspaceId,
    details: {
      description: `Reset isolated tester environment for ${input.uid}: ${reason}`,
      resetId, testerUid: input.uid, status, totalDeleted, deleted,
    },
  }, { db });
  return { resetId, status, deleted, totalDeleted, failures };
}
