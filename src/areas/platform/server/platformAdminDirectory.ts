import type { Firestore, Transaction } from '../../../server/db/firestore';

/**
 * The platform-admin directory is the authority for both the admins index and the users profile.
 * Keep this leaf module free of auth/server imports: supabaseAuth and supportRolesService both use it.
 */
export async function isDirectoryPlatformAdmin(db: Firestore, uid: string): Promise<boolean> {
  // One round trip in production. The collection fallback keeps the small in-memory test adapter useful.
  if (typeof db.pool?.query === 'function' && typeof db.tableSource === 'function') {
    const result = await db.pool.query<{ admin: boolean }>(
      `select (
         exists (select 1 from ${db.tableSource('admins')}
           where id = $1 and coalesce((data->>'isAdmin')::boolean, false))
         or exists (select 1 from ${db.tableSource('users')}
           where id = $1 and data->>'role' = 'admin')
       ) as admin`,
      [uid],
    );
    return result.rows[0]?.admin === true;
  }
  const [adminDoc, profileDoc] = await Promise.all([
    db.collection('admins').doc(uid).get(),
    db.collection('users').doc(uid).get(),
  ]);
  return (adminDoc.exists && adminDoc.data()?.isAdmin === true)
    || (profileDoc.exists && profileDoc.data()?.role === 'admin');
}

export interface DirectoryAdminUser {
  uid: string;
  admin?: boolean;
  role?: string;
  /** Set by token verification for every external bearer token, including a failed directory read. */
  platformAdminDirectoryChecked?: boolean;
  /** API keys never receive the person's platform-admin override, even when their owner is an admin. */
  developerWorkspaceId?: string;
  usedApiKeyId?: string;
  assistantSandboxId?: string;
  agentGrantId?: string;
}

export function isApiKeyIdentity(user: object): boolean {
  // Empty markers are still caller-supplied credential state, not proof of a person identity.
  // Treat them as an incomplete key and fail closed instead of silently dropping the restriction.
  // `object` also accepts the decoded bearer-token type, which does not declare key markers.
  const key = user as Partial<DirectoryAdminUser>;
  return key.developerWorkspaceId !== undefined || key.usedApiKeyId !== undefined;
}

/**
 * The small authority projection used by command services. It deliberately excludes profile,
 * session and token metadata; the fields retained here are exactly those consulted by the
 * directory override and API-key/sandbox scope checks.
 */
export function directoryAuthorityOf<T extends DirectoryAdminUser & { email?: string }>(user: T): DirectoryAdminUser & { email?: string } {
  const projected: DirectoryAdminUser & { email?: string } = { uid: user.uid };
  for (const key of ['admin', 'role', 'platformAdminDirectoryChecked', 'developerWorkspaceId', 'usedApiKeyId', 'assistantSandboxId', 'agentGrantId'] as const) {
    if (user[key] !== undefined) projected[key] = user[key] as never;
  }
  // Audit rows use the email when it is present; it is not an authority input.
  if (user.email !== undefined) projected.email = user.email;
  return projected;
}

/** A key may act only in its own workspace; an incomplete key identity fails closed. */
export function apiKeyWorkspaceMatches(user: Pick<DirectoryAdminUser, 'developerWorkspaceId' | 'usedApiKeyId'>, workspaceId: string): boolean {
  if (!isApiKeyIdentity(user)) return true;
  return Boolean(user.developerWorkspaceId) && user.developerWorkspaceId === workspaceId;
}

function isNonPersonIdentity(user: Pick<DirectoryAdminUser, 'developerWorkspaceId' | 'usedApiKeyId' | 'assistantSandboxId' | 'agentGrantId'>): boolean {
  return isApiKeyIdentity(user) || user.assistantSandboxId !== undefined || user.agentGrantId !== undefined;
}

/**
 * Effective platform-admin override. An external token always has the marker, so its role claim is
 * never an authority by itself. Marker-less users are explicitly internal synthetic/service contexts.
 */
