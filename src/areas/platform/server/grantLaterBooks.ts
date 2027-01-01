/**
 * #1335 A4 (owner, 27 Dec): free access either covers books the person opens later or it does not, and that answer can be
 * changed afterwards. "Not later" is stored as the list of books the person owns now, so the resolver, the capacity gates
 * and the preview need no second rule.
 */
import { platformGrantActive, type PlatformGrantActor, type PlatformGrantRecord, type PlatformGrantScope } from '../../../lib/entitlements';
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { writeAuditLogStrict } from '../../../server/http/serverKit';
import { aiCreditsMirrorUpdate } from '../../../server/services/platformGrantCredits';
import { activeCoveringGrants, assertPlatformGrantActorAuthority, mirrorForOutcome, ownedWorkspaces, workspaceOwnerUids } from '../../../server/services/platformGrantService';
import { grantFromDoc } from '../../../server/services/platformGrantRecords';
import { deriveScopedOperationKey, executeIdempotent, requestPayloadHash } from '../../../server/utils/idempotency';

const refused = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const OWNS_NOTHING = 'This person owns no workspace yet. Let the grant cover workspaces opened later as well';

/** The scope a new grant is stored with: everything the person owns, now and later, or only what they own today. */
export async function grantScopeFor(
  db: Firestore, uid: string, asked: { scope: PlatformGrantScope; workspaceIds?: string[]; laterBooks?: boolean },
): Promise<{ scope: PlatformGrantScope; workspaceIds?: string[] }> {
  if (asked.scope === 'selected_workspaces') return { scope: asked.scope, workspaceIds: asked.workspaceIds };
  if (asked.laterBooks !== false) return { scope: asked.scope };
  const workspaceIds = (await ownedWorkspaces(db, uid)).map(workspace => workspace.id).sort((a, b) => a.localeCompare(b));
  if (!workspaceIds.length) throw refused(409, OWNS_NOTHING);
  return { scope: 'selected_workspaces', workspaceIds };
}

/**
 * Turn "also books opened later" on or off for a grant that runs. On covers everything the person owns, books left out
 * before included; off keeps what is covered at this moment and adds nothing after it.
 */
export async function setGrantLaterBooks(
  db: Firestore, actor: PlatformGrantActor, grantId: string, laterBooks: boolean, reason: string, operationId?: string,
): Promise<PlatformGrantRecord> {
  const now = new Date();
  const change = async (t: Transaction): Promise<PlatformGrantRecord> => {
    await assertPlatformGrantActorAuthority(db, actor, t);
    const ref = db.collection('platformGrants').doc(grantId);
    const snap = await t.get(ref);
    if (!snap.exists) throw refused(404, 'No such access grant');
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (!platformGrantActive(grant, now)) throw refused(409, 'This grant has ended');
    if (laterBooks === (grant.scope === 'all_owned_workspaces')) return grant;

    const owned = await ownedWorkspaces(db, grant.uid, t);
    if (!laterBooks && !owned.length) throw refused(409, OWNS_NOTHING);
    const nowIso = now.toISOString();
    const { workspaceIds: covered = [], ...rest } = grant;
    const after: PlatformGrantRecord = laterBooks
      ? { ...rest, scope: 'all_owned_workspaces' }
      : { ...rest, scope: 'selected_workspaces', workspaceIds: owned.map(workspace => workspace.id).sort((a, b) => a.localeCompare(b)) };
    // turning it off changes no book: only the ones that were left out before are new
    const added = laterBooks ? owned.filter(workspace => !covered.includes(workspace.id)) : [];
    const rows = await Promise.all(added.map(async workspace => {
      const before = (await t.get(workspace.ref)).data();
      const others = before ? await activeCoveringGrants(db, workspaceOwnerUids(before), workspace.id, now, t) : [];
      return { workspace, before, others };
    }));

    t.update(ref, { scope: after.scope, workspaceIds: after.workspaceIds ?? null, updatedAt: nowIso });
    const said = `Grant ${grantId} for ${grant.email || grant.uid} ${laterBooks ? 'now covers' : 'no longer covers'} workspaces opened later: ${reason}`;
    for (const { workspace, before, others } of rows) {
      if (!before) continue;
      const covering = [...others.filter(other => other.id !== grantId), after];
      const update = { ...mirrorForOutcome(before, covering, null, nowIso), ...aiCreditsMirrorUpdate(before, covering, now, grant.aiCredits !== undefined) };
      // access no grant ever gave outlives this one, as when a grant is made
      if (before.bypassBilling === true && !before.bypassBillingGrantId && before.legacyBypassBilling !== true) Object.assign(update, { legacyBypassBilling: true });
      t.update(workspace.ref, update);
      await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_SCOPE_CHANGED', said, workspace.id, before, { ...before, ...update }, t);
    }
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_SCOPE_CHANGED', said, 'system',
      { scope: grant.scope, workspaceIds: grant.workspaceIds ?? null }, { scope: after.scope, workspaceIds: after.workspaceIds ?? null }, t);
    return after;
  };
  const operation = operationId?.trim();
  if (!operation) return db.runTransaction(change);
  return executeIdempotent(deriveScopedOperationKey('system', 'PLATFORM_GRANT_SCOPE', operation), {
    actor: actor.uid, workspaceId: 'system', operationType: 'PLATFORM_GRANT_SCOPE', db, payloadHash: requestPayloadHash({ grantId, laterBooks, reason }),
    shouldReplay: async t => { await assertPlatformGrantActorAuthority(db, actor, t); return true; },
  }, change);
}
