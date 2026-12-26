/**
 * What a connected app may do, after it was connected (owner, 25 Dec 2026): the owner changes the boxes in Settings without
 * connecting the app again, and new abilities of LedgerFlow reach an app by how risky they are (`PARTNER_OPERATION_RISK`).
 *
 * Taking something away holds at the app's next request: every request looks at the grant. Something added reaches an app
 * that signed in when its short pass is renewed, at most 15 minutes later; a connection key has it at once.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, grantEffectiveStatus, publicGrantView, refusePartnerWhenOff, requireWorkspaceOwner,
  type AgentGrantRecord,
} from '../auth/agentGrant';
import {
  newOperationsFor, PARTNER_ALWAYS_OPERATIONS, PARTNER_KEY_OPERATIONS, PARTNER_OPERATION_NAMES, PARTNER_OPERATION_RISK, PARTNER_WORK_KINDS, withNeededOperations,
  type PartnerGrantPublic, type PartnerOperation, type PartnerWorkKind,
} from '../../lib/agentPartnerContract';
import { automationStopped } from '../../lib/scheduledWork';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';

const operations = z.array(z.enum(PARTNER_OPERATION_NAMES as [PartnerOperation, ...PartnerOperation[]])).max(PARTNER_OPERATION_NAMES.length);
const work = z.array(z.enum(PARTNER_WORK_KINDS)).max(PARTNER_WORK_KINDS.length);
/** What changes, not the whole list: a page that was open for a while never gives back what was taken away meanwhile. */
export const agentPermissionsRequest = z.object({
  permissions: z.object({
    grantId: z.string().trim().min(1).max(200),
    add: operations.default([]), remove: operations.default([]),
    addWork: work.default([]), removeWork: work.default([]),
    addSafe: z.boolean().optional(),
    /** the new abilities the owner was shown and has decided on */
    seen: operations.default([]),
  }).strict().refine(change => !change.add.some(name => change.remove.includes(name)), 'An ability cannot be added and taken away at once'),
}).strict();
type Change = z.output<typeof agentPermissionsRequest>['permissions'];

const inOrder = (names: Iterable<PartnerOperation>): PartnerOperation[] => { const all = new Set(names); return PARTNER_OPERATION_NAMES.filter(name => all.has(name)); };
const same = (a: readonly string[] | undefined, b: readonly string[] | undefined) => (a ?? []).join() === (b ?? []).join() && Boolean(a) === Boolean(b);

/** The grant with other operations; what hangs on a missing one stops, as when the app is allowed again without it. */
function withOperations(grant: AgentGrantRecord, next: PartnerOperation[], at: string): AgentGrantRecord {
  const { recordAlone, throughApp, ...rest } = grant;
  const records = next.includes('drafts.prepare') && next.includes('drafts.record');
  return {
    ...rest, operations: next, updatedAt: at,
    ...(recordAlone && records ? { recordAlone } : {}), ...(throughApp && records ? { throughApp } : {}),
    schedules: (grant.schedules ?? []).map(schedule => (next.includes('work.request') && (schedule.kind !== 'draft_bill' || next.includes('bills.propose')) ? schedule : { ...schedule, enabled: false, updatedAt: at })),
  };
}

export async function changeAgentPermissions(
  db: Firestore, workspaceId: string, actor: { uid: string; email?: string; signedInLately: boolean }, change: Change, now = Date.now(),
): Promise<PartnerGrantPublic> {
  const workspace = await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(change.grantId);
  const at = new Date(now).toISOString();
  let saved: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    if (grantEffectiveStatus(grant, now) !== 'active') throw new AgentGrantRefused('This connection has ended. Connect the app again.', 409, 'AGENT_GRANT_REVOKED');
    const isKey = grant.oauthFlow === 'connection_key';
    const removed = new Set(change.remove.filter(name => !PARTNER_ALWAYS_OPERATIONS.includes(name)));
    // a bill can only be proposed from details that were handed in
    if (removed.has('evidence.submit')) removed.add('bills.propose');
    const kept = grant.operations.filter(name => !removed.has(name));
    const operationsNow = change.add.length ? withNeededOperations([...kept, ...change.add]) : inOrder([...kept, ...PARTNER_ALWAYS_OPERATIONS]);
    const added = operationsNow.filter(name => !grant.operations.includes(name));
    if (isKey && added.some(name => !PARTNER_KEY_OPERATIONS.includes(name))) {
      throw new AgentGrantRefused('A key can never be allowed to record by itself', 403, 'FORBIDDEN');
    }
    const changed = withOperations(grant, operationsNow, at);
    // the kinds it may prepare are kept while preparing is off, so allowing it again never widens them
    const before: readonly PartnerWorkKind[] = grant.work ?? PARTNER_WORK_KINDS;
    const kinds = PARTNER_WORK_KINDS.filter(kind => (before.includes(kind) || change.addWork.includes(kind)) && !change.removeWork.includes(kind));
    if (!kinds.length) throw new AgentGrantRefused('Leave at least one kind of work', 400, 'INVALID_INPUT');
    const moreWork = kinds.some(kind => !before.includes(kind));
    if (added.length || moreWork || (change.addSafe && !grant.addSafe)) {
      // The app works as the person who connected it: only they can lend it more.
      if (grant.personId !== actor.uid) throw new AgentGrantRefused('Only the person who connected this app can let it do more', 403, 'PERSON_ONLY');
      refusePartnerWhenOff(workspace);
      if (workspace.concurrentUserLimit === 0) throw new AgentGrantRefused('These books are suspended', 403, 'WORKSPACE_FROZEN');
      if (isKey && !actor.signedInLately) throw new AgentGrantRefused('For your security, sign out and sign in again, then try this once more.', 403, 'RECENT_SIGN_IN_REQUIRED');
    }
    const { work: _work, ...withoutWork } = changed;
    const next: AgentGrantRecord = {
      ...withoutWork, ...(kinds.length < PARTNER_WORK_KINDS.length ? { work: kinds } : {}),
      addSafe: change.addSafe ?? grant.addSafe ?? false,
      // everything the owner was shown, and everything the app has, is decided
      seenOperations: inOrder([...PARTNER_OPERATION_NAMES.filter(name => !newOperationsFor(grant).includes(name)), // another owner does not answer for the person who connected it
        ...(grant.personId === actor.uid ? change.seen : []), ...change.add, ...removed]),
    };
    saved = next;
    const taken = grant.operations.filter(name => !operationsNow.includes(name));
    if (!added.length && !taken.length && same(next.work, grant.work) && next.addSafe === (grant.addSafe ?? false) && same(next.seenOperations, grant.seenOperations)) { saved = grant; return; }
    tx.set(ref, next, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_PERMISSIONS_CHANGED', entityType: 'agentGrant', entityId: grant.id,
      details: {
        description: !added.length && !taken.length && kinds.join() !== before.join() ? `Changed which kinds of work "${grant.clientName}" may prepare, to: ${kinds.join(', ')}`
          : !added.length && !taken.length && next.addSafe !== (grant.addSafe ?? false) ? (next.addSafe ? `Safe new abilities of "${grant.clientName}" now switch on by themselves` : `Safe new abilities of "${grant.clientName}" no longer switch on by themselves`)
          : `Changed what "${grant.clientName}" may do${added.length ? `; added: ${added.join(', ')}` : ''}${taken.length ? `; taken away: ${taken.join(', ')}` : ''}`,
        ...(kinds.join() === before.join() ? {} : { workBefore: before, work: kinds }), ...(next.addSafe === (grant.addSafe ?? false) ? {} : { addSafeBefore: grant.addSafe ?? false }),
        clientId: grant.clientId, clientName: grant.clientName, operations: next.operations, added, removed: taken,
        addSafe: next.addSafe,
      },
    }, { db, tx });
  });
  return publicGrantView(saved!, now);
}

