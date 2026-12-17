/**
 * S-01: true PostgreSQL transaction and RLS contract checks. This suite MUST
 * run with LF_TEST_DATABASE_URL pointing to a disposable, migrated test DB.
 */
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { SharedRateLimiter } from '../server/middleware/sharedRateLimiter';

const url = process.env.LF_TEST_DATABASE_URL;
const workspaceId = `rl_test_${randomBytes(8).toString('hex')}`;

describe('S-01 shared PostgreSQL limiter', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let first: Firestore;
  let second: Firestore;
  before(async () => {
    first = new Firestore({ connectionString: url, max: 12 });
    second = new Firestore({ connectionString: url, max: 12 });
    const check = await first.pool.query(
      'select table_name from public.lf_rules where table_name = $1',
      ['rateLimitEntries'],
    );
    assert.equal(check.rows.length, 1, 'server adapter registry must include rateLimitEntries');
  });
  after(async () => {
    if (first) {
      await first.pool.query('delete from public."rateLimitEntries" where workspace_id = $1', [workspaceId]);
      await first.terminate();
    }
    if (second) await second.terminate();
  });

  test('20 concurrent requests across instances allow exactly five', async () => {
    const config = { keyPrefix: 's01-concurrency', windowMs: 60_000, max: 5 };
    // the window is the wall-clock minute: requests that straddle its end land in two windows and five more are
    // allowed (one CI run saw 6), so start well inside a window
    const intoWindow = Date.now() % config.windowMs;
    if (intoWindow > config.windowMs - 5_000) await new Promise(r => setTimeout(r, config.windowMs - intoWindow + 50));
    const a = new SharedRateLimiter(config, first);
    const b = new SharedRateLimiter(config, second);
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      (i % 2 ? a : b).checkAndIncrement('same-user', workspaceId)));
    assert.equal(outcomes.filter(v => v.allowed).length, 5);
    assert.equal(outcomes.filter(v => !v.allowed).length, 15);
    assert.ok(outcomes.every(v => v.limit === 5));
    const [stored] = (await first.pool.query<{ data: { count: number }; id: string }>(
      'select id, data from public."rateLimitEntries" where workspace_id = $1',
      [workspaceId],
    )).rows;
    assert.equal(stored.data.count, 5);
    assert.match(stored.id, /^rl_[a-f0-9]{64}$/);
    assert.ok(!stored.id.includes('same-user'), 'no identifier in document id');
  });

  test('different namespaces, workspaces and identifiers remain separate', async () => {
    const a = new SharedRateLimiter({ keyPrefix: 's01-scope', windowMs: 60_000, max: 1 }, first);
    const b = new SharedRateLimiter({ keyPrefix: 's01-other', windowMs: 60_000, max: 1 }, second);
    assert.equal((await a.checkAndIncrement('u1', workspaceId)).allowed, true);
    assert.equal((await a.checkAndIncrement('u1', workspaceId)).allowed, false);
    assert.equal((await a.checkAndIncrement('u2', workspaceId)).allowed, true);
    assert.equal((await b.checkAndIncrement('u1', workspaceId)).allowed, true);
    assert.equal((await a.checkAndIncrement('u1', workspaceId + '_other')).allowed, true);
    await first.pool.query('delete from public."rateLimitEntries" where workspace_id = $1', [workspaceId + '_other']);
  });

  test('browser and sandbox roles cannot read live counters', async () => {
    const policies = await first.pool.query(
      "select policyname, cmd, permissive, roles::text[] as roles from pg_policies where schemaname = 'public' and tablename = 'rateLimitEntries'",
    );
    assert.deepEqual(policies.rows, [{ policyname: 'sandbox_no_live_read', cmd: 'SELECT', permissive: 'RESTRICTIVE', roles: ['lf_sandbox'] }]);
    const rel = await first.pool.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'public."rateLimitEntries"'::regclass`,
    );
    assert.equal(rel.rows[0].relrowsecurity, true);
    const permissions = await first.pool.query(
      `select has_table_privilege('anon', 'public."rateLimitEntries"', 'SELECT,INSERT,UPDATE,DELETE') as anon,
       has_table_privilege('authenticated', 'public."rateLimitEntries"', 'SELECT,INSERT,UPDATE,DELETE') as member,
       has_any_column_privilege('lf_sandbox', 'public."rateLimitEntries"', 'SELECT') as sandbox`,
    );
    assert.deepEqual(permissions.rows, [{ anon: false, member: false, sandbox: false }]);
  });

  test('M3: a refund gives back exactly one use, across instances, and never goes below zero', async () => {
    const config = { keyPrefix: 'm3-refund', windowMs: 60_000, max: 10 };
    const intoWindow = Date.now() % config.windowMs;
    if (intoWindow > config.windowMs - 5_000) await new Promise(r => setTimeout(r, config.windowMs - intoWindow + 50));
    const a = new SharedRateLimiter(config, first);
    const b = new SharedRateLimiter(config, second);
    // 20 parallel sign-ins, every other one a success that gives its slot back: the 10 wrong ones fill
    // the cap exactly, whichever order they commit in
    const outcomes = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
      const limiter = i % 2 ? a : b;
      const slot = await limiter.checkAndIncrement('email:m3@example.test', workspaceId);
      if (slot.allowed && i % 4 < 2) await limiter.refund('email:m3@example.test', slot.resetTime, workspaceId);
      return slot.allowed;
    }));
    assert.equal(outcomes.filter(Boolean).length >= 10, true);
    // this test's own counter, by its key: another test's row in the same workspace never stands in for it
    const target = `rl_${createHash('sha256').update(JSON.stringify([config.keyPrefix, workspaceId, 'email:m3@example.test'])).digest('hex')}`;
    const read = async () => (await first.pool.query<{ data: { count: number } }>(
      `select data from public."rateLimitEntries" where id = $1`, [target],
    )).rows[0]?.data.count;
    const before = await read();
    const kept = outcomes.filter((ok, i) => ok && i % 4 >= 2).length;
    assert.equal(before, kept, `the count should equal the ${kept} uses kept`);
    // a refund for a window that already ended does nothing; one far past zero stays at zero
    await a.refund('email:m3@example.test', 0, workspaceId);
    assert.equal(await read(), before);
    for (let i = 0; i < kept + 3; i++) await b.refund('email:m3@example.test', Math.floor(Date.now() / 60_000) * 60_000 + 60_000, workspaceId);
    assert.equal(await read(), 0);
    assert.equal((await a.checkAndIncrement('email:m3@example.test', workspaceId)).remaining, 9);
  });
});
