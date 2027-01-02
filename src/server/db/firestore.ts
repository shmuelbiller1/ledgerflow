// Server database entry point. The data now lives in Supabase Postgres; getDb() returns the
// Firestore-compatible layer in ./pgFirestore.ts, so routes keep their firebase-admin-style code.
import { Firestore, FirestoreError, type DocumentData } from './pgFirestore';
import { assertPostingOpen, type PostingWorlds } from '../../lib/periodLock';
import { isWorkspaceMember as isStoredWorkspaceMember } from '../../areas/platform/domain/workspaceMembership';
import { apiKeyWorkspaceMatches, carriesPlatformAdminClaim, refreshDirectoryAdminAuthority, type DirectoryAdminUser } from '../../areas/platform/server/platformAdminDirectory';
import { activeEffectsContext, guardEffectsDb } from '../../areas/platform/server/authz/effects';

export {
  AggregateQuery, CollectionReference, DocumentReference, DocumentSnapshot, FieldPath, FieldValue,
  Firestore, FirestoreError, Query, QueryDocumentSnapshot, QuerySnapshot, Timestamp, Transaction, WriteBatch,
} from './pgFirestore';
export type { DocumentData, SetOptions, WhereFilterOp, WriteResult } from './pgFirestore';

let defaultDb: Firestore | null = null;

/** A sandbox id here is a server-authorized scope, not an HTTP request parameter. */
export const getDb = (scope?: { sandboxId: string }): Firestore => {
  const active = activeEffectsContext();
  if (active && !scope) return guardEffectsDb(active.db);
  if (!defaultDb) defaultDb = new Firestore();
  const db = scope ? defaultDb.forSandbox(scope.sandboxId) : defaultDb;
  // Inside a route door that declares effects, every table read and write is checked against them.
  return guardEffectsDb(db);
};

/** Cross-workspace reads and scheduled senders must not treat a draft as the real books. */
export function requireLiveDb(db: Firestore, operation: string): void {
  if (db.sandboxId) throw new FirestoreError(3, `${operation} requires the live database`);
}

/** Checks an active sandbox's binding; callers must separately check current live membership. */
export async function sandboxBelongsTo(db: Firestore, workspaceId: string, personId: string): Promise<boolean> {
  const sandboxId = db.sandboxId;
  if (!sandboxId) return false;
  try {
    const [row] = await db.readRows<{ owned: boolean }>(
      `select exists(select 1 from sandbox.sandboxes where id = $1 and workspace_id = $2 and person_id = $3) as owned`,
      [sandboxId, workspaceId, personId],
    );
    return row?.owned === true;
  } catch (err) {
    if (err instanceof FirestoreError && err.code === 5) return false; // missing, closed or expired
    throw err;
  }
}

export function isWorkspaceMemberData(
  data: DocumentData | null | undefined,
  user: DirectoryAdminUser & { developerWorkspaceId?: string },
  workspaceId?: string
): boolean {
  if (!data) return false;
  if (workspaceId && !apiKeyWorkspaceMatches(user, workspaceId)) {
    return false;
  }
  // A platform-admin directory row is not workspace membership. Workspace access comes only
  // from the workspace row (creator, members, legacy roles, explicit additional owner).
  return isStoredWorkspaceMember(data, user.uid);
}

export async function validateWorkspaceMember<T extends { uid: string; admin?: boolean; role?: string; platformAdminDirectoryChecked?: boolean; developerWorkspaceId?: string; usedApiKeyId?: string; assistantSandboxId?: string; agentGrantId?: string }>(
  db: Firestore,
  workspaceId: string,
  user: T,
  options?: { allowPlatformAdmin?: boolean },
) {
  if (!workspaceId) throw new Error('Workspace ID is required.');
  const effectiveUser = await refreshDirectoryAdminAuthority(db, user);
  // Replace the local request projection rather than mutating the object captured by middleware.
  // Every check below, and the returned value for callers that continue the request, uses this
  // complete identity (including API-key and sandbox scope fields).
  user = effectiveUser;
  if (!apiKeyWorkspaceMatches(user, workspaceId)) {
    const scope = user.developerWorkspaceId
      ? `scoped strictly to workspace ${user.developerWorkspaceId}`
      : 'not scoped to this workspace';
    throw new Error(`Unauthorized: API key is ${scope}`);
  }

  const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
  if (!wsDoc.exists) {
    throw new Error('Workspace not found.');
  }
  const data: DocumentData = wsDoc.data() || {};
  if (!isWorkspaceMemberData(data, user, workspaceId)
    && !(options?.allowPlatformAdmin === true && carriesPlatformAdminClaim(user))) {
    throw new Error('Unauthorized: You are not a member of this workspace.');
  }
  return { wsDoc, data, user: effectiveUser };
}

export const assertWorkspaceAccess = validateWorkspaceMember;

/** Throws "Period Locked" when the date is closed for this user (src/lib/periodLock.ts). */
export async function assertPeriodOpen(db: Firestore, workspaceId: string, date: string, uid: string, worlds: PostingWorlds) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid transaction date format: ${date}. Expected YYYY-MM-DD.`);
  }
  const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
  assertPostingOpen(date, wsDoc.data(), uid, worlds);
}

export async function validateWorkspaceAccounts(db: Firestore, workspaceId: string, accountIds: string[]): Promise<Map<string, { id: string; name: string; type: string; category?: string }>> {
  const accountMap = new Map<string, { id: string; name: string; type: string; category?: string }>();
  const validIds = Array.from(new Set(accountIds.filter(Boolean)));
  if (validIds.length === 0) return accountMap;

  const refs = validIds.map(id => db.collection('chartAccounts').doc(id));
  const docs = await db.getAll(...refs);

  for (const accDoc of docs) {
    if (!accDoc.exists) {
      // the caller named an account that does not exist: an input problem, not a server fault
      throw Object.assign(new Error(`Account ${accDoc.id} not found in chart of accounts.`), { status: 400, code: 'ACCOUNT_NOT_FOUND' });
    }
    const accData = accDoc.data() || {};
    if (accData.workspaceId !== workspaceId) {
      throw new Error(`Security Violation: Account ${accDoc.id} (${accData.name || 'unnamed'}) belongs to another workspace (${accData.workspaceId}). Cross-workspace ledger references are forbidden.`);
    }
    accountMap.set(accDoc.id, {
      id: accDoc.id,
      name: accData.name || 'Account',
      type: accData.type || 'asset',
      category: accData.category
    });
  }
  return accountMap;
}
