/**
 * P2-7, #1470 E10: what the drafts page needs to hand an outside app's bills to an accountant and to follow them:
 * for an owner the bills that still wait and who may decide them, for both sides what was handed over and what became of it.
 * The amounts are those of the draft itself, so a person's own correction is what the accountant's row shows.
 */
import type { Firestore } from '../db/firestore';
import { isWorkspaceMemberData } from '../db/firestore';
import { isUnresolved, stepsOf, type StoredStep } from '../db/pg/sandboxReviewStore';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';
import { AGENT_GRANTS_COLLECTION, AgentGrantRefused, assertAgentGrantUsable, type AgentGrantRecord } from '../auth/agentGrant';
import { billFieldsOf } from '../../lib/sandboxReviewContract';
import type { HandoffBill, HandoffDesk } from '../../lib/agentPartnerContract';
import { evidenceForWorkspace, listAccountantHandoffs, type HandoffEvidenceRecord } from './agentHandoff';

const SHOWN = 20;

/** Still with the person it was handed to: not taken back, not run out. */
const withReviewer = (row: HandoffEvidenceRecord, now: number): boolean =>
  row.handoff?.status === 'active' && Date.parse(row.handoff.expiresAt) > now;

function billOf(row: HandoffEvidenceRecord, app: string, step?: StoredStep): HandoffBill {
  // the draft as it stands; without one, what the app handed in
  const { vendorName, number, date, amountCents, currency } = (step && billFieldsOf(step.input)) || { ...row, number: row.invoiceNumber };
  return { evidenceId: row.id, app, vendorName, ...(number ? { number } : {}), date, amountCents, currency: currency || row.currency };
}

export async function handoffDesk(db: Firestore, workspaceId: string, user: { uid: string }, now = Date.now()): Promise<HandoffDesk> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, workspaceId)) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  const owner = roleInWorkspace(workspace, user.uid) === 'owner';
  const views = (await listAccountantHandoffs(db, workspaceId, user, now)).slice(0, SHOWN);
  if (!owner && !views.length) return { handoffs: [], waiting: [], reviewers: [] };

  const rows = await evidenceForWorkspace(db, workspaceId);
  const byId = new Map(rows.map(row => [row.id, row]));
  const drafts = new Map<string, Promise<StoredStep[]>>();
  const stepIn = async (at: { sandboxId: string; stepId: string } | null | undefined) => {
    if (!at) return undefined;
    if (!drafts.has(at.sandboxId)) drafts.set(at.sandboxId, stepsOf(db.pool, at.sandboxId));
    return (await drafts.get(at.sandboxId)!).find(step => step.id === at.stepId);
  };
  const grants = new Map<string, Promise<AgentGrantRecord | undefined>>();
  const grantOf = (id: string) => {
    if (!grants.has(id)) grants.set(id, db.collection(AGENT_GRANTS_COLLECTION).doc(id).get().then(doc => doc.data() as AgentGrantRecord | undefined));
    return grants.get(id)!;
  };
  const usable = (grant: AgentGrantRecord) => assertAgentGrantUsable(db, { grantId: grant.id, workspaceId, personId: grant.personId, tokenVersion: grant.tokenVersion, now })
    .then(() => true, error => { if (error instanceof AgentGrantRefused) return false; throw error; });

  const emails = new Map<string, Promise<string>>();
  const emailOf = (uid: string) => {
    if (!emails.has(uid)) emails.set(uid, db.collection('users').doc(uid).get().then(doc => String(doc.data()?.email ?? '')));
    return emails.get(uid)!;
  };

  const handoffs: HandoffDesk['handoffs'] = [];
  for (const view of views) {
    const bills: HandoffDesk['handoffs'][number]['bills'] = [];
    for (const item of view.items) {
      const row = byId.get(item.evidenceId);
      // One hand-over can hold bills that were decided and bills that still wait; what ran out is back among the waiting ones.
      if (!row?.handoff || (item.decisionStatus === 'pending' && !withReviewer(row, now))) continue;
      bills.push({ ...billOf(row, (await grantOf(row.grantId))?.clientName ?? '', await stepIn(row.handoff.projection)), decision: item.decisionStatus });
    }
    if (!bills.length) continue;
    handoffs.push({
      id: view.id, expiresAt: view.expiresAt, forMe: view.toUid === user.uid,
      otherPerson: await emailOf(view.toUid === user.uid ? view.fromUid : view.toUid), sandboxId: view.items[0].projectionSandboxId, bills,
    });
  }
  if (!owner) return { handoffs, waiting: [], reviewers: [] };

  const waiting: HandoffBill[] = [];
  for (const row of rows) {
    if (row.status !== 'proposed' || !row.proposal || row.handoff?.decision || withReviewer(row, now)) continue;
    const step = await stepIn(row.proposal);
    if (!step || !isUnresolved(step)) continue;
    const grant = await grantOf(row.grantId);
    if (grant && await usable(grant)) waiting.push(billOf(row, grant.clientName, step));
  }
  waiting.sort((a, b) => Number(a.date > b.date) - Number(a.date < b.date));
  const members = workspaceMemberIds(workspace)
    .filter(uid => uid !== user.uid && ['accountant', 'owner'].includes(roleInWorkspace(workspace, uid)));
  const reviewers = await Promise.all(members.map(async uid => ({ uid, email: await emailOf(uid) })));
  return { handoffs, waiting, reviewers: reviewers.sort((a, b) => a.email.localeCompare(b.email)) };
}
