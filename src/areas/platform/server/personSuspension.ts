import type { Firestore, Transaction } from '../../../server/db/firestore';
import type { Runner } from '../../../server/db/pg/sql';
import { transactionRunner } from '../../../server/db/pg/commandStage';
import { authUserBanned } from '../../../server/auth/supabaseAuth';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Suspension is a property of the person, not of one credential. Workspace membership and roles are
 * deliberately left intact when a person is suspended, so every credential must check both the
 * profile and the auth row again. A missing profile/auth row is not itself a suspension; database
 * errors are not swallowed, because failing open would undo the suspension boundary.
 */
export async function personIsSuspended(
  db: Firestore,
  uid: string,
  tx?: Transaction,
): Promise<boolean> {
  // A real PostgreSQL transaction exposes its checked-out runner. Use it for both reads so the
  // profile and auth checks cannot observe different transaction snapshots or connections.
  const runner = tx
    ? (tx as unknown as { [transactionRunner]?: () => Runner })[transactionRunner]?.()
    : undefined;
  if (runner) return personIsSuspendedOnRunner(db, runner, uid);
  const profile = tx
    ? await tx.get(db.collection('users').doc(uid))
    : await db.collection('users').doc(uid).get();
  const profileSuspended = profile.data()?.accountStatus === 'suspended';
  // Assistant-token fixtures and some legacy principals are not auth-provider UUIDs. They can
  // still be suspended in the profile, but there is no auth.users row to query for them.
  return profileSuspended || (UUID.test(uid) && await authUserBanned(uid));
}

/**
 * The sandbox batch already has a live transaction connection. Read both sides on that connection
 * so a suspension cannot race the workspace/membership read and then be missed by the draft.
 */
export async function personIsSuspendedOnRunner(
  db: Firestore,
  runner: Runner,
  uid: string,
): Promise<boolean> {
  const profile = await runner.query<{ status: string | null }>(
    `select data->>'accountStatus' as status from ${db.tableSource('users')} where id = $1`,
    [uid],
  );
  const auth = UUID.test(uid)
    ? await runner.query<{ banned: boolean }>(
      `select coalesce(banned_until > now(), false) as banned
         from auth.users where id = $1::uuid and deleted_at is null`,
      [uid],
    )
    : undefined;
  return profile.rows[0]?.status === 'suspended' || auth?.rows[0]?.banned === true;
}
