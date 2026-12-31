import { randomBytes } from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { authAdmin, type UserRecord } from '../auth/supabaseAuth';
import { writeAuditLogStrict } from '../http/serverKit';
import type { PlatformGrantActor, PlatformGrantRecord } from '../../lib/entitlements';
import { deriveScopedOperationKey, executeIdempotent, requestPayloadHash } from '../utils/idempotency';
import { addressOf, grantFromDoc, WAITING_PREFIX, waitingRowOf } from './platformGrantRecords';
import { assertPlatformGrantActorAuthority, stageRecordedWaitingGrant, type CreateGrantInput, type CreateGrantResult } from './platformGrantService';

/**
 * Access given to an email address that has no account yet (owner, 24 Dec). The row waits in `platformGrants` with the
 * status `waiting` and no person, so nothing that decides access counts it. When the address makes its account and has
 * confirmed it, the first sign-in turns it into an ordinary grant and the row goes. A number of days starts to run then.
 *
 * One row per address. Each time access is given the row gets a new generation, which is part of the id the administrator
 * sees: cancelling what was on an old screen never cancels what was given since.
 */
export const isWaitingGrantId = (id: string): boolean => id.startsWith(WAITING_PREFIX);
/** Stands for the person in a preview: nobody has this id, so it owns nothing. */
export const nobodyYet = (email: string): string => `no-account:${addressOf(email)}`;

/** Still to be claimed: a fixed end that passed while it waited is over. */
export const stillWaits = (grant: Pick<PlatformGrantRecord, 'status' | 'expiresAt'>, now = new Date()): boolean =>
  grant.status === 'waiting' && (!grant.expiresAt || Date.parse(grant.expiresAt) > now.getTime());

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

export type WaitingGrantInput = Omit<CreateGrantInput, 'uid' | 'workspaceIds' | 'confirmedWorkspaceIds'>;

/** The same request sent again after a lost answer gets the first answer, whatever happened to the access since. */
function once<T>(db: Firestore, actor: PlatformGrantActor, operationType: string, operationId: string | undefined, request: Record<string, unknown>, work: (t: Transaction) => Promise<T>): Promise<T> {
  const id = operationId?.trim();
  const authorizedWork = async (t: Transaction): Promise<T> => {
    await assertPlatformGrantActorAuthority(db, actor, t);
    return work(t);
  };
  if (!id) return db.runTransaction(authorizedWork);
  return executeIdempotent(deriveScopedOperationKey('system', operationType, id),
    {
      actor: actor.uid, workspaceId: 'system', operationType, db, payloadHash: requestPayloadHash(request),
      shouldReplay: async t => { await assertPlatformGrantActorAuthority(db, actor, t); return true; },
    }, authorizedWork);
}

export async function createWaitingGrant(db: Firestore, actor: PlatformGrantActor, input: WaitingGrantInput): Promise<PlatformGrantRecord> {
  if (input.scope === 'selected_workspaces') throw refuse(400, 'This address has no account yet, so there are no workspaces to choose. Give access to all workspaces they own');
  const email = addressOf(input.email), ref = waitingRowOf(db, email);
  const request = {
    waitingFor: email, kind: input.kind, level: input.level ?? null, reason: input.reason, purpose: input.purpose ?? null,
    aiCredits: input.aiCredits ?? null, durationDays: input.durationDays ?? null, expiresAt: input.expiresAt ?? null,
  };
  return once(db, actor, 'PLATFORM_GRANT_CREATE', input.operationId, request, async t => {
    const snap = await t.get(ref);
    if (snap.exists && stillWaits(grantFromDoc(snap.id, snap.data() || {}))) {
      throw refuse(409, 'Access is already waiting for this address. Cancel it first to give it differently');
    }
    const row = {
      id: ref.id, generation: randomBytes(6).toString('hex'), uid: '', email, kind: input.kind, ...(input.kind === 'complimentary' ? { level: input.level } : {}), scope: 'all_owned_workspaces' as const,
      reason: input.reason, ...(input.purpose ? { purpose: input.purpose } : {}), ...(input.aiCredits !== undefined ? { aiCredits: input.aiCredits } : {}),
      grantedBy: { uid: actor.uid, email: actor.email }, grantedAt: new Date().toISOString(), status: 'waiting' as const,
      ...(input.durationDays ? { durationDays: input.durationDays, expiresAt: null } : { expiresAt: input.expiresAt ?? null }),
    };
    const grant = grantFromDoc(ref.id, row);
    t.set(ref, row);
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_CREATED', `${input.kind} grant waiting for ${email} to make an account: ${input.reason}`, 'system',
      null, { grantId: grant.id, kind: input.kind, level: input.level ?? null, durationDays: input.durationDays ?? null, expiresAt: row.expiresAt }, t);
    return grant;
  });
}

