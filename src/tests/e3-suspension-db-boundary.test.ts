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

test('the database-boundary suspension gate is wired into the row-rule helpers', () => {
  const sql = fs.readFileSync('supabase/migrations/20261211020000_suspension_rls_boundary.sql', 'utf8');
  for (const fn of ['public.lf_is_member', 'private.lf_ws_role', 'public.lf_is_platform_admin', 'private.lf_mfa_ok']) {
    const body = sql.split(`function ${fn}(`)[1] || '';
    assert.match(body, /private\.lf_active_user\(\)/, `${fn} must call the suspension gate`);
  }
  assert.match(sql, /banned_until/, 'the gate checks the auth ban');
  assert.match(sql, /accountStatus/, 'the gate checks the profile suspension');
  assert.match(sql, /auth\.sessions/, 'the gate checks the session the token was issued for');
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
      await db.pool.query('delete from public."users" where id = $1', [uid]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'entityId' = $1`, [uid]);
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
