import type { Firestore, Transaction } from '../db/firestore';
import { assertPlatformAdminAuthority, type DirectoryAdminUser } from '../../areas/platform/server/platformAdminDirectory';
import { createHash } from 'crypto';
import { writeAuditLogStrict } from '../http/serverKit';
import { writeServerAuditLog } from './auditLogService';
import { authAdmin } from '../auth/supabaseAuth';
import { deriveScopedOperationKey, executeIdempotent } from '../utils/idempotency';

/**
 * Platform-admin identity, one write path (#1335 B4/C1/C2/E3).
 *
 * Three records must agree for an admin to exist:
 *   1. the directory — `users/{uid}.role === 'admin'` (written in one transaction with its audit row),
 *   2. the index — `admins/{uid}.isAdmin === true` (same transaction),
 *   3. the sign-in claim — `app_metadata.admin` (a projection, set *after* the directory commits).
 *
 * Source of authority is the directory transaction; the claim is repaired from it, never the other
 * way round (C2). A claim write that fails after the directory committed is reported as
 * `claimsError` — the role IS saved, and `requireAdmin` reads the directory, so the person's right
 * does not depend on the claim succeeding.
 */

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export interface AdminIdentityActor extends DirectoryAdminUser { email: string }

async function assertAdminIdentityActorAuthority(db: Firestore, actor: AdminIdentityActor, t?: Transaction): Promise<void> {
  await assertPlatformAdminAuthority(db, actor, t);
}

/** The directory union: `users.role === 'admin'` plus the `admins` index, globalConfig excluded. */
export async function listPlatformAdmins(
  db: Firestore,
): Promise<Array<{ uid: string; email: string; role: "admin"; updatedAt?: string }>> {
  const [adminsSnap, roleUsersSnap] = await Promise.all([
    db.collection("admins").where("isAdmin", "==", true).limit(200).get(),
    db.collection("users").where("role", "==", "admin").limit(200).get(),
  ]);
  const byUid = new Map<string, { uid: string; email: string; role: "admin"; updatedAt?: string }>();
  for (const doc of roleUsersSnap.docs) {
    if (doc.id === "globalConfig") continue;
    const d = doc.data() || {};
    byUid.set(doc.id, {
      uid: doc.id,
      email: typeof d.email === "string" ? d.email : "",
      role: "admin",
      ...(typeof d.updatedAt === "string" ? { updatedAt: d.updatedAt } : {}),
    });
  }
  const missingEmailUids: string[] = [];
  for (const doc of adminsSnap.docs) {
    if (doc.id === "globalConfig") continue;
    const d = doc.data() || {};
    if (d.isAdmin === false) continue;
    const prev = byUid.get(doc.id);
    const email = typeof d.email === "string" && d.email ? d.email : prev?.email || "";
    const updatedAt = typeof d.updatedAt === "string" ? d.updatedAt : prev?.updatedAt;
    byUid.set(doc.id, {
      uid: doc.id,
      email,
      role: "admin",
      ...(updatedAt ? { updatedAt } : {}),
    });
    if (!email) missingEmailUids.push(doc.id);
  }
  if (missingEmailUids.length > 0) {
    const userDocs = await db.getAll(...missingEmailUids.map(uid => db.collection("users").doc(uid)));
    for (const u of userDocs) {
      if (!u.exists) continue;
      const entry = byUid.get(u.id);
      const email = u.data()?.email;
      if (entry && typeof email === "string" && email) entry.email = email;
    }
  }
  return [...byUid.values()].sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
}

/** Compute the next Supabase custom claims (`app_metadata`) for a platform-admin grant or revocation. */
export function nextAdminCustomClaims(
  previousClaims: Record<string, unknown>,
  opts: { makeAdmin?: boolean; removeAdmin?: boolean },
): Record<string, unknown> {
  const nextClaims: Record<string, unknown> = { ...previousClaims, admin: Boolean(opts.makeAdmin) };
  if (opts.makeAdmin) {
    nextClaims.role = "admin";
  } else if (opts.removeAdmin && nextClaims.role === "admin") {
    delete nextClaims.role;
  }
  return nextClaims;
}

