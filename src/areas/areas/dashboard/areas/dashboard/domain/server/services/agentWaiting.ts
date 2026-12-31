/**
 * #1470 E17 (docs/PLAN.md §22): however many connected apps there are and however much they send, a person gets at most
 * one notice a day in a set of books about work that waits for them. What came after that day's notice is told the next
 * day, by the daily job, and only when it still waits then.
 */
import type { DocumentData, Firestore } from '../db/firestore';
import { AGENT_GRANTS_COLLECTION, type AgentGrantRecord } from '../auth/agentGrant';
import type { PartnerQuestion } from '../../lib/agentPartnerContract';
import { formatTzDate } from '../../lib/calendarDate';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { listOpenSandboxes, stepsOf } from '../db/pg/sandboxReviewStore';
import { notify } from './notificationService';

type Grant = Pick<AgentGrantRecord, 'id' | 'workspaceId' | 'personId' | 'clientName'>;
export interface WaitingNotice { title: string; message: string; recordId?: string; linkTab?: string }

/** A record of these books, or null: also when it belongs to others. */
export const ownRow = async (db: Firestore, collection: string, rowId: string, workspaceId: string): Promise<DocumentData | null> => {
  const row = (await db.collection(collection).doc(rowId).get()).data();
  return row && row.workspaceId === workspaceId ? row : null;
};

const isWaiting = (line: DocumentData | null) => line !== null && (line.status ?? 'pending') === 'pending' && !line.matchedTransactionId;

/** An open question about a bank line that was dealt with meanwhile needs no answer any more. */
export async function asItStands(db: Firestore, workspaceId: string, rows: readonly PartnerQuestion[]): Promise<Array<{ row: PartnerQuestion; line?: DocumentData }>> {
  return Promise.all(rows.map(async row => {
    if (row.status !== 'open' || !row.bankLineId) return { row };
    const line = await ownRow(db, 'bankLines', row.bankLineId, workspaceId);
    return isWaiting(line) ? { row, line: line! } : { row: { ...row, status: 'not_needed' as const } };
  }));
}

const dayIn = (workspace: Record<string, unknown>, now: number) => formatTzDate(new Date(now), typeof workspace.timezone === 'string' ? workspace.timezone : undefined);

const tell = (db: Firestore, grant: Grant, workspace: Record<string, unknown>, notice: WaitingNotice, now: number) => notify(db, {
  workspaceId: grant.workspaceId, workspace, kind: 'draft.ready', onlyUids: [grant.personId], ...notice,
  eventKey: `waiting:${dayIn(workspace, now)}`,
});

async function keepUntold(db: Firestore, grantId: string, untoldSince: string | null): Promise<void> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (grant && (grant.untoldSince ?? null) !== untoldSince) tx.set(ref, { ...grant, untoldSince }, { merge: false });
  });
}

/** Tell the person now, or remember to do it tomorrow when they were told something today. A notice never fails the work. */
export async function tellWaiting(db: Firestore, grant: Grant, workspace: Record<string, unknown>, notice: WaitingNotice, now = Date.now()): Promise<void> {
  if (await tell(db, grant, workspace, notice, now)) return;
  await keepUntold(db, grant.id, dayIn(workspace, now)).catch(error => console.error('[agent] could not keep a notice for tomorrow', grant.id, error instanceof Error ? error.message : error));
}

async function stillWaits(db: Firestore, grant: AgentGrantRecord): Promise<Pick<WaitingNotice, 'recordId' | 'linkTab'> | null> {
  const sandboxId = grant.openSandboxId;
  if (sandboxId && (await listOpenSandboxes(db.pool, grant.workspaceId, grant.personId)).some(row => row.id === sandboxId)
    && (await stepsOf(db.pool, sandboxId)).some(isUnresolved)) return { recordId: sandboxId };
  if ((await asItStands(db, grant.workspaceId, grant.questions ?? [])).some(({ row }) => row.status === 'open')) return {};
  // a document the app asked the person to look at is on the page of the connections
  return (grant.workRequests ?? []).some(request => request.kind === 'review_evidence' && request.status === 'requested') ? { linkTab: 'settings' } : null;
}

/** The daily job: what arrived after an earlier day's notice, when it still waits. */
export async function tellUntoldWork(db: Firestore, now = Date.now(), workspaceId?: string): Promise<number> {
  const active = db.collection(AGENT_GRANTS_COLLECTION).where('status', '==', 'active');
  let told = 0;
  for (const doc of (await (workspaceId ? active.where('workspaceId', '==', workspaceId) : active).get()).docs) {
    const grant = doc.data() as AgentGrantRecord;
    if (!grant.untoldSince || Date.parse(grant.expiresAt) <= now) continue;
    try {
      const workspace = (await db.collection('workspaces').doc(grant.workspaceId).get()).data();
      if (!workspace || dayIn(workspace, now) <= grant.untoldSince) continue;
      const waits = await stillWaits(db, grant);
      const sent = waits ? await tell(db, grant, workspace, { title: `Work from ${grant.clientName} still waits for you`, message: 'Nothing is recorded until you decide.', ...waits }, now) : 0;
      told += sent;
      // not told (the notice failed, or another one took today's place): it is tried again the next day
      if (sent || !waits) await keepUntold(db, grant.id, null);
    } catch (error) {
      console.error('[agent] could not tell about waiting work', grant.id, error instanceof Error ? error.message : error);
    }
  }
  return told;
}
