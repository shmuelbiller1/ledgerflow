/**
 * #1335 review P1 — suspension must hold at the DATABASE boundary.
 *
 * The browser database adapter (src/lib/db/firestore.ts) sends queries straight to PostgREST, so
 * an already-issued, unexpired JWT never passes `verifyIdToken`. The row rules themselves have to
 * refuse it: `private.lf_active_user` (20261211020000_suspension_rls_boundary.sql) checks the auth
 * ban, the profile's `accountStatus` and the session the token was issued for, and wires into
 * `lf_is_member`, `private.lf_ws_role`, `lf_is_platform_admin` and `private.lf_mfa_ok`.
 *
 * This suite drives that gate the way PostgREST does — `role authenticated` + JWT claims GUC —
 * against a real PostgreSQL, through the real suspend/reactivate service.
 */
import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'crypto';
import type { Client } from 'pg';
import { useLiveApiEnv } from './helpers/liveApiServer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

test('the suspension gate is defined once and evaluated once per statement, not per row', () => {
  // the gate itself (20261211020000) — ban, profile suspension, session
  const sql = fs.readFileSync('supabase/migrations/20261211020000_suspension_rls_boundary.sql', 'utf8');
  const mfa = sql.split('function private.lf_mfa_ok(')[1] || '';
  assert.match(mfa, /private\.lf_active_user\(\)/,
    'lf_mfa_ok keeps the gate: two_step_login evaluates it once per statement (InitPlan)');
  assert.match(sql, /banned_until/, 'the gate checks the auth ban');
  assert.match(sql, /accountStatus/, 'the gate checks the profile suspension');
  assert.match(sql, /auth\.sessions/, 'the gate checks the session the token was issued for');

  // 20261211040000 narrows the wiring: no per-row gate in the row-rule helpers (AI#1 perf
  // blocker — ~7x reads), the admin check moves into the policies as an InitPlan subquery,
  // and the one definer authority RPC is gated at its entry instead.
  const once = fs.readFileSync('supabase/migrations/20261211040000_rls_gate_once.sql', 'utf8');
  const bodyOf = (fn: string): string => {
    const start = once.indexOf(`function ${fn}(`);
    assert.ok(start >= 0, `${fn} must be re-issued by the gate-once migration`);
    const rest = once.slice(start);
    const end = rest.search(/\$function\$;|\$\$;/);
    return end >= 0 ? rest.slice(0, end) : rest;
  };
  for (const fn of ['public.lf_is_member', 'private.lf_ws_role', 'private.lf_admin_authority']) {
    assert.ok(!/private\.lf_active_user\(\)/.test(bodyOf(fn)),
      `${fn} must not call the gate per row — two_step_login answers it once per statement`);
  }
  assert.match(bodyOf('public.lf_period_open'), /private\.lf_active_user\(\)/,
    'the definer RPC that consults lf_ws_role is gated once per call');
  assert.match(once, /\(select public\.lf_is_platform_admin\(\)\)/,
    'the admin authority is spelled as an InitPlan subquery in the policies');
});

test('the admin-authority boundary reads current directory state, not the JWT', () => {
  const sql = fs.readFileSync('supabase/migrations/20261211030000_admin_authority_boundary.sql', 'utf8');
  const authority = sql.split('function private.lf_admin_authority(')[1] || '';
  // the suspension gate moved to lf_mfa_ok (once per statement) in 20261211040000; the boundary
  // itself is directory authority only
  assert.match(authority, /public\.admins/, 'authority comes from the admin index');
  assert.match(authority, /public\.users/, 'authority comes from the users role union');
  assert.match(authority, /security definer/, 'the directory read must not recurse through admin_read');
  assert.ok(!/lf_claims\(\)/.test(authority), 'a stale admin claim in an issued JWT must not grant authority');
  // the public entry point stays an invoker wrapper (sec13l: no non-trigger definer in public)
  const wrapper = sql.split('function public.lf_is_platform_admin(')[1] || '';
  assert.match(wrapper, /language sql stable set search_path/, 'the public function is invoker, not definer');
  assert.match(wrapper, /private\.lf_admin_authority\(\)/, 'the row rules still resolve through the public name');
});