export function hasPlatformAdminOverride(user: Pick<DirectoryAdminUser, 'admin' | 'role' | 'platformAdminDirectoryChecked' | 'developerWorkspaceId' | 'usedApiKeyId' | 'assistantSandboxId' | 'agentGrantId'>): boolean {
  if (isNonPersonIdentity(user)) return false;
  if (user.platformAdminDirectoryChecked !== undefined) {
    return user.platformAdminDirectoryChecked === true && user.admin === true;
  }
  // This branch is only for internal synthetic contexts and tests, never for a verified bearer token.
  return user.admin === true || user.role === 'admin';
}

/**
 * Project the current directory grant onto an external request identity. Both directions matter:
 * revocation removes a stale override, and a newly recorded grant can take effect without waiting
 * for the next JWT refresh. An unreadable directory never preserves or creates an admin override.
 * Marker-less internal synthetic contexts retain their established contract.
 */
export async function refreshDirectoryAdminAuthority<T extends DirectoryAdminUser>(db: Firestore, user: T, tx?: Pick<Transaction, 'get'>): Promise<T> {
  if (user.platformAdminDirectoryChecked === undefined) return user;
  if (db.sandboxId) {
    // lf_sandbox deliberately has no live-directory reads. A draft is authenticated by the
    // sandbox boundary and is never a live write; live acceptance refreshes this projection.
    // Do not turn a stale token projection into an admin override inside the draft either.
    return {
      ...user,
      admin: false,
      ...(user.role === 'admin' ? { role: undefined } : {}),
    };
  }
  let current = false;
  let checked: boolean;
  try {
    if (tx) {
      // A transaction must read its authority on the same connection and snapshot as the write.
      // Both reads happen before the caller's first write (the database rejects later reads).
      const adminDoc = await tx.get(db.collection('admins').doc(user.uid));
      const profileDoc = await tx.get(db.collection('users').doc(user.uid));
      current = (adminDoc.exists && adminDoc.data()?.isAdmin === true)
        || (profileDoc.exists && profileDoc.data()?.role === 'admin');
    } else {
      current = await isDirectoryPlatformAdmin(db, user.uid);
    }
    checked = true;
  } catch {
    // Fail closed: an unavailable directory is not evidence of either grant or revocation.
    checked = false;
  }
  return {
    ...user,
    admin: current || undefined,
    platformAdminDirectoryChecked: checked,
    ...(current ? { role: 'admin' } : user.role === 'admin' ? { role: undefined } : {}),
  };
}

/**
 * Require a current platform grant before an administrative mutation or replay.
 *
 * This is a trust boundary, unlike the internal synthetic-context fallback in
 * `hasPlatformAdminOverride`: a missing marker must never make an admin claim authoritative.
 * Supplying the marker here only forces the directory read; it is not a claim of verification.
 * External non-person credentials are rejected before that read, and an unavailable directory or
 * a revoked grant fails closed. Callers must not persist this returned request projection into
 * durable grant metadata.
 */
export async function assertPlatformAdminAuthority<T extends DirectoryAdminUser>(
  db: Firestore,
  user: T,
  tx?: Pick<Transaction, 'get'>,
): Promise<T> {
  if (isNonPersonIdentity(user)) {
    throw Object.assign(new Error('Platform admin rights require a signed-in person'), { status: 403 });
  }
  const effective = await refreshDirectoryAdminAuthority(
    db,
    user.platformAdminDirectoryChecked === undefined ? { ...user, platformAdminDirectoryChecked: true } : user,
    tx,
  );
  if (!hasPlatformAdminOverride(effective)) {
    const unavailable = effective.platformAdminDirectoryChecked === false;
    throw Object.assign(
      new Error(unavailable ? 'Admin verification is unavailable right now; try again.' : 'Your platform admin rights were removed; reload and try again'),
      { status: unavailable ? 503 : 403 },
    );
  }
  return effective;
}

/** Backwards-compatible name for callers that only need the revocation projection. */
export const withoutRevokedDirectoryAdmin = refreshDirectoryAdminAuthority;