/** Guards shared by every entry point (C1): one intention, checked the same way everywhere. */
export function assertPlatformAdminRoleAllowed(
  actor: AdminIdentityActor,
  target: { uid: string; email: string },
  opts: { makeAdmin?: boolean; removeAdmin?: boolean },
): void {
  if (opts.makeAdmin && opts.removeAdmin) {
    throw httpError(400, "Cannot grant and remove platform admin in the same request");
  }
  if (!opts.makeAdmin && !opts.removeAdmin) {
    throw httpError(400, "Choose to grant or remove platform admin");
  }
  // id shape is validated at the routes (a directory id is always an auth user id; this service is
  // also called with synthetic ids by the compatibility tests)
  if (opts.removeAdmin && actor.uid === target.uid) {
    throw httpError(400, "You cannot remove your own platform admin rights");
  }
}

/** The last-admin guard (B4): needs the directory, so it runs before the transaction begins. */
export async function assertNotLastPlatformAdmin(db: Firestore, target: { uid: string }): Promise<void> {
  const admins = await listPlatformAdmins(db);
  const others = admins.filter(a => a.uid !== target.uid);
  if (admins.some(a => a.uid === target.uid) && others.length === 0) {
    throw httpError(400, "This would leave no platform administrator; grant the role to someone else first");
  }
}

/**
 * The transaction body: `users.role`, the `admins` index and the audit row commit together (never
 * an unlogged privilege change, #943). Exposed so the route can run it inside `executeIdempotent`
 * (C1: one reviewed write path with idempotency) while the plain entry point wraps it directly.
 */
export async function stagePlatformAdminRole(
  db: Firestore,
  t: Transaction,
  actor: AdminIdentityActor,
  target: { uid: string; email: string },
  opts: { makeAdmin?: boolean; removeAdmin?: boolean },
): Promise<{ madeAdmin: boolean; removedAdmin: boolean; before: Record<string, unknown> }> {
  await assertAdminIdentityActorAuthority(db, actor, t);
  const now = new Date().toISOString();
  const userRef = db.collection("users").doc(target.uid);
  const userSnap = await t.get(userRef);
  const before = userSnap.data() || {};
  const adminRef = db.collection("admins").doc(target.uid);

  // The pre-transaction guards are snapshots: with admins A and B, concurrent A-removes-B and
  // B-removes-A both pass them and would leave zero administrators. Recheck inside this
  // SERIALIZABLE transaction (all reads before the first write, per the transaction rule): the
  // competing revocation conflicts, this callback retries, and the retry sees the committed state
  // — either the target is no longer the last admin, or the acting administrator's own authority
  // is gone and the removal is refused (review P1).
  if (opts.removeAdmin) {
    const [adminsSnap, roleSnap] = await Promise.all([
      t.get(db.collection("admins").where("isAdmin", "==", true).limit(200)),
      t.get(db.collection("users").where("role", "==", "admin").limit(200)),
    ]);
    const union = new Set<string>();
    for (const doc of adminsSnap.docs) {
      const data = doc.data() || {};
      if (doc.id !== "globalConfig" && data.isAdmin !== false) union.add(doc.id);
    }
    for (const doc of roleSnap.docs) if (doc.id !== "globalConfig") union.add(doc.id);
    const others = [...union].filter(uid => uid !== target.uid);
    if (union.has(target.uid) && others.length === 0) {
      throw httpError(400, "This would leave no platform administrator; grant the role to someone else first");
    }
    const [actorUserSnap, actorAdminSnap] = await Promise.all([
      t.get(db.collection("users").doc(actor.uid)),
      t.get(db.collection("admins").doc(actor.uid)),
    ]);
    const actorIsAdmin = actorUserSnap.data()?.role === "admin" || actorAdminSnap.data()?.isAdmin === true;
    if (!actorIsAdmin) {
      throw httpError(403, "Your platform admin rights were removed; reload and try again");
    }
  }
  // the audit line keeps describing what actually happened: a first-time row is a creation (#826)
  const description = !userSnap.exists
    ? `Created user ${target.uid}`
    : opts.makeAdmin ? `Made ${target.email} a platform admin`
    : `Removed platform admin rights from ${target.email}`;

  if (opts.makeAdmin) {
    t.set(userRef, { email: target.email, role: "admin", updatedAt: now }, { merge: true });
    // the admins list follows the role, in the same transaction (#943)
    t.set(adminRef, { uid: target.uid, email: target.email, isAdmin: true, updatedAt: now }, { merge: true });
    await writeAuditLogStrict(actor.uid, actor.email, "ADMIN_USER_UPDATED",
      description, "system", before,
      { ...before, email: target.email, role: "admin" }, t);
    return { madeAdmin: true, removedAdmin: false, before };
  }
  t.set(userRef, { email: target.email, role: "client", updatedAt: now }, { merge: true });
  t.delete(adminRef);
  await writeAuditLogStrict(actor.uid, actor.email, "ADMIN_USER_UPDATED",
    description, "system", before,
    { ...before, email: target.email, role: "client" }, t);
  return { madeAdmin: false, removedAdmin: true, before };
}

