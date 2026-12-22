/**
 * #1335 review AI#1 (perf blocker): the suspension gate and the platform-admin authority must be
 * evaluated ONCE per statement, never per row.
 *
 * 20261211020000 wired `private.lf_active_user()` into the row-rule helpers, which run per row
 * inside every member_read policy — measured ~7x (2.4s -> 18s on 20k rows). 20261211040000 keeps
 * the gate only in `lf_mfa_ok` (restrictive `two_step_login`, evaluated once) and spells the admin
 * check as an uncorrelated `(select public.lf_is_platform_admin())` subquery, which PostgreSQL
 * plans as an InitPlan. This test pins both the plan shape and a loose wall-clock bound so the
 * regression cannot come back silently.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Client } from 'pg';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('RLS gates evaluate once per statement (AI#1 perf)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const uid = crypto.randomUUID();
  const ws = `ws_gateonce_${crypto.randomBytes(3).toString('hex')}`;
  const ROWS = 2000;
  let prevEnv: Record<string, string | undefined> = {};
  let client: Client;

  before(async () => {
    prevEnv = { ...process.env };
    const { default: pg } = await import('pg');
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    await client.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`,
      [uid, `gateonce.${uid.slice(0, 8)}@example.test`]);
    await client.query(
      `insert into public."users" (id, data) values ($1, $2::jsonb)`,
      [uid, JSON.stringify({ uid, email: `gateonce.${uid.slice(0, 8)}@example.test`, role: 'client' })]);
    await client.query(
      `insert into public.workspaces (id, data) values ($1, $2::jsonb)`,
      [ws, JSON.stringify({ uid, name: 'Gate Once', currency: 'USD', members: [uid], plan: 'free' })]);
    const rows: string[] = [];
    for (let i = 0; i < ROWS; i++) {
      rows.push(`('go${i}', '{"workspaceId":"${ws}","name":"Vendor ${i}"}'::jsonb)`);
    }
    await client.query(`insert into public.vendors (id, data) values ${rows.join(',')}`);
  });

  after(async () => {
    if (client) {
      await client.query('delete from public.vendors where workspace_id = $1', [ws]);
      await client.query('delete from public.workspaces where id = $1', [ws]);
      await client.query('delete from public."users" where id = $1', [uid]);
      await client.query('delete from auth.users where id = $1::uuid', [uid]);
      await client.end();
    }
    process.env = prevEnv;
  });

  it('plans both gates as InitPlan and keeps per-row work to the membership lookup alone', async () => {
    const claims = JSON.stringify({ sub: uid, role: 'authenticated', app_metadata: {}, session_id: null });
    await client.query('begin');
    await client.query(`set local role authenticated`);
    await client.query(`set local request.jwt.claims = '${claims}'`);
    try {
      const ex = await client.query(`explain (costs off) select count(*) from public.vendors`);
      const plan = ex.rows.map(r => r['QUERY PLAN'] as string);
      const text = plan.join('\n');
      const initPlans = plan.filter(l => l.includes('InitPlan')).length;
      assert.ok(initPlans >= 2,
        `two_step_login + the admin subquery must both be InitPlan, got ${initPlans}: ${text}`);
      const filters = plan.filter(l => l.includes('Filter:')).join('\n');
      // vendors: only the people who may change them read the full row (#1029), so the lookup asks for the role
      assert.ok(filters.includes('lf_ws_role') && !filters.includes('lf_can_write'),
        `per-row work stays the membership lookup: ${text}`);
      for (const perRowLeak of ['lf_active_user', 'lf_admin_authority', 'lf_is_platform_admin']) {
        assert.ok(!filters.includes(perRowLeak),
          `${perRowLeak} must not run per row (InitPlan only): ${text}`);
      }

      // the timing check AI#1 asked for: 2000 rows must read well inside the old per-row cost
      const t0 = Date.now();
      const r = await client.query('select count(*) from public.vendors');
      const ms = Date.now() - t0;
      assert.equal(r.rows[0].count, String(ROWS));
      assert.ok(ms < 5000, `2000-row gated read took ${ms}ms — the per-row gate is back`);
    } finally {
      await client.query('rollback');
    }
  });
});