/**
 * The daily job: a new safe ability is added where the owner chose that, and written in the history; about any other the
 * owner is told once. Nothing here can add an ability that `asks`.
 */
export async function bringNewAbilities(db: Firestore, now = Date.now(), workspaceId?: string): Promise<{ added: number; told: number }> {
  const active = db.collection(AGENT_GRANTS_COLLECTION).where('status', '==', 'active');
  const result = { added: 0, told: 0 };
  const at = new Date(now).toISOString();
  for (const doc of (await (workspaceId ? active.where('workspaceId', '==', workspaceId) : active).get()).docs) {
    const listed = doc.data() as AgentGrantRecord;
    if (grantEffectiveStatus(listed, now) !== 'active' || !newOperationsFor(listed).length) continue;
    try {
      const workspace = (await db.collection('workspaces').doc(listed.workspaceId).get()).data();
      // stopped or suspended books: nothing moves; the next day looks again
      if (!workspace || automationStopped(workspace) || workspace.concurrentUserLimit === 0) continue;
      const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(doc.id);
      let added: PartnerOperation[] = [], asks: PartnerOperation[] = [], grant = listed;
      await db.runTransaction(async tx => {
        added = []; asks = [];
        const row = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
        if (!row || grantEffectiveStatus(row, now) !== 'active') return;
        grant = row;
        const fresh = newOperationsFor(row);
        added = row.addSafe === true ? fresh.filter(name => PARTNER_OPERATION_RISK[name] === 'safe') : [];
        asks = fresh.filter(name => !added.includes(name) && !(row.toldOperations ?? []).includes(name));
        if (!added.length) return;
        tx.set(ref, withOperations(row, inOrder([...row.operations, ...added]), at), { merge: false });
        await writeServerAuditLog({
          workspaceId: row.workspaceId, uid: row.personId, ...(row.personEmail ? { email: row.personEmail } : {}),
          action: 'AGENT_ABILITY_ADDED', entityType: 'agentGrant', entityId: row.id,
          details: { description: `"${row.clientName}" got a new safe ability by itself, as its owner chose: ${added.join(', ')}`, clientId: row.clientId, clientName: row.clientName, added },
        }, { db, tx });
      });
      result.added += added.length;
      if (!added.length && !asks.length) continue;
      const names = [...added, ...asks];
      const sent = await notify(db, {
        workspaceId: grant.workspaceId, kind: 'draft.ready', onlyUids: [grant.personId], linkTab: 'settings',
        title: asks.length ? `${grant.clientName} can do something new, if you allow it` : `${grant.clientName} can do something new`,
        message: asks.length ? 'It stays off until you choose. Look at the app in Settings, under Developer.' : 'It is safe: it changes nothing in your books. You can turn it off in Settings, under Developer.',
        eventKey: `abilities:${grant.id}:${names.join()}`,
      });
      result.told += sent;
      if (asks.length && sent) await db.runTransaction(async tx => {
        const row = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
        if (row) tx.set(ref, { ...row, toldOperations: inOrder([...(row.toldOperations ?? []), ...asks]) }, { merge: false });
      });
    } catch (error) {
      console.error('[agent] could not bring a new ability', doc.id, error instanceof Error ? error.message : error);
    }
  }
  return result;
}