/**
 * Grant or revoke platform-admin in the directory with the guards that keep an administration
 * standing: no self-removal, no removal that would leave zero administrators (B4).
 */
export async function setPlatformAdminRole(
  db: Firestore,
  actor: AdminIdentityActor,
  target: { uid: string; email: string },
  opts: { makeAdmin?: boolean; removeAdmin?: boolean; operationId?: string },
): Promise<{ madeAdmin: boolean; removedAdmin: boolean; before: Record<string, unknown> }> {
  assertPlatformAdminRoleAllowed(actor, target, opts);
  if (opts.removeAdmin) await assertNotLastPlatformAdmin(db, target);
  const operationId = typeof opts.operationId === 'string' ? opts.operationId.trim() : '';
  if (operationId) {
    // A retried Give Access operation replays the RECORDED role outcome instead of running the
    // mutation again (review P1): if another operator revoked the role between the two attempts,
    // the retry must not silently reinstate it. A failed attempt stores nothing, so a genuine
    // failure still retries normally.
    const payloadHash = createHash('sha256').update(JSON.stringify({
      uid: target.uid, email: target.email, makeAdmin: opts.makeAdmin === true, removeAdmin: opts.removeAdmin === true,
    })).digest('hex');
    return executeIdempotent(
      deriveScopedOperationKey('system', 'GIVE_ACCESS_ROLE', operationId),
      {
        actor: actor.uid, workspaceId: 'system', operationType: 'GIVE_ACCESS_ROLE', payloadHash, db,
        shouldReplay: async t => { await assertAdminIdentityActorAuthority(db, actor, t); return true; },
      },
      t => stagePlatformAdminRole(db, t, actor, target, opts),
    );
  }
  return db.runTransaction(t => stagePlatformAdminRole(db, t, actor, target, opts));
}

/**
 * Push the sign-in claims to match the directory (C2). Call *after* the directory transaction
 * committed; a failure is reported, never compensated by undoing the directory — the directory is
 * the authority and `requireAdmin` reads it.
 */
export async function syncAdminClaims(
  targetUid: string,
  previousClaims: Record<string, unknown>,
  opts: { makeAdmin?: boolean; removeAdmin?: boolean },
): Promise<string | undefined> {
  try {
    await authAdmin.setCustomUserClaims(targetUid, nextAdminCustomClaims(previousClaims, opts));
    return undefined;
  } catch (err) {
    console.warn("[Admin identity] sign-in claim not updated:", err);
    return opts.makeAdmin
      ? "The role is saved, but the sign-in claim could not be set. It applies automatically on the next sign-in; save again to repair it now."
      : "The role was removed, but the sign-in claim could not be updated. It clears on the next sign-in; save again to repair it now.";
  }
}