export async function cancelWaitingGrant(db: Firestore, actor: PlatformGrantActor, id: string, reason: string, operationId?: string): Promise<PlatformGrantRecord> {
  const ref = db.collection('platformGrants').doc(id.split('-')[0]);
  return once(db, actor, 'PLATFORM_GRANT_REVOKE', operationId, { grantId: id, mode: 'revoked', reason }, async t => {
    const snap = await t.get(ref);
    // gone: the person has an account and it became theirs. Another generation: it was given again since.
    if (!snap.exists || grantFromDoc(snap.id, snap.data() || {}).id !== id) throw refuse(409, 'This access is no longer waiting: it was claimed or given again. Reload the list first');
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (grant.status !== 'waiting') throw refuse(409, `This grant is already ${grant.status}`);
    const ended = { status: 'revoked' as const, revokedAt: new Date().toISOString(), revokedBy: { uid: actor.uid, email: actor.email }, revokeReason: reason };
    t.update(ref, ended);
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_REVOKED', `Cancelled the ${grant.kind} grant waiting for ${grant.email}: ${reason}`, 'system', { grant }, { ...grant, ...ended }, t);
    return { ...grant, ...ended };
  });
}

/** The account with this address, or null; a database that does not answer is an error, never "no account". */
async function accountOf(find: Promise<UserRecord>): Promise<UserRecord | null> {
  try { return await find; } catch (err) {
    if ((err as { code?: string })?.code === 'auth/user-not-found') return null;
    throw err;
  }
}

/**
 * The account may have been made between "nobody has this address" and the row that waits for it, and the first sign-in
 * is then over. Called after the row is stored: an account that is there now gets the access at once.
 */
export async function claimIfAccountMade(db: Firestore, email: string): Promise<CreateGrantResult | null> {
  const account = await accountOf(authAdmin.getUserByEmail(email));
  if (!account) return null;
  return db.runTransaction(t => claimWaitingGrant(db, t, { uid: account.uid, email: account.email, emailConfirmed: account.emailVerified }));
}

/**
 * At a person's first sign-in: the access that waited for their address becomes theirs, in the same transaction. Only for
 * an address the person has confirmed, or whoever types it first would get it. Reads, then writes: call it ahead of yours.
 */
export async function claimWaitingGrant(db: Firestore, t: Transaction, person: { uid: string; email?: string; emailConfirmed: boolean }, now = new Date()): Promise<CreateGrantResult | null> {
  if (!person.emailConfirmed || !person.email) return null;
  const ref = waitingRowOf(db, person.email), snap = await t.get(ref);
  if (!snap.exists) return null;
  const waiting = grantFromDoc(snap.id, snap.data() || {});
  if (waiting.status !== 'waiting') return null;
  // the sign-in may be older than a change of address: only the account's address of this moment counts
  const account = await accountOf(authAdmin.getUser(person.uid, t));
  if (!account?.emailVerified || addressOf(account.email || '') !== addressOf(person.email)) return null;
  const expiresAt = waiting.durationDays ? new Date(now.getTime() + waiting.durationDays * 86_400_000).toISOString() : waiting.expiresAt ?? null;
  // a fixed end that has passed while it waited gives nothing
  if (!stillWaits(waiting, now)) { t.update(ref, { status: 'expired', updatedAt: now.toISOString() }); return null; }
  // The waiting row is the recorded authorization. Its creation already required a live admin;
  // the verified recipient and still-waiting status were checked above. Do not re-authorize the
  // deferred write with the original admin's marker-less identity or a later token snapshot.
  return stageRecordedWaitingGrant(db, t, waiting.grantedBy, {
    uid: person.uid, email: addressOf(person.email), kind: waiting.kind, level: waiting.level, purpose: waiting.purpose, aiCredits: waiting.aiCredits, reason: waiting.reason, expiresAt,
  }, 'all_owned_workspaces', waiting.reason);
}
