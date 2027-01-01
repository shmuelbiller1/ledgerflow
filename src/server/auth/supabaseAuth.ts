/**
 * Supabase Auth on the server (replaces firebase-admin's auth()).
 *
 * - verifyIdToken(): checks the access token the browser sends as "Authorization: Bearer ..."
 *   (a Supabase JWT) and returns it in the shape the routes already use (uid, email,
 *   email_verified, admin, role, firebase.sign_in_provider).
 * - authAdmin: the account operations the server makes (look a user up, set the platform-admin
 *   flag, sign a user out everywhere, delete an account). They run as SQL on the auth schema
 *   through the server's database connection, so no extra key is needed.
 *
 * The platform-admin flag lives in app_metadata (only the server can change it), exactly like
 * Firebase custom claims: { admin: true, role: 'admin' }.
 */
import { SIGNIN_TOKEN_ALGORITHMS } from './signingPolicy';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload, JWTVerifyGetKey } from 'jose';
import { SUPABASE_PROJECT as supabaseConfig } from '../../config/supabaseProject';
import { getDb, type Transaction } from '../db/firestore';
import { isDirectoryPlatformAdmin } from '../../areas/platform/server/platformAdminDirectory';
import { trimEndChar } from '../../lib/textShape';

// Same as firebase-admin's DecodedIdToken: routes read extra claims directly.
type ClaimAny = ReturnType<typeof JSON.parse>;

export interface DecodedIdToken {
  uid: string;
  sub: string;
  email?: string;
  email_verified: boolean;
  admin?: boolean;
  role?: string;
  /** True only when the effective admin decision came from a successful directory read. */
  platformAdminDirectoryChecked?: boolean;
  aud: string;
  iss: string;
  iat: number;
  exp: number;
  auth_time: number;
  firebase: { sign_in_provider: string; identities: Record<string, unknown> };
  [claim: string]: ClaimAny;
}

export class AuthError extends Error {
  constructor(readonly code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AuthError';
  }
}

export function supabaseUrl(): string {
  // Do not trust access tokens from the live project when a local dev copy is unconfigured.
  const fallback = process.env.NODE_ENV === 'development'
    ? 'https://ledgerflow-unconfigured.invalid'
    : supabaseConfig.url;
  return trimEndChar(process.env.SUPABASE_URL || fallback, '/');
}

let remoteKeys: { url: string; keys: JWTVerifyGetKey } | null = null;

/** Tests only: the published keys to verify against, instead of fetching the project's JWKS. */
let keysForTests: JWTVerifyGetKey | null = null;
export function setSigningKeysForTests(keys: JWTVerifyGetKey | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setSigningKeysForTests is for tests only');
  keysForTests = keys;
}

function signingKeys(issuer: string): JWTVerifyGetKey {
  if (keysForTests) return keysForTests;
  const url = `${issuer}/.well-known/jwks.json`;
  if (!remoteKeys || remoteKeys.url !== url) {
    remoteKeys = { url, keys: createRemoteJWKSet(new URL(url)) };
  }
  return remoteKeys.keys;
}

// Confirmed email is remembered briefly only; an auth-row change must not stay hidden for the process lifetime.
export const EMAIL_CONFIRMED_TTL_MS = 5_000;
const confirmedCache = new Map<string, { confirmed: boolean; until: number }>();

