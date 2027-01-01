/**
 * Server-side Supabase Auth (src/server/auth/supabaseAuth.ts): token checks always run;
 * the account operations run against a database when LF_TEST_DATABASE_URL is set.
 */
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { strangerKey, TestSignIn } from './helpers/testSignIn';
import type { JWTPayload } from 'jose';
import { AuthError, authAdmin, EMAIL_CONFIRMED_TTL_MS, verifyIdToken } from '../server/auth/supabaseAuth';
import { getDb } from '../server/db/firestore';

const dbUrl = process.env.LF_TEST_DATABASE_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;
process.env.SUPABASE_URL = 'https://example-project.supabase.co';
const ISSUER = 'https://example-project.supabase.co/auth/v1';

async function token(claims: JWTPayload, options: { forged?: boolean; issuer?: string; audience?: string; expiresIn?: string } = {}) {
  return new TestSignIn(claims)
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '1h')
    .sign(options.forged ? strangerKey() : undefined);
}

const uid = () => crypto.randomUUID();
const tokenFixtureIds: string[] = [];

async function ensureTokenFixtureUser(id: string): Promise<void> {
  if (!dbUrl) return;
  tokenFixtureIds.push(id);
  await getDb().pool.query(
    'insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1, $2, now(), $3)',
    [id, `${id}@example.test`, '{}'],
  );
}

function authCode(err: unknown): string | undefined {
  return err instanceof AuthError ? err.code : undefined;
}