/** Where a person's admin identity currently stands — used by the admin UI and by reconciliation (C2). */
export async function adminIdentityStatus(db: Firestore, uid: string): Promise<{
  role: string | null;
  index: boolean;
  claim: boolean;
  consistent: boolean;
}> {
  const [userDoc, adminDoc] = await Promise.all([
    db.collection("users").doc(uid).get(),
    db.collection("admins").doc(uid).get(),
  ]);
  const role = userDoc.exists ? (userDoc.data()?.role as string | undefined) ?? null : null;
  const index = adminDoc.exists && adminDoc.data()?.isAdmin === true;
  let claim = false;
  try {
    const user = await authAdmin.getUser(uid);
    claim = user.customClaims.admin === true || user.customClaims.role === "admin";
  } catch {
    // no auth row: the claim cannot exist; the directory still reports the truth
  }
  const directoryAdmin = role === "admin" || index;
  const recordsAgree = (role === "admin") === index;
  return { role, index, claim, consistent: recordsAgree && directoryAdmin === claim };
}

/**
 * Reconcile the projection with the directory (C2): the claim is repaired from `users.role` + the
 * index. When the two directory records disagree with *each other* nothing is guessed — the caller
 * gets `needsReview: true` with both readings.
 */
export async function reconcileAdminIdentity(
  db: Firestore,
  actor: AdminIdentityActor,
  uid: string,
): Promise<{ status: Awaited<ReturnType<typeof adminIdentityStatus>>; repairedClaim: boolean; needsReview: boolean }> {
  await assertAdminIdentityActorAuthority(db, actor);
  const status = await adminIdentityStatus(db, uid);
  const directoryAdmin = status.role === "admin" || status.index;
  let repairedClaim = false;
  if ((status.role === "admin") !== status.index) {
    // directory records disagree: do not infer which is right (A3: no invented defaults)
    return { status, repairedClaim: false, needsReview: true };
  }
  if (status.claim !== directoryAdmin) {
    // repair the projection from the directory, preserving any other claims the person carries
    const user = await authAdmin.getUser(uid);
    const message = await syncAdminClaims(uid, user.customClaims, directoryAdmin ? { makeAdmin: true } : { removeAdmin: true });
    if (message) throw httpError(502, message);
    repairedClaim = true;
    const email = (await db.collection("users").doc(uid).get()).data()?.email as string || "";
    await writeServerAuditLog({
      workspaceId: 'system', uid: actor.uid, email: actor.email, action: 'ADMIN_IDENTITY_REPAIRED',
      entityType: 'system', entityId: uid,
      details: { description: `Repaired sign-in claim for ${email || uid} from the directory (admin: ${directoryAdmin})`,
        before: { claim: status.claim }, after: { claim: directoryAdmin } },
    }, { db });
  }
  return { status: await adminIdentityStatus(db, uid), repairedClaim, needsReview: false };
}

// ---------------------------------------------------------------------------
// Operational suspension (E3) — blocks the person, never the books
// ---------------------------------------------------------------------------