describe('E3/P1: the database boundary refuses a suspended person', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const uid = crypto.randomUUID();
  const email = `e3rls.${tag}@example.test`;
  const actor = { uid: crypto.randomUUID(), email: `e3rls-admin.${tag}@example.test` };
  const target = { uid, email };
  const wsId = `ws_e3_rls_${tag}`;
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let client: Client;

  /** One PostgREST-shaped read: JWT claims + `role authenticated`, rolled back every time. */
  const readAsUser = async (claims: Record<string, unknown>): Promise<number> => {
    await client.query('begin');
    try {
      await client.query('set local role authenticated');
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from public.workspaces where id = $1`, [wsId]);
      return rows[0].n;
    } finally {
      await client.query('rollback');
    }
  };

  before(async () => {
    prevEnv = useLiveApiEnv('e3-rls-boundary');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const { Client: PgClient } = await import('pg');
    client = new PgClient({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`,
      [uid, email]);
    await db.collection('users').doc(uid).set({
      uid, email, role: 'client', accountStatus: 'active',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    // Suspension now checks the actor's current directory authority inside the write transaction.
    await db.collection('users').doc(actor.uid).set({
      uid: actor.uid, email: actor.email, role: 'admin', updatedAt: new Date().toISOString(),
    });
    await db.collection('admins').doc(actor.uid).set({
      uid: actor.uid, email: actor.email, isAdmin: true, updatedAt: new Date().toISOString(),
    });
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'E3 RLS Boundary', plan: 'free',
      members: [uid], createdAt: new Date().toISOString(),
    });
  });

  after(async () => {
    if (client) await client.end();
    if (db) {
      await db.pool.query('delete from auth.sessions where user_id = $1::uuid', [uid]);
      await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
      await db.pool.query('delete from public."workspaces" where id = $1', [wsId]);
      await db.pool.query('delete from public."users" where id = any($1::text[])', [[uid, actor.uid]]);
      await db.pool.query('delete from public.admins where id = $1', [actor.uid]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and (data->>'entityId' = $1 or data->>'uid' = $2)`, [uid, actor.uid]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('refuses the direct read while suspended (ban AND profile), restores it on reactivate, and honours the session claim', async () => {
    const { suspendPlatformUser, reactivatePlatformUser } = await import('../server/services/adminIdentityService');
    const claims: Record<string, unknown> = { sub: uid, role: 'authenticated', aal: 'aal2' };

    assert.equal(await readAsUser(claims), 1, 'an active person reads their workspace through PostgREST');

    const suspended = await suspendPlatformUser(db, actor, target, 'Database-boundary suspension drill');
    assert.equal(suspended.enforcement, 'complete');
    assert.equal(await readAsUser(claims), 0, 'a suspended person cannot keep downloading records on an unexpired JWT');

    // the gates are independent: even with the auth ban lifted, the profile suspension still refuses
    await db.pool.query('update auth.users set banned_until = null where id = $1::uuid', [uid]);
    assert.equal(await readAsUser(claims), 0, 'the profile gate refuses even if the auth ban is missing');

    const reactivated = await reactivatePlatformUser(db, actor, target);
    assert.equal(reactivated.enforcement, 'complete');
    assert.equal(await readAsUser(claims), 1, 'reactivation restores the direct read');

    // a token issued for a session that no longer exists dies with it — the same rule
    // verifyIdToken applies to the API (auth/session-revoked)
    const sessionId = crypto.randomUUID();
    assert.equal(await readAsUser({ ...claims, session_id: sessionId }), 0, 'a revoked session refuses its own token');
    await db.pool.query('insert into auth.sessions (id, user_id) values ($1::uuid, $2::uuid)', [sessionId, uid]);
    assert.equal(await readAsUser({ ...claims, session_id: sessionId }), 1, 'the live session reads normally');
  });
});

describe('R1/P1: a demoted administrator loses the RLS admin bypass on an already-issued JWT', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const email = `e3admin.${tag}@example.test`;
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let client: Client;

  /**
   * The RLS platform-admin answer for these (possibly stale) claims, evaluated as the
   * `authenticated` role exactly the way a row-rule would call it.
   */
  const holdsAdminBypass = async (claims: Record<string, unknown>): Promise<boolean> => {
    await client.query('begin');
    try {
      await client.query('set local role authenticated');
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      const { rows } = await client.query<{ a: boolean }>(
        `select public.lf_is_platform_admin() as a`);
      return rows[0].a;
    } finally {
      await client.query('rollback');
    }
  };

  before(async () => {
    prevEnv = useLiveApiEnv('e3-rls-admin');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const { Client: PgClient } = await import('pg');
    client = new PgClient({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`,
      [adminUid, email]);
    await db.collection('users').doc(adminUid).set({
      uid: adminUid, email, role: 'client',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    await db.collection('admins').doc(adminUid).set({
      uid: adminUid, email, isAdmin: true, updatedAt: new Date().toISOString(),
    });
  });

  after(async () => {
    if (client) await client.end();
    if (db) {
      await db.pool.query('delete from public.admins where id = $1', [adminUid]);
      await db.pool.query('delete from public."users" where id = $1', [adminUid]);
      await db.pool.query('delete from auth.users where id = $1::uuid', [adminUid]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('the directory decides, not the admin bit of an unexpired token', async () => {
    // the token was issued while the person was an admin: claims still say so
    const staleClaims: Record<string, unknown> = {
      sub: adminUid, role: 'authenticated', aal: 'aal2',
      app_metadata: { role: 'admin', admin: true },
    };

    assert.equal(await holdsAdminBypass(staleClaims), true, 'a current admin holds the bypass');

    // demotion: the directory drops the index (role stays client) — claims are NOT re-issued
    await db.collection('admins').doc(adminUid).delete();
    assert.equal(await holdsAdminBypass(staleClaims), false,
      'the already-issued admin JWT loses the RLS bypass the moment the directory demotes them');

    // the role union still counts: listPlatformAdmins is index OR users.role
    await db.collection('users').doc(adminUid).update({ role: 'admin' });
    assert.equal(await holdsAdminBypass(staleClaims), true, 'a users.role admin holds the union');
    await db.collection('users').doc(adminUid).update({ role: 'client' });
    assert.equal(await holdsAdminBypass(staleClaims), false, 'removing the role removes the union');

    // and the directory is authoritative again once re-granted
    await db.collection('admins').doc(adminUid).set({
      uid: adminUid, email, isAdmin: true, updatedAt: new Date().toISOString(),
    });
    assert.equal(await holdsAdminBypass(staleClaims), true, 're-granting restores the bypass');
  });
});
