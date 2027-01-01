import type { Firestore, Transaction } from '../db/firestore';
import { isWorkspaceMember, workspaceRole } from '../../areas/platform/domain/workspaceMembership';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceRoster';

/** The creator and every explicit co-owner; a stale role key beside `members` is not an owner. */
export function countWorkspaceOwners(workspaceData: { uid?: string; members?: unknown; roles?: Record<string, unknown>; admins?: unknown }): { count: number; ownerUids: string[] } {
  const ownerUids = workspaceMemberIds(workspaceData).filter(uid => workspaceRole(workspaceData, uid) === 'owner');
  return { count: ownerUids.length, ownerUids };
}

export type WorkspaceRecord = {
  id: string;
  ref: ReturnType<ReturnType<Firestore['collection']>['doc']>;
  data: () => Record<string, unknown>;
};

type WorkspaceQuery = {
  get(): Promise<{ docs: Array<{ id: string; ref: WorkspaceRecord['ref']; data(): Record<string, unknown> | undefined }> }>;
};

async function readWorkspaces(db: Firestore, query: WorkspaceQuery, t?: Transaction): Promise<Awaited<ReturnType<WorkspaceQuery['get']>>> {
  return t ? t.get(query as never) as never : query.get();
}

/**
 * Find the rows which can name a person under the canonical membership rule. The indexed creator
 * and member queries are the common path; the nested role/admin queries cover legacy rows and
 * explicit additional owners. A dotted uid cannot be represented as a dotted field path, so that
 * unusual case reads the two maps and applies the same in-memory predicate instead of guessing.
 */
export async function workspacesForPerson(db: Firestore, uid: string, t?: Transaction): Promise<WorkspaceRecord[]> {
  if (!uid) return [];
  const collection = db.collection('workspaces');
  const dotted = uid.includes('.');
  const queries: WorkspaceQuery[] = [
    collection.where('uid', '==', uid) as unknown as WorkspaceQuery,
    collection.where('members', 'array-contains', uid) as unknown as WorkspaceQuery,
    (dotted
      ? collection.where('roles', '!=', null)
      : collection.where(`roles.${uid}`, '>=', '')) as unknown as WorkspaceQuery,
    (dotted
      ? collection.where('admins', '!=', null)
      : collection.where(`admins.${uid}`, '==', true)) as unknown as WorkspaceQuery,
  ];
  const snaps = await Promise.all(queries.map(query => readWorkspaces(db, query, t)));
  const byId = new Map<string, WorkspaceRecord>();
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      if (!isWorkspaceMember(data, uid)) continue;
      byId.set(doc.id, { id: doc.id, ref: doc.ref, data: () => doc.data() || {} } as WorkspaceRecord);
    }
  }
  return [...byId.values()];
}