export interface SuspensionResult {
  uid: string;
  accountStatus: 'suspended' | 'active';
  authBanned: boolean;
  sessionsRevoked: boolean;
  /**
   * Where the auth-side enforcement stands when this call returns (AGENTS L76: committed,
   * refused and partial outcomes must be distinguishable): `complete` — the ban and the session
   * rows match the profile; `partial` — the profile is committed but enforcement failed, and the
   * SAME request retried finishes it (the duplicate-refusal guards only fire on `complete`).
   */
  enforcement: 'complete' | 'partial';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the auth side says about a suspension right now — one direct read, never the 30s cache,
 * because a retry must see the effect of its own previous attempt (review P1).
 */
async function authSuspensionState(db: Firestore, uid: string): Promise<{ authRow: boolean; banned: boolean; sessions: number }> {
  if (!UUID_RE.test(uid)) return { authRow: false, banned: false, sessions: 0 }; // synthetic ids have no auth row
  const [userRows, sessionRows] = await Promise.all([
    db.pool.query<{ auth_row: boolean; banned: boolean }>(
      `select exists(select 1 from auth.users where id = $1::uuid and deleted_at is null) as auth_row,
              coalesce((select banned_until > now() from auth.users where id = $1::uuid), false) as banned`,
      [uid]),
    db.pool.query<{ n: number }>('select count(*)::int as n from auth.sessions where user_id = $1::uuid', [uid]),
  ]);
  return {
    authRow: userRows.rows[0]?.auth_row === true,
    banned: userRows.rows[0]?.banned === true,
    sessions: sessionRows.rows[0]?.n ?? 0,
  };
}

/** The profile's committed status — the desired state every retry converges the auth side to. */
async function profileAccountStatus(db: Firestore, uid: string): Promise<string | null> {
  const snap = await db.collection('users').doc(uid).get();
  const status = snap.data()?.accountStatus;
  return typeof status === 'string' ? status : null;
}

function enforcementComplete(state: { authRow: boolean; banned: boolean; sessions: number }, wantBanned: boolean): boolean {
  const banOk = wantBanned ? (!state.authRow || state.banned) : !state.banned;
  return banOk && state.sessions === 0;
}

/**
 * Suspend a person: profile status + reason/actor/time, the auth ban (so tokens and new sign-ins
 * stop) and session revocation (so outstanding tokens die at once). Books, billing facts, grants and
 * roles are untouched — suspension never deletes data (E3).
 *
 * Retrying is safe and completes what a failed attempt left behind (review P1): a profile that is
 * already suspended but not fully enforced re-runs the enforcement instead of being refused, and a
 * reactivation that committed while we enforced wins — the auth side converges to the profile.
 */
export async function suspendPlatformUser(
  db: Firestore,
  actor: AdminIdentityActor,
  target: { uid: string; email: string },
  reason: string,
): Promise<SuspensionResult> {
  const trimmed = String(reason || '').trim();
  if (!trimmed) throw httpError(400, 'A reason is required to suspend an account');
  if (actor.uid === target.uid) throw httpError(400, 'You cannot suspend your own account');
  const admins = await listPlatformAdmins(db);
  if (admins.some(a => a.uid === target.uid)) {
    throw httpError(409, 'This person is a platform administrator; remove platform admin first, then suspend');
  }

  const now = new Date().toISOString();
  let alreadySuspended = false;
  await db.runTransaction(async t => {
    await assertAdminIdentityActorAuthority(db, actor, t);
    const userRef = db.collection('users').doc(target.uid);
    const snap = await t.get(userRef);
    const before = snap.data() || {};
    if (before.accountStatus === 'suspended') {
      alreadySuspended = true;
      return;
    }
    t.set(userRef, {
      ...before,
      email: typeof before.email === 'string' && before.email ? before.email : target.email,
      accountStatus: 'suspended',
      suspendedAt: now,
      suspendedBy: { uid: actor.uid, email: actor.email },
      suspendReason: trimmed,
      updatedAt: now,
    }, { merge: true });
    await writeAuditLogStrict(actor.uid, actor.email, 'ACCOUNT_SUSPENDED',
      `Suspended ${target.email || target.uid}: ${trimmed}`, 'system',
      { accountStatus: before.accountStatus ?? 'active' },
      { accountStatus: 'suspended', reason: trimmed, suspendedAt: now }, t);
  });

  if (alreadySuspended) {
    // Only a suspension whose auth side already matches is refused as a duplicate; one left
    // half-enforced by a failed attempt falls through and is finished by this retry.
    const state = await authSuspensionState(db, target.uid);
    if (enforcementComplete(state, true)) throw httpError(409, 'This account is already suspended');
  }

  let authBanned = false;
  let sessionsRevoked = false;
  try {
    await authAdmin.setUserBanned(target.uid, true);
    authBanned = true;
    await authAdmin.revokeRefreshTokens(target.uid);
    sessionsRevoked = true;
  } catch (err) {
    console.warn('[Suspension] auth enforcement incomplete:', err);
  }

  // A reactivation that committed while we were enforcing is the newer intent: lift the ban again
  // instead of leaving profile=active with the auth side banned (review P1, concurrent updates).
  const finalStatus = await profileAccountStatus(db, target.uid);
  if (finalStatus === 'active') {
    let lifted = false;
    try {
      await authAdmin.setUserBanned(target.uid, false);
      lifted = true;
    } catch (err) {
      console.warn('[Suspension] auth ban not lifted:', err);
    }
    const after = await authSuspensionState(db, target.uid);
    return {
      uid: target.uid, accountStatus: 'active', authBanned: lifted, sessionsRevoked: false,
      enforcement: enforcementComplete(after, false) ? 'complete' : 'partial',
    };
  }
  const after = await authSuspensionState(db, target.uid);
  return {
    uid: target.uid, accountStatus: 'suspended', authBanned, sessionsRevoked,
    enforcement: enforcementComplete(after, true) ? 'complete' : 'partial',
  };
}

/**
 * Lift a suspension: profile status, the auth ban and an audit row (the person signs in again).
 * Symmetric with suspension: an active profile whose ban survived a failed first attempt is
 * repaired by this retry instead of being refused, and a suspend that commits concurrently wins.
 */
export async function reactivatePlatformUser(
  db: Firestore,
  actor: AdminIdentityActor,
  target: { uid: string; email: string },
): Promise<SuspensionResult> {
  const now = new Date().toISOString();
  let alreadyActive = false;
  await db.runTransaction(async t => {
    await assertAdminIdentityActorAuthority(db, actor, t);
    const userRef = db.collection('users').doc(target.uid);
    const snap = await t.get(userRef);
    const before = snap.data() || {};
    if (before.accountStatus !== 'suspended') {
      alreadyActive = true;
      return;
    }
    t.set(userRef, {
      accountStatus: 'active',
      suspendedAt: null,
      suspendedBy: null,
      suspendReason: null,
      reactivatedAt: now,
      reactivatedBy: { uid: actor.uid, email: actor.email },
      updatedAt: now,
    }, { merge: true });
    await writeAuditLogStrict(actor.uid, actor.email, 'ACCOUNT_REACTIVATED',
      `Reactivated ${target.email || target.uid}`, 'system',
      { accountStatus: 'suspended', suspendReason: before.suspendReason ?? null },
      { accountStatus: 'active', reactivatedAt: now }, t);
  });

  if (alreadyActive) {
    const state = await authSuspensionState(db, target.uid);
    if (!state.banned) throw httpError(409, 'This account is not suspended');
    // profile active + ban still set = a partial first attempt; this call lifts it.
  }

  let banLifted = false;
  try {
    await authAdmin.setUserBanned(target.uid, false);
    banLifted = true;
  } catch (err) {
    console.warn('[Suspension] auth ban not lifted:', err);
  }

  const finalStatus = await profileAccountStatus(db, target.uid);
  if (finalStatus === 'suspended') {
    let applied = false;
    let sessionsRevoked = false;
    try {
      await authAdmin.setUserBanned(target.uid, true);
      applied = true;
      await authAdmin.revokeRefreshTokens(target.uid);
      sessionsRevoked = true;
    } catch (err) {
      console.warn('[Suspension] re-applied suspension incomplete:', err);
    }
    const after = await authSuspensionState(db, target.uid);
    return {
      uid: target.uid, accountStatus: 'suspended', authBanned: applied, sessionsRevoked,
      enforcement: enforcementComplete(after, true) ? 'complete' : 'partial',
    };
  }
  const after = await authSuspensionState(db, target.uid);
  return {
    uid: target.uid, accountStatus: 'active', authBanned: banLifted, sessionsRevoked: false,
    enforcement: enforcementComplete(after, false) ? 'complete' : 'partial',
  };
}
