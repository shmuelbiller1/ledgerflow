/**
 * C-99: the profile of an entity — the books or one label value (legal name, tax ids, registered
 * address, logo) kept on `workspaces.entityProfiles`. Only the server writes them, checked by
 * src/lib/entityProfiles.ts and with one audit line. Nothing is posted, filed or sent.
 */
import type { Firestore, Transaction } from '../db/firestore';
import { inTransaction } from '../db/inTransaction';
import { workspaceRole } from '../../lib/periodLock';
import { compactEntityProfiles, entityProfilesProblem, entityProfilesRevision, removedEntityProfiles, type EntityProfiles } from '../../lib/entityProfiles';
import { writeServerAuditLog } from './auditLogService';

/** The label keys of a set of profiles (sent or stored). */
function labelKeysOf(profiles: unknown): string[] {
  const labels = profiles && typeof profiles === 'object' ? (profiles as { labels?: unknown }).labels : undefined;
  return labels && typeof labels === 'object' ? Object.keys(labels) : [];
}

export class EntityProfileError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'EntityProfileError';
  }
}

/**
 * Replace the workspace's entity profiles. `revision` is the entityProfilesRevision of the set the caller read: when
 * given and the stored set has changed since, the save is refused with 409 (AI #1 audit of #1277 — a whole-set save
 * without it could undo another person's edit, and a caller sending only `books` would wipe every label profile).
 * Callers that omit it (older API clients) still replace the whole set, as before; the preview says what goes.
 */
export async function setEntityProfiles(db: Firestore, input: { workspaceId: string; uid: string; email?: string; profiles: unknown; revision?: string }, tx?: Transaction) {
  // a first check without the stored keys refuses a malformed request before any read; keys already stored are
  // tolerated by the check inside the transaction (nit 4), so this one only rejects what that one would too
  const shapeProblem = entityProfilesProblem(input.profiles, { storedKeys: labelKeysOf(input.profiles) });
  if (shapeProblem) throw new EntityProfileError(400, shapeProblem);
  const profiles: EntityProfiles = compactEntityProfiles(input.profiles);
  // FLO-15: inside a command (a drafted step, or its replay at accept) the write joins that transaction
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new EntityProfileError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new EntityProfileError(403, 'Only owners and accountants keep the entity profiles');
    const problem = entityProfilesProblem(input.profiles, { storedKeys: labelKeysOf(workspace.entityProfiles) });
    if (problem) throw new EntityProfileError(400, problem);
    if (input.revision !== undefined && input.revision !== entityProfilesRevision(workspace.entityProfiles || {})) {
      throw new EntityProfileError(409, 'The entity profiles changed since you read them. Reload them and save again.');
    }
    const removed = removedEntityProfiles(workspace.entityProfiles || {}, profiles);
    t.update(ref, { entityProfiles: profiles, updatedAt: new Date().toISOString() });
    const targets = Object.keys(profiles.labels || {}).length + (profiles.books ? 1 : 0);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ENTITY_PROFILES_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: `Entity profiles: ${targets} kept${removed.length ? `, ${removed.length} removed (${removed.slice(0, 5).join(', ')}${removed.length > 5 ? ', …' : ''})` : ''}` },
    }, { db, tx: t });
    return { profiles, revision: entityProfilesRevision(profiles) };
  });
}
