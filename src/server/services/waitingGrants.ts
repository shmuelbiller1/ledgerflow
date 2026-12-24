import { createHash } from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { authAdmin } from '../auth/supabaseAuth';
import { writeAuditLogStrict } from '../http/serverKit';
import type { PlatformGrantActor, PlatformGrantRecord } from '../../lib/entitlements';
import { grantFromDoc } from './platformGrantRecords';
import { stagePlatformGrant, type CreateGrantInput } from './platformGrantService';

/**
 * Access given to an email address that has no account yet (owner, 24 Dec). The row waits in `platformGrants` with the
 * status `waiting` and no person, so nothing that decides access counts it. When the address makes its account and has
 * confirmed it, the first sign-in turns it into an ordinary grant and the row goes. A number of days starts to run then.
 *
 * One row per address: its id comes from the address, so two administrators cannot leave two waiting.
 */
const PREFIX = 'grant_wait_';
const addressOf = (email: string) => email.trim().toLowerCase();
const rowOf = (db: Firestore, email: string) =>
  db.collection('platformGrants').doc(PREFIX + createHash('sha256').update(addressOf(email)).digest('hex').slice(0, 40));

export const isWaitingGrantId = (id: string): boolean => id.startsWith(PREFIX);
/** Stands for the person in a preview: nobody has this id, so it owns nothing. */
export const nobodyYet = (email: string): string => `no-account:${addressOf(email)}`;

/** Still to be claimed: a fixed end that passed while it waited is over. */
export const stillWaits = (grant: Pick<PlatformGrantRecord, 'status' | 'expiresAt'>, now = new Date()): boolean =>
  grant.status === 'waiting' && (!grant.expiresAt || Date.parse(grant.expiresAt) > now.getTime());

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

export type WaitingGrantInput = Omit<CreateGrantInput, 'uid' | 'workspaceIds' | 'confirmedWorkspaceIds'>;

export async function createWaitingGrant(db: Firestore, actor: PlatformGrantActor, input: WaitingGrantInput): Promise<PlatformGrantRecord> {
  if (input.scope === 'selected_workspaces') throw refuse(400, 'This address has no account yet, so there are no workspaces to choose. Give access to all workspaces they own');
  const email = addressOf(input.email), ref = rowOf(db, email);
  const request = createHash('sha256').update(JSON.stringify([actor.uid, input.kind, input.level ?? null, input.reason, input.purpose ?? null, input.aiCredits ?? null, input.durationDays ?? null, input.expiresAt ?? null])).digest('hex');
  return db.runTransaction(async t => {
    const snap = await t.get(ref), stored = snap.exists ? snap.data() || {} : {};
    if (input.operationId && stored.operationId === input.operationId) {
      // the same request sent again after a lost answer; one that was cancelled since does not come back
      if (stored.request === request && stored.status === 'waiting') return grantFromDoc(snap.id, stored);
      throw refuse(409, 'This request was already handled differently. Preview the grant effect again before creating it');
    }
    if (stillWaits(grantFromDoc(ref.id, stored)) && stored.status) {
      throw refuse(409, 'Access is already waiting for this address. Cancel it first to give it differently');
    }
    const row = {
      id: ref.id, uid: '', email, kind: input.kind, ...(input.kind === 'complimentary' ? { level: input.level } : {}), scope: 'all_owned_workspaces' as const,
      reason: input.reason, ...(input.purpose ? { purpose: input.purpose } : {}), ...(input.aiCredits !== undefined ? { aiCredits: input.aiCredits } : {}),
      grantedBy: actor, grantedAt: new Date().toISOString(), status: 'waiting' as const,
      ...(input.durationDays ? { durationDays: input.durationDays, expiresAt: null } : { expiresAt: input.expiresAt ?? null }),
    };
    t.set(ref, { ...row, request, ...(input.operationId ? { operationId: input.operationId } : {}) });
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_CREATED', `${input.kind} grant waiting for ${email} to make an account: ${input.reason}`, 'system',
      null, { grantId: ref.id, kind: input.kind, level: input.level ?? null, durationDays: input.durationDays ?? null, expiresAt: row.expiresAt }, t);
    return row;
  });
}

export async function cancelWaitingGrant(db: Firestore, actor: PlatformGrantActor, id: string, reason: string, operationId?: string): Promise<PlatformGrantRecord> {
  const ref = db.collection('platformGrants').doc(id);
  return db.runTransaction(async t => {
    const snap = await t.get(ref);
    if (!snap.exists) throw refuse(404, 'No such access grant');
    const grant = grantFromDoc(snap.id, snap.data() || {});
    if (grant.status === 'revoked' && operationId && snap.data()?.cancelOperationId === operationId) return grant;
    if (grant.status !== 'waiting') throw refuse(409, `This grant is already ${grant.status}`);
    const ended = { status: 'revoked' as const, revokedAt: new Date().toISOString(), revokedBy: actor, revokeReason: reason };
    t.update(ref, { ...ended, ...(operationId ? { cancelOperationId: operationId } : {}) });
    await writeAuditLogStrict(actor.uid, actor.email, 'PLATFORM_GRANT_REVOKED', `Cancelled the ${grant.kind} grant waiting for ${grant.email}: ${reason}`, 'system', { grant }, { ...grant, ...ended }, t);
    return { ...grant, ...ended };
  });
}

/**
 * At a person's first sign-in: the access that waited for their address becomes theirs, in the same transaction. Only for
 * an address the person has confirmed, or whoever types it first would get it. Reads, then writes: call it ahead of yours.
 */
export async function claimWaitingGrant(db: Firestore, t: Transaction, person: { uid: string; email?: string; emailConfirmed: boolean }, now = new Date()): Promise<void> {
  if (!person.emailConfirmed || !person.email) return;
  const ref = rowOf(db, person.email), snap = await t.get(ref);
  if (!snap.exists) return;
  const waiting = grantFromDoc(snap.id, snap.data() || {});
  if (waiting.status !== 'waiting') return;
  // the sign-in may be older than a change of address: only the account's address of this moment counts
  const account = await authAdmin.getUser(person.uid).catch(() => null);
  if (!account?.emailVerified || addressOf(account.email || '') !== addressOf(person.email)) return;
  const expiresAt = waiting.durationDays ? new Date(now.getTime() + waiting.durationDays * 86_400_000).toISOString() : waiting.expiresAt ?? null;
  // a fixed end that has passed while it waited gives nothing
  if (!stillWaits(waiting, now)) { t.update(ref, { status: 'expired', updatedAt: now.toISOString() }); return; }
  await stagePlatformGrant(db, t, waiting.grantedBy, {
    uid: person.uid, email: addressOf(person.email), kind: waiting.kind, level: waiting.level, purpose: waiting.purpose, aiCredits: waiting.aiCredits, reason: waiting.reason, expiresAt,
  }, 'all_owned_workspaces', waiting.reason);
  t.delete(ref);
}

/** The person has an account after all and was given access directly: nothing is left waiting for the address. */
export async function dropWaitingGrant(db: Firestore, actor: PlatformGrantActor, email: string): Promise<void> {
  const row = await rowOf(db, email).get();
  if (row.exists && row.data()?.status === 'waiting') await cancelWaitingGrant(db, actor, row.id, 'The person has an account and was given access directly');
}