describe('verifyIdToken', () => {
  after(async () => {
    if (dbUrl && tokenFixtureIds.length) {
      await getDb().pool.query('delete from auth.users where id = any($1::uuid[])', [tokenFixtureIds]);
      tokenFixtureIds.length = 0;
    }
  });

  test('accepts a signed-in user token and maps it to the shape routes use', async () => {
    const id = uid();
    await ensureTokenFixtureUser(id);
    const decoded = await verifyIdToken(await token({ sub: id, role: 'authenticated', is_anonymous: true, app_metadata: {} }));
    assert.equal(decoded.uid, id);
    assert.equal(decoded.email_verified, false);
    assert.equal(decoded.firebase.sign_in_provider, 'anonymous');
    assert.equal(decoded.admin, undefined);
  });

  test('an app_metadata admin claim alone never grants platform admin', async () => {
    // Without a directory grant the claim is only a hint, never an effective privilege.
    const adminId = uid();
    await ensureTokenFixtureUser(adminId);
    const admin = await verifyIdToken(await token({
      sub: adminId, role: 'authenticated', aal: 'aal2', app_metadata: { provider: 'email', admin: true, role: 'admin' },
    }));
    assert.equal(admin.admin, undefined);
    assert.equal(admin.role, undefined);
    assert.equal(typeof admin.platformAdminDirectoryChecked, 'boolean');
    assert.equal(admin.firebase.sign_in_provider, 'password');

    const pretenderId = uid();
    await ensureTokenFixtureUser(pretenderId);
    const pretender = await verifyIdToken(await token({
      sub: pretenderId, role: 'authenticated', aal: 'aal2', app_metadata: { provider: 'google' }, user_metadata: { admin: true, role: 'admin' },
    }));
    assert.equal(pretender.admin, undefined);
    assert.equal(pretender.role, undefined);
    assert.equal(pretender.firebase.sign_in_provider, 'google.com');
  });

  test('refuses tokens that are not signed-in user tokens from this project', async () => {
    const sub = uid();
    const bad = [
      await token({ sub, role: 'authenticated' }, { forged: true }),
      await token({ sub, role: 'authenticated' }, { issuer: 'https://other.supabase.co/auth/v1' }),
      await token({ sub, role: 'authenticated' }, { audience: 'anon' }),
      await token({ sub, role: 'authenticated' }, { expiresIn: '-1m' }),
      await token({ role: 'anon' }),
      await token({ sub: 'not-a-uuid', role: 'authenticated' }),
      'not.a.token',
      '',
    ];
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub, role: 'authenticated', aud: 'authenticated', iss: ISSUER })).toString('base64url')}.`;
    bad.push(unsigned);
    for (const t of bad) {
      await assert.rejects(verifyIdToken(t), (err: unknown) => authCode(err) === 'auth/invalid-id-token' || authCode(err) === 'auth/argument-error');
    }
  });
});

describe('email confirmation and account operations', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const created: string[] = [];

  async function addUser(email: string, confirmed: boolean, appMeta: Record<string, unknown> = { provider: 'email', providers: ['email'] }) {
    const id = uid();
    created.push(id);
    await getDb().pool.query(
      'insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1, $2, $3, $4)',
      [id, email, confirmed ? new Date() : null, JSON.stringify(appMeta)]);
    return id;
  }

  after(async () => {
    await getDb().pool.query('delete from auth.users where id = any($1::uuid[])', [created]);
    await getDb().terminate();
  });

  test('email_verified follows the confirmation in the database', async () => {
    const email = `new-${crypto.randomBytes(3).toString('hex')}@example.com`;
    const id = await addUser(email, false);
    const t = await token({ sub: id, email, role: 'authenticated', app_metadata: { provider: 'email' } });
    assert.equal((await verifyIdToken(t)).email_verified, false);
    await getDb().pool.query('update auth.users set email_confirmed_at = now() where id = $1', [id]);
    const realNow = Date.now;
    Date.now = () => realNow() + EMAIL_CONFIRMED_TTL_MS + 1;
    try {
      assert.equal((await verifyIdToken(t)).email_verified, true, 'the confirmation change is seen after the short cache window');
    } finally {
      Date.now = realNow;
    }
  });

  test('a changed confirmation is seen after the short cache window', async () => {
    const email = `confirm-${crypto.randomBytes(3).toString('hex')}@example.com`;
    const id = await addUser(email, true);
    const t = await token({ sub: id, email, role: 'authenticated', app_metadata: { provider: 'email' } });
    assert.equal((await verifyIdToken(t)).email_verified, true);
    await getDb().pool.query('update auth.users set email_confirmed_at = null where id = $1', [id]);
    assert.equal((await verifyIdToken(t)).email_verified, true, 'the short cache hides the change briefly');
    const realNow = Date.now;
    Date.now = () => realNow() + 10_000;
    try {
      assert.equal((await verifyIdToken(t)).email_verified, false, 'the changed confirmation is seen once the cache expires');
    } finally {
      Date.now = realNow;
    }
  });

  test('the directory grant, not a stale admin claim, controls effective admin', async () => {
    const email = `directory-${crypto.randomBytes(3).toString('hex')}@example.com`;
    const id = await addUser(email, true, { provider: 'email', admin: true, role: 'admin' });
    const signed = await token({ sub: id, email, role: 'authenticated', aal: 'aal2', app_metadata: { provider: 'email', admin: true, role: 'admin' } });
    try {
      assert.equal((await verifyIdToken(signed)).admin, undefined, 'a claim without a directory row is not admin');
      await getDb().collection('admins').doc(id).set({ uid: id, isAdmin: true });
      assert.equal((await verifyIdToken(signed)).admin, true);
      assert.equal((await verifyIdToken(signed)).role, 'admin');
      await getDb().collection('admins').doc(id).delete();
      assert.equal((await verifyIdToken(signed)).admin, undefined, 'revocation is visible without refreshing the JWT');
    } finally {
      await getDb().collection('admins').doc(id).delete().catch(() => {});
      await getDb().collection('users').doc(id).delete().catch(() => {});
    }
  });

  test('two-step login: a password-only token is refused once an authenticator is verified', async () => {
    const email = `mfa-${crypto.randomBytes(3).toString('hex')}@example.com`;
    const id = await addUser(email, true);
    const aal1 = await token({ sub: id, email, role: 'authenticated', aal: 'aal1', app_metadata: { provider: 'email' } });
    assert.equal((await verifyIdToken(aal1)).uid, id);

    const other = await addUser(`mfa2-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    await getDb().pool.query(
      "insert into auth.mfa_factors (id, user_id, factor_type, status) values ($1, $2, 'totp', 'verified')", [uid(), other]);
    const otherAal1 = await token({ sub: other, email: 'x@example.com', role: 'authenticated', aal: 'aal1', app_metadata: { provider: 'email' } });
    await assert.rejects(verifyIdToken(otherAal1), (err: unknown) => authCode(err) === 'auth/multi-factor-auth-required');
    // only for using a recovery code (L-85) is the password-only session enough
    assert.equal((await verifyIdToken(otherAal1, { firstStepOnly: true })).uid, other);
    const otherAal2 = await token({ sub: other, email: 'x@example.com', role: 'authenticated', aal: 'aal2', app_metadata: { provider: 'email' } });
    assert.equal((await verifyIdToken(otherAal2)).uid, other);
  });

  test('two-step login: removing the last authenticator is seen at once, not after the one-minute cache', async () => {
    const id = await addUser(`mfa3-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    const factor = uid();
    await getDb().pool.query("insert into auth.mfa_factors (id, user_id, factor_type, status) values ($1, $2, 'totp', 'verified')", [factor, id]);
    const aal1 = await token({ sub: id, email: 'y@example.com', role: 'authenticated', aal: 'aal1', app_metadata: { provider: 'email' } });
    await assert.rejects(verifyIdToken(aal1), (err: unknown) => authCode(err) === 'auth/multi-factor-auth-required'); // cached: has one
    // removed directly in Supabase (Settings → remove, or the owner in the dashboard): the cache still says "has one"
    await getDb().pool.query('delete from auth.mfa_factors where id = $1', [factor]);
    assert.equal((await verifyIdToken(aal1)).uid, id, 'a password-only sign-in works straight after the removal');
  });

  test('look users up by id or email (any case); unknown users are not found', async () => {
    const email = `Look-${crypto.randomBytes(3).toString('hex')}@Example.com`;
    const id = await addUser(email.toLowerCase(), true);
    assert.equal((await authAdmin.getUserByEmail(email)).uid, id);
    const byId = await authAdmin.getUser(id);
    assert.equal(byId.email, email.toLowerCase());
    assert.equal(byId.emailVerified, true);
    await assert.rejects(authAdmin.getUser(uid()), (err: unknown) => authCode(err) === 'auth/user-not-found');
    await assert.rejects(authAdmin.getUser('uid_legacy_firebase'), (err: unknown) => authCode(err) === 'auth/user-not-found');
    await assert.rejects(authAdmin.getUserByEmail('nobody@example.com'), (err: unknown) => authCode(err) === 'auth/user-not-found');
  });

  test('setCustomUserClaims replaces admin/role and keeps the sign-in provider', async () => {
    const id = await addUser(`claims-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    await authAdmin.setCustomUserClaims(id, { admin: true, role: 'admin' });
    let meta = (await getDb().pool.query('select raw_app_meta_data as m from auth.users where id = $1', [id])).rows[0].m;
    assert.deepEqual(meta, { provider: 'email', providers: ['email'], admin: true, role: 'admin' });

    await authAdmin.setCustomUserClaims(id, { admin: false });
    meta = (await getDb().pool.query('select raw_app_meta_data as m from auth.users where id = $1', [id])).rows[0].m;
    assert.deepEqual(meta, { provider: 'email', providers: ['email'], admin: false });

    await assert.rejects(authAdmin.setCustomUserClaims(id, { provider: 'google' }), (err: unknown) => authCode(err) === 'auth/invalid-claims');
  });

  test('revokeRefreshTokens ends every session; deleteUser removes the account', async () => {
    const id = await addUser(`bye-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    await getDb().pool.query('insert into auth.sessions (id, user_id) values ($1, $3), ($2, $3)', [uid(), uid(), id]);
    await authAdmin.revokeRefreshTokens(id);
    assert.equal((await getDb().pool.query('select count(*)::int as n from auth.sessions where user_id = $1', [id])).rows[0].n, 0);

    await authAdmin.deleteUser(id);
    await assert.rejects(authAdmin.getUser(id), (err: unknown) => authCode(err) === 'auth/user-not-found');
    await assert.rejects(authAdmin.deleteUser(id), (err: unknown) => authCode(err) === 'auth/user-not-found');
  });

  test('authUserBanned fails closed on an outage and yields nothing when no database is configured', async () => {
    const id = await addUser(`ban-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    await getDb().pool.query("update auth.users set banned_until = now() + interval '1 day' where id = $1", [id]);
    assert.equal(await authAdmin.authUserBanned(id), true, 'a banned row answers from the real database');

    const pool = getDb().pool as unknown as { query: (...args: unknown[]) => unknown };
    const realQuery = pool.query;
    const realNow = Date.now;
    try {
      // Age past the 30-second freshness window and take the database down:
      // the last known answer (banned) is still served, so a suspension survives an outage …
      Date.now = () => realNow() + 60_000;
      pool.query = () => { throw new Error('connection refused'); };
      assert.equal(await authAdmin.authUserBanned(id), true, 'the last known answer survives an outage');
      // … while a person we have never seen gets no benefit of the doubt: the error
      // propagates and the sign-in is refused instead of failing open (AI #1 audit).
      const stranger = uid();
      await assert.rejects(() => authAdmin.authUserBanned(stranger), /connection refused/);
    } finally {
      pool.query = realQuery;
      Date.now = realNow;
      await authAdmin.forgetBannedUser(id);
    }

    // No database configured at all (middleware-boundary environments): there is no directory to
    // consult, exactly like requireAdmin's directory check — not banned, and no query attempted.
    const saved = { DATABASE_URL: process.env.DATABASE_URL, POSTGRES_URL: process.env.POSTGRES_URL, SUPABASE_DB_URL: process.env.SUPABASE_DB_URL };
    try {
      delete process.env.DATABASE_URL;
      delete process.env.POSTGRES_URL;
      delete process.env.SUPABASE_DB_URL;
      assert.equal(await authAdmin.authUserBanned(uid()), false);
    } finally {
      for (const key of ['DATABASE_URL', 'POSTGRES_URL', 'SUPABASE_DB_URL'] as const) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test('authUserBanned refuses a valid token whose auth row is missing or deleted', async () => {
    const id = uid();
    assert.equal(await authAdmin.authUserBanned(id), true, 'no auth row means no live account');
    await authAdmin.forgetBannedUser(id);
    const deleted = await addUser(`gone-${crypto.randomBytes(3).toString('hex')}@example.com`, true);
    await getDb().pool.query('update auth.users set deleted_at = now() where id = $1', [deleted]);
    assert.equal(await authAdmin.authUserBanned(deleted), true, 'a soft-deleted auth row is not a live account');
    await authAdmin.forgetBannedUser(deleted);
  });
});
