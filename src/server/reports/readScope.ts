import type { RequestUser } from '../auth/requestUser';
import { sandboxBelongsTo, validateWorkspaceMember, type Firestore } from '../db/firestore';

export type ReportWorkspaceAccess = Omit<Awaited<ReturnType<typeof validateWorkspaceMember>>, 'user'> & { user?: RequestUser };

/** Routers receive their books from trusted server code, never from a request header, query or body. */
export function reportReadScope(live: Firestore, db: Firestore) {
  if (live.sandboxId) throw new Error('Report authorization needs the real books');

  return {
    db,
    async authorize(workspaceId: string, user: RequestUser): Promise<ReportWorkspaceAccess> {
      if (!db.sandboxId) return validateWorkspaceMember(live, workspaceId, user);
      if (!user?.uid || user.developerWorkspaceId || !(await sandboxBelongsTo(db, workspaceId, user.uid))) {
        throw new Error('FORBIDDEN');
      }
      let currentUser: RequestUser;
      try {
        // Report settings are overlaid; membership is not. A pending role change grants nothing.
        currentUser = (await validateWorkspaceMember(live, workspaceId, user)).user;
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Unauthorized:')) throw new Error('FORBIDDEN', { cause: err });
        throw err;
      }
      const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
      if (!wsDoc.exists) throw new Error('NOT_FOUND: Workspace not found.');
      return { wsDoc, data: wsDoc.data() || {}, user: currentUser };
    },
  };
}

/**
 * True only when workspace lookup explicitly reported a missing workspace, not an unrelated "not found" error
 * (such as an item, account, relation, or function lookup failing during report computation).
 */
export function isWorkspaceNotFoundError(msg: string): boolean {
  return /(?:^|[\s:])NOT_FOUND(?:$|[\s:])/.test(msg) || /^workspace not found\.?$/i.test(msg.trim());
}

export type ReportReadScope = ReturnType<typeof reportReadScope>;