async function isEmailConfirmed(uid: string): Promise<boolean> {
  const hit = confirmedCache.get(uid);
  if (hit && hit.until > Date.now()) return hit.confirmed;
  const result = await getDb().pool.query<{ confirmed: boolean }>(
    'select email_confirmed_at is not null as confirmed from auth.users where id = $1::uuid and deleted_at is null',
    [uid],
  );
  const confirmed = result.rows[0]?.confirmed === true;
  if (confirmedCache.size > 10_000) confirmedCache.clear();
  confirmedCache.set(uid, { confirmed, until: Date.now() + EMAIL_CONFIRMED_TTL_MS });
  return confirmed;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Users with a verified authenticator app must finish the code step (a session at aal2).
// The database enforces the same rule (supabase/migrations/*_two_step_login.sql).
export const AUTHENTICATOR_CACHE_TTL_MS = 5_000;
const authenticatorCache = new Map<string, { has: boolean; until: number }>();

/**
 * `fresh`: skip the short cache (SEC-12's stored reading must not be old: enrolling goes straight to
 * Supabase and does not clear this cache). The fresh answer still refreshes the cache.
 */
export async function hasVerifiedAuthenticator(uid: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
  const hit = authenticatorCache.get(uid);
  if (!opts.fresh && hit && hit.until > Date.now()) return hit.has;
  const result = await getDb().pool.query<{ has: boolean }>(
    `select exists (select 1 from auth.mfa_factors
                     where user_id = $1::uuid and factor_type::text = 'totp' and status::text = 'verified') as has`,
    [uid]);
  const has = result.rows[0]?.has === true;
  if (authenticatorCache.size > 10_000) authenticatorCache.clear();
  authenticatorCache.set(uid, { has, until: Date.now() + AUTHENTICATOR_CACHE_TTL_MS });
  return has;
}

// S-47: a device signed out from Settings → Security (its auth.sessions row deleted) must stop working within
// seconds, not when its access token expires. A token naming a session that no longer exists is refused. Sessions
// found alive are remembered for 5 seconds only, because each server instance has its own memory: signing out
// forgets them at once on the instance that did it, and the others see the deleted row within those 5 seconds
// (also when the session was ended outside this server, e.g. a sign-out everywhere in the auth provider).
export const LIVE_SESSION_TTL_MS = 5_000;
const liveSessionCache = new Map<string, { uid: string; until: number }>();

// #1335 E3: a suspended person's tokens stop working even before they expire. The ban lives on the
// auth row (`banned_until`, set by setUserBanned); the answer is fresh for 5 seconds and is kept
// afterwards only as the last known fallback for outages, and the suspension path also deletes the
// person's sessions (`revokeRefreshTokens`), which the check above refuses at once.
export const BANNED_TTL_MS = 5_000;
const bannedCache = new Map<string, { banned: boolean; until: number }>();

/**
 * Whether the auth provider has this account suspended (banned). Missing or deleted rows are refused.
 *
 * Fail-closed by design (AI #1 audit, 13 Dec): a database outage must never open the door.
 *  - No database configured at all (middleware-boundary environments) → there is no directory to
 *    consult, same gate `requireAdmin` uses for its directory check → not banned.
 *  - Configured database + query error → fall back to the last answer ever stored for this person
 *    (the cache keeps expired entries as that fallback); a person we have never seen gets the
 *    error rethrown, which refuses the sign-in rather than letting a suspended token through.
 */
export async function authUserBanned(uid: string): Promise<boolean> {
  const hit = bannedCache.get(uid);
  if (hit && hit.until > Date.now()) return hit.banned;
  const configuredDbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL || '';
  if (!configuredDbUrl.startsWith('postgres')) return false;
  try {
    const result = await getDb().pool.query<{ banned: boolean }>(
      'select coalesce(banned_until > now(), false) as banned from auth.users where id = $1::uuid and deleted_at is null',
      [uid]);
    // A valid signed token whose auth row is missing or deleted is not a live account: fail closed.
    const banned = result.rows.length === 0 || result.rows[0]?.banned === true;
    if (bannedCache.size > 10_000) bannedCache.clear();
    bannedCache.set(uid, { banned, until: Date.now() + BANNED_TTL_MS });
    return banned;
  } catch (err) {
    const last = bannedCache.get(uid);
    if (last) return last.banned;
    throw err;
  }
}

/** Suspend or reactivate at the auth provider: new sign-ins and outstanding tokens are refused (E3). */
async function setUserBanned(uid: string, banned: boolean): Promise<void> {
  if (!UUID.test(uid)) throw notFound(`uid ${uid}`);
  const result = await getDb().pool.query(
    `update auth.users
        set banned_until = case when $2::boolean then now() + interval '100 years' else null end,
            updated_at = now()
      where id = $1::uuid`,
    [uid, banned]);
  if (result.rowCount === 0) throw notFound(`uid ${uid}`);
  bannedCache.delete(uid);
}

/** Forget a cached ban answer immediately (after a suspend/reactivate write). */
export function forgetBannedUser(uid: string): void {
  bannedCache.delete(uid);
}

async function sessionStillSignedIn(uid: string, sessionId: string): Promise<boolean> {
  const hit = liveSessionCache.get(sessionId);
  if (hit && hit.uid === uid && hit.until > Date.now()) return true;
  if (!UUID.test(sessionId)) return false;
  const result = await getDb().pool.query<{ live: boolean }>(
    'select exists (select 1 from auth.sessions where id = $1::uuid and user_id = $2::uuid) as live', [sessionId, uid]);
  const live = result.rows[0]?.live === true;
  if (live) {
    if (liveSessionCache.size > 10_000) liveSessionCache.clear();
    liveSessionCache.set(sessionId, { uid, until: Date.now() + LIVE_SESSION_TTL_MS });
  }
  return live;
}

/** After one device (or every device of a person) is signed out: do not wait for the cache to expire. */
export function forgetSignedOutSessions(uid: string, sessionId?: string): void {
  for (const [id, entry] of liveSessionCache) {
    if (entry.uid === uid && (!sessionId || id === sessionId)) liveSessionCache.delete(id);
  }
}

export const TWO_STEP_CACHE_TTL_MS = 5_000;
const twoStepCache = new Map<string, { workspaces: Array<{ id: string; name: string }>; until: number }>();

/**
 * Y-30: the workspaces this person belongs to that require two-step login (cached for 5 seconds).
 * Belonging is what the database rules use: the owner, a role, an admin, or the members list.
 */
export async function workspacesRequiringTwoStep(uid: string): Promise<Array<{ id: string; name: string }>> {
  const hit = twoStepCache.get(uid);
  if (hit && hit.until > Date.now()) return hit.workspaces;
  const db = getDb();
  const { rows } = await db.pool.query<{ id: string; name: string }>(
    `select id, coalesce(data->>'name', '') as name from ${db.tableSource('workspaces')}
      where (data->>'requireTwoStep') = 'true'
        and (
          data->>'uid' = $1
          or (data->'admins'->$1) = 'true'::jsonb
          or case
            when jsonb_typeof(data->'members') = 'array' then data->'members' ? $1
            when jsonb_typeof(data->'roles'->$1) = 'string'
              then coalesce(data->'roles'->>$1, '') <> ''
            else false
          end
        )
      order by 2`, [uid]);
  if (twoStepCache.size > 10_000) twoStepCache.clear();
  twoStepCache.set(uid, { workspaces: rows, until: Date.now() + TWO_STEP_CACHE_TTL_MS });
  return rows;
}

/** After a workspace turns the requirement on or off: do not wait for the cache to expire. */
export function forgetTwoStepRequirements(): void {
  twoStepCache.clear();
}

/** After an authenticator is removed (a recovery code, L-85): do not wait for the cache to expire. */
export function forgetAuthenticator(uid: string): void {
  authenticatorCache.delete(uid);
}

/**
 * Checks a Supabase access token (signature, issuer, audience, expiry) and decodes it.
 * `firstStepOnly`: accept a password-only session of someone with an authenticator; only for using a
 * recovery code (POST /api/v1/account/recovery-codes/use, and its command
 * POST /api/v1/commands/account.userecoverycode).
 * `setupCheck`: accept a password-only session of someone who still has to set up two-step login for
 * a workspace that requires it (Y-30); only for asking whether they must (GET /api/v1/account/two-step).
 */
export async function verifyIdToken(token: string, opts: { firstStepOnly?: boolean; setupCheck?: boolean } = {}): Promise<DecodedIdToken> {
  if (typeof token !== 'string' || token.split('.').length !== 3) {
    throw new AuthError('auth/argument-error', 'Missing or malformed token');
  }
  const issuer = `${supabaseUrl()}/auth/v1`;
  let payload: JWTPayload;
  try {
    // PQ-3: only the project's published keys count. The old shared secret (HS256) signs nobody in, whatever is set.
    ({ payload } = await jwtVerify(token, signingKeys(issuer), {
      issuer, audience: 'authenticated', algorithms: [...SIGNIN_TOKEN_ALGORITHMS],
    }));
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError('auth/invalid-id-token', `Invalid token: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  // Anon/service keys are JWTs too; only signed-in user tokens are accepted.
  if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || !UUID.test(payload.sub)) {
    throw new AuthError('auth/invalid-id-token', 'Not a signed-in user token');
  }

  if (typeof payload.session_id === 'string' && !(await sessionStillSignedIn(payload.sub, payload.session_id))) {
    throw new AuthError('auth/session-revoked', 'This device was signed out; sign in again');
  }

  // #1335 E3: a suspended account cannot keep using an unexpired token.
  if (await authUserBanned(payload.sub)) {
    throw new AuthError('auth/user-disabled', 'This account has been suspended by the platform team');
  }

  const appMeta = (payload.app_metadata || {}) as Record<string, unknown>;
  const isAnonymous = payload.is_anonymous === true;
  if (!opts.firstStepOnly && payload.aal !== 'aal2' && !isAnonymous) {
    // A cached "has an authenticator" can be up to a minute old: someone who just removed their last one
    // would be refused. Before refusing, ask the database fresh (only this rare path pays for it).
    if (await hasVerifiedAuthenticator(payload.sub) && await hasVerifiedAuthenticator(payload.sub, { fresh: true })) {
      throw new AuthError('auth/multi-factor-auth-required', 'Two-step verification is required for this account');
    }
    if (!opts.setupCheck && (await workspacesRequiringTwoStep(payload.sub)).length > 0) {
      throw new AuthError('auth/two-step-setup-required', 'A workspace you belong to requires two-step login: set up an authenticator app to continue');
    }
  }
  const email = typeof payload.email === 'string' && payload.email ? payload.email : undefined;
  const provider = isAnonymous ? 'anonymous'
    : appMeta.provider === 'email' || !appMeta.provider ? 'password' : `${String(appMeta.provider)}.com`;
  // A signed app_metadata claim is only a hint. The directory decides the effective privilege on
  // every verification, so revoking a grant also revokes tokens that are still cryptographically valid.
  let directoryAdmin = false;
  let directoryChecked = false;
  try {
    directoryAdmin = await isDirectoryPlatformAdmin(getDb(), payload.sub);
    directoryChecked = true;
  } catch {
    // No database, or an unavailable directory: never promote from the token claim.
  }
  const claimedRole = typeof appMeta.role === 'string' ? appMeta.role : undefined;
  const emailVerified = !isAnonymous && Boolean(email) && await isEmailConfirmed(payload.sub);

  return {
    ...payload,
    uid: payload.sub,
    sub: payload.sub,
    email,
    email_verified: emailVerified,
    admin: directoryAdmin || undefined,
    role: directoryAdmin ? 'admin' : claimedRole === 'admin' ? undefined : claimedRole,
    platformAdminDirectoryChecked: directoryChecked,
    aud: 'authenticated',
    iss: issuer,
    iat: payload.iat ?? 0,
    exp: payload.exp ?? 0,
    auth_time: signInTime(payload),
    auth_time_claim_present: hasExplicitSignInTime(payload),
    firebase: { sign_in_provider: provider, identities: {} },
  };
}

/**
 * When the person actually signed in (#941). Supabase keeps each sign-in method's time in `amr` across
 * token refreshes, so the latest of those is the real sign-in; `iat` only says when this token was minted.
 */
function hasExplicitSignInTime(payload: Record<string, unknown>): boolean {
  const amr = Array.isArray(payload.amr) ? payload.amr : [];
  const hasAmrTime = amr.some(entry => {
    const t = Number((entry as { timestamp?: unknown } | null)?.timestamp);
    return Number.isFinite(t) && t > 0;
  });
  if (hasAmrTime) return true;
  return typeof payload.auth_time === 'number' && payload.auth_time > 0;
}

export function signInTime(payload: Record<string, unknown>): number {
  const amr = Array.isArray(payload.amr) ? payload.amr : [];
  const times = amr.map(entry => Number((entry as { timestamp?: unknown } | null)?.timestamp)).filter(n => Number.isFinite(n) && n > 0);
  if (times.length) return Math.max(...times);
  if (typeof payload.auth_time === 'number' && payload.auth_time > 0) return payload.auth_time;
  return typeof payload.iat === 'number' ? payload.iat : 0;
}

// ---------------------------------------------------------------------------
// Account operations
// ---------------------------------------------------------------------------

export interface UserRecord {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled: boolean;
  displayName?: string;
  customClaims: Record<string, unknown>;
  metadata: { creationTime?: string; lastSignInTime?: string };
}

interface AuthUserRow {
  id: string;
  email: string | null;
  email_confirmed_at: Date | null;
  banned_until: Date | null;
  raw_app_meta_data: Record<string, unknown> | null;
  raw_user_meta_data: Record<string, unknown> | null;
  created_at: Date | null;
  last_sign_in_at: Date | null;
}

const USER_COLUMNS = 'id::text as id, email, email_confirmed_at, banned_until, raw_app_meta_data, raw_user_meta_data, created_at, last_sign_in_at';

// app_metadata keys that act as custom claims; setCustomUserClaims replaces these.
const CLAIM_KEYS = ['admin', 'role'];
const RESERVED_KEYS = ['provider', 'providers'];

function toUserRecord(row: AuthUserRow): UserRecord {
  const appMeta = row.raw_app_meta_data || {};
  const userMeta = row.raw_user_meta_data || {};
  const customClaims: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(appMeta)) {
    if (!RESERVED_KEYS.includes(k)) customClaims[k] = v;
  }
  const name = userMeta.full_name || userMeta.name;
  return {
    uid: row.id,
    email: row.email || undefined,
    emailVerified: row.email_confirmed_at !== null,
    disabled: row.banned_until !== null && row.banned_until.getTime() > Date.now(),
    displayName: typeof name === 'string' ? name : undefined,
    customClaims,
    metadata: {
      creationTime: row.created_at?.toISOString(),
      lastSignInTime: row.last_sign_in_at?.toISOString(),
    },
  };
}

function notFound(what: string): AuthError {
  return new AuthError('auth/user-not-found', `There is no user record corresponding to ${what}`);
}

/** Inside a transaction pass it: the read then uses its connection instead of waiting for a second one. */
async function getUser(uid: string, t?: Pick<Transaction, 'readRows'>): Promise<UserRecord> {
  if (!UUID.test(uid)) throw notFound(`uid ${uid}`);
  const sql = `select ${USER_COLUMNS} from auth.users where id = $1::uuid and deleted_at is null`;
  const [row] = t ? await t.readRows<AuthUserRow>(sql, [uid]) : (await getDb().pool.query<AuthUserRow>(sql, [uid])).rows;
  if (!row) throw notFound(`uid ${uid}`);
  return toUserRecord(row);
}

async function getUserByEmail(email: string): Promise<UserRecord> {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw notFound('an empty email');
  const result = await getDb().pool.query<AuthUserRow>(
    `select ${USER_COLUMNS} from auth.users where lower(email) = $1 and deleted_at is null order by created_at limit 1`,
    [normalized]);
  if (!result.rows[0]) throw notFound(`email ${normalized}`);
  return toUserRecord(result.rows[0]);
}

/** Like Firebase: replaces the user's custom claims (admin / role). Takes effect at the next token refresh. */
async function setCustomUserClaims(uid: string, claims: Record<string, unknown> | null): Promise<void> {
  const next = claims || {};
  if (Object.keys(next).some(k => RESERVED_KEYS.includes(k))) {
    throw new AuthError('auth/invalid-claims', `Claims may not set ${RESERVED_KEYS.join(' or ')}`);
  }
  if (!UUID.test(uid)) throw notFound(`uid ${uid}`);
  const cleared = Array.from(new Set([...CLAIM_KEYS, ...Object.keys(next)]));
  const result = await getDb().pool.query(
    `update auth.users
        set raw_app_meta_data = (coalesce(raw_app_meta_data, '{}'::jsonb) - $2::text[]) || $3::jsonb,
            updated_at = now()
      where id = $1::uuid`,
    [uid, cleared, JSON.stringify(next)]);
  if (result.rowCount === 0) throw notFound(`uid ${uid}`);
}

/** Signs the user out on every device (their refresh tokens stop working). */
async function revokeRefreshTokens(uid: string): Promise<void> {
  if (!UUID.test(uid)) throw notFound(`uid ${uid}`);
  await getDb().pool.query('delete from auth.sessions where user_id = $1::uuid', [uid]);
  forgetSignedOutSessions(uid);
}

async function deleteUser(uid: string): Promise<void> {
  if (!UUID.test(uid)) throw notFound(`uid ${uid}`);
  const result = await getDb().pool.query('delete from auth.users where id = $1::uuid', [uid]);
  if (result.rowCount === 0) throw notFound(`uid ${uid}`);
}

export const authAdmin = {
  verifyIdToken,
  getUser,
  getUserByEmail,
  setCustomUserClaims,
  revokeRefreshTokens,
  deleteUser,
  setUserBanned,
  authUserBanned,
  forgetBannedUser,
};
