/**
 * #1319 ANY-19: companies that save at the same moment must not make each other fail. A save reads the last line of its
 * own history by index, and one that keeps being stopped takes a turn of its own instead of giving up.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { Firestore } from '../server/db/firestore';
import { auditChainHeadSql } from '../server/db/pg/auditChain';
import { beginBesideOthers, beginOwnTurn } from '../server/db/pg/ownTurn';
import { runRegisteredCommand } from '../server/utils/commandExecutor';

const url = process.env.LF_TEST_DATABASE_URL;
const BOOKS = 24;

describe('Saves of different companies side by side (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  before(() => { db = new Firestore({ connectionString: url, max: BOOKS }); });
  after(async () => {
    for (const table of ['auditLogs', 'outboxEvents', 'idempotencyKeys', 'transactions', 'chartAccounts']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [made]);
    }
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  async function books() {
    const ws = randomUUID();
    made.push(ws);
    await db.doc(`workspaces/${ws}`).create({ uid: `${ws}-owner`, name: 'Side by side', currency: 'USD', timezone: 'UTC', members: [`${ws}-owner`], roles: { [`${ws}-owner`]: 'owner' } });
    await db.doc(`chartAccounts/${ws}-bank`).create({ workspaceId: ws, name: 'Checking', type: 'asset', category: 'Cash' });
    await db.doc(`chartAccounts/${ws}-supplies`).create({ workspaceId: ws, name: 'Supplies', type: 'expense', category: 'Expense' });
    const save = async () => {
      const id = randomUUID();
      const path = '/api/v1/commands/journal.create';
      const input = { transaction: { id, workspaceId: ws, date: '2026-10-18', description: 'Paper', currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
        totalAmountCents: 5000, lines: [{ accountId: `${ws}-supplies`, amountCents: 5000 }, { accountId: `${ws}-bank`, amountCents: -5000 }] } };
      const req = { method: 'POST', url: path, originalUrl: path, headers: {}, params: {}, query: {}, body: { workspaceId: ws, input }, user: { uid: `${ws}-owner`, email: 'owner@example.test', aal: 'aal1' } } as unknown as Request;
      return runRegisteredCommand(req, { definition: commandRegistry.get('journal.create')!, workspaceId: ws, input }, { getDb: () => db });
    };
    return { ws, save };
  }

  test(`${BOOKS} companies save three entries each at the same time: every save is kept and every history is whole`, { timeout: 120_000 }, async () => {
    const all = await Promise.all(Array.from({ length: BOOKS }, books));
    const results = (await Promise.all(all.map(async row => [await row.save(), await row.save(), await row.save()]))).flat();
    assert.deepEqual(results.filter(result => !result.ok), []);
    for (const { ws } of all) {
      const { rows } = await db.pool.query<{ seq: number }>(`select (data->>'seq')::int as seq from public."auditLogs" where workspace_id = $1 and data ? 'seq' order by 1`, [ws]);
      assert.deepEqual(rows.map(row => row.seq), rows.map((_, i) => i + 1), 'one unbroken history, no number twice');
      assert.ok(rows.length >= 3);
    }
  });

  /** Every statement a transaction of `db` sends while `work` runs. */
  async function statements(t: TestContext, work: (seen: string[]) => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    const connect = db.pool.connect.bind(db.pool) as () => Promise<PoolClient>;
    const spy = t.mock.method(db.pool, 'connect', (async (done?: unknown) => {
      // a single query of the pool asks with a callback; it is no part of a transaction
      if (done) return (connect as unknown as (cb: unknown) => unknown)(done);
      const client = await connect();
      return new Proxy(client, { get(target, key) {
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { if (key === 'query') seen.push(String(args[0])); return (value as (...rest: unknown[]) => unknown).apply(target, args); };
      } });
    }) as never);
    try { await work(seen); } finally { spy.mock.restore(); }
    return seen;
  }
  const isTurn = (sql: string) => sql.startsWith('lock table') && sql.includes('in exclusive mode');

  test('a save that others keep overtaking takes its turn, and then nobody can overtake it', { timeout: 60_000 }, async t => {
    const { ws } = await books();
    const row = db.doc(`chartAccounts/${ws}-bank`);
    const others = new Firestore({ connectionString: url, max: 1 });
    let tries = 0;
    let last = '';
    // another save that changes what this one read
    const overtake = async (inTurn: boolean) => {
      const other = await others.pool.connect();
      try {
        // a save without a history line, as background work makes them
        await other.query(`begin isolation level serializable; ${inTurn ? "set local lock_timeout = '200ms';" : ''} lock table public."auditLogs" in row share mode`);
        await other.query(`update public."chartAccounts" set data = data || jsonb_build_object('name', $2::text) where id = $1`, [`${ws}-bank`, `Checking ${tries}`]);
        await other.query('commit');
        assert.equal(inTurn, false, 'nobody saves during a turn');
        last = `Checking ${tries}`;
      } catch (err) {
        await other.query('rollback');
        if (!inTurn || (err as { code?: string }).code !== '55P03') throw err;
      } finally { other.release(); }
    };
    try {
      await statements(t, async seen => {
        await db.runTransaction(async tx => {
          tries += 1;
          const inTurn = isTurn(seen.findLast(sql => sql.startsWith('begin') || isTurn(sql)) || '');
          const now = await tx.get(row);
          await overtake(inTurn);
          tx.update(row, { name: `${now.data()?.name} (saved)` });
          tx.set(db.doc(`auditLogs/${randomUUID()}`), { workspaceId: ws, action: 'NOTE' });
        });
      });
    } finally { await others.terminate(); }
    assert.ok(tries === 7 || tries === 8, `six tries beside the others, then its own turn (${tries})`);
    assert.equal((await row.get()).data()?.name, `${last} (saved)`, 'nothing the others saved is lost');
  });

  test('a turn does not get stuck on another save of the same company', { timeout: 60_000 }, async () => {
    // On a busy database the other save can itself be stopped and tried again (40001), so the turn comes before it.
    // Only a run in which the other save was not stopped says anything about the turn.
    let clean = false;
    for (let run = 1; run <= 20 && !clean; run++) {
      const { ws } = await books();
      let reached: () => void = () => {};
      const midway = new Promise<void>(resolve => { reached = resolve; });
      let otherTries = 0;
      let otherFailed: unknown = null;
      // the other save holds the company's place in the history and has not written its line yet
      const other = db.runTransaction(async tx => {
        otherTries += 1;
        const head = await tx.nextAuditChainHead(ws, '0');
        reached();
        await new Promise(resolve => setTimeout(resolve, 300));
        tx.set(db.doc(`auditLogs/${randomUUID()}`), { workspaceId: ws, action: 'NOTE', ...head, entryHash: 'a' });
      }).catch(err => { otherFailed = err; reached(); });
      await midway;
      const client = await db.pool.connect();
      let hash: string | undefined;
      try {
        await beginOwnTurn(client, 10_000);
        await client.query('select pg_advisory_xact_lock(hashtext($1))', [`lf_audit_chain:${ws}`]);
        const { rows } = await client.query<{ hash: string }>(auditChainHeadSql('public."auditLogs"'), [ws]);
        hash = rows[0]?.hash;
      } finally { await client.query('rollback'); client.release(); }
      await other;
      if (otherTries === 1 && otherFailed === null) {
        assert.equal(hash, 'a', 'the turn began after the other save, and sees it');
        clean = true;
      }
    }
    assert.ok(clean, 'the other save was not stopped in at least one run');
  });

  test('a save without a history line never holds up the others', { timeout: 60_000 }, async t => {
    const { ws } = await books();
    const row = db.doc(`chartAccounts/${ws}-bank`);
    const other = new Firestore({ connectionString: url, max: 1 });
    let tries = 0;
    try {
      const seen = await statements(t, () => assert.rejects(db.runTransaction(async tx => {
        tries += 1;
        await tx.get(row);
        await other.pool.query(`update public."chartAccounts" set data = data || jsonb_build_object('name', $2::text) where id = $1`, [`${ws}-bank`, `Checking ${tries}`]);
        tx.update(row, { name: 'mine' });
      }), /conflicted with another write/));
      assert.equal(tries, 8);
      assert.equal(seen.some(isTurn), false);
    } finally { await other.terminate(); }
  });

  test("a person's command takes its turn too when it writes no history line, as the accounts of a new company do", { timeout: 60_000 }, async t => {
    let ws = '';
    const others = new Firestore({ connectionString: url, max: 1 });
    const template = commandRegistry.get('workspace.applytemplate')!;
    let tries = 0;
    // another save changes one of the accounts this one replaces, in every try beside the others
    const overtaken = { ...template, async handler(ctx: never, tx: never, input: never) {
      tries += 1;
      await (tx as { get(ref: unknown): Promise<unknown> }).get(db.doc(`chartAccounts/${ws}-bank`));
      if (tries <= 6) await others.pool.query(`update public."chartAccounts" set data = data || jsonb_build_object('name', $2::text) where id = $1`, [`${ws}-bank`, `Name ${tries}`]);
      return (template.handler as (...args: unknown[]) => Promise<unknown>)(ctx, tx, input);
    } } as unknown as typeof template;
    const path = '/api/v1/commands/workspace.applytemplate';
    const send = (key?: string) => runRegisteredCommand({ method: 'POST', url: path, originalUrl: path, headers: key ? { 'idempotency-key': key } : {}, params: {}, query: {},
      body: { workspaceId: ws, input: { templateId: 'service' } }, user: { uid: `${ws}-owner`, email: 'owner@example.test', aal: 'aal1' } } as unknown as Request,
    { definition: overtaken, workspaceId: ws, input: { templateId: 'service' } }, { getDb: () => db });
    try {
      for (const key of [undefined, randomUUID()]) {
        tries = 0;
        ({ ws } = await books());
        const seen = await statements(t, async () => { const result = await send(key); assert.equal(result.ok, true, JSON.stringify(result)); });
        // on a busy database the wait for the first turn can run out; a save has two
        const turns = seen.filter(isTurn).length;
        assert.ok((tries === 7 || tries === 8) && (turns === 1 || turns === 2), `six tries beside the others, then its own turn (${tries} tries, ${turns} turns)`);
      }
    } finally { await others.terminate(); }
  });

  test('a turn that does not come in time is given up, and the save goes on beside the others', { timeout: 30_000 }, async () => {
    const [busy, waiting] = [await db.pool.connect(), await db.pool.connect()];
    try {
      await beginBesideOthers(busy);
      await beginOwnTurn(waiting, 100);
      const { rows } = await waiting.query<{ level: string; wait: string }>("select current_setting('transaction_isolation') as level, current_setting('lock_timeout') as wait");
      assert.deepEqual(rows[0], { level: 'serializable', wait: (await busy.query<{ lock_timeout: string }>('show lock_timeout')).rows[0].lock_timeout });
    } finally {
      for (const client of [waiting, busy]) { await client.query('rollback'); client.release(); }
    }
  });

  test('a database role that may only read or add lines goes on beside the others', { timeout: 30_000 }, async () => {
    const role = `lf_adds_only_${randomUUID().slice(0, 8)}`;
    const client = await db.pool.connect();
    // GRANT and DROP OWNED change the shared rows of the schema and table in the database catalogs.
    // Another test group doing the same at the same moment can get "tuple concurrently updated" (XX000).
    const aclLock = 'lf_saves_side_by_side_role_acl';
    let locked = false;
    try {
      await client.query('select pg_advisory_lock(hashtext($1))', [aclLock]);
      locked = true;
      await client.query(`create role ${role}`);
      await client.query(`grant usage on schema public to ${role}`);
      for (const rights of ['select', 'insert']) {
        await client.query(`grant ${rights} on public."auditLogs" to ${role}`);
        await client.query(`set role ${role}`);
        for (const begin of [beginBesideOthers, beginOwnTurn]) {
          await begin(client);
          assert.equal((await client.query<{ level: string }>("select current_setting('transaction_isolation') as level")).rows[0].level, 'serializable');
          await client.query('rollback');
        }
        await client.query('reset role');
      }
    } finally {
      try {
        await client.query('rollback');
        await client.query('reset role');
        await client.query(`drop owned by ${role}`);
        await client.query(`drop role ${role}`);
      } finally {
        if (locked) await client.query('select pg_advisory_unlock(hashtext($1))', [aclLock]).catch(() => {});
        client.release();
      }
    }
  });

  test('a session the database ends in the middle of a save fails that save, not the server', { timeout: 30_000 }, async () => {
    const stopped = new Firestore({ connectionString: url, max: 1 });
    try {
      await assert.rejects(stopped.runTransaction(async tx => {
        await tx.readRows("select set_config('idle_in_transaction_session_timeout', '50', true)", []);
        await new Promise(resolve => setTimeout(resolve, 400));
        await tx.readRows('select 1', []);
      }));
      assert.equal((await stopped.pool.query<{ ok: number }>('select 1 as ok')).rows[0].ok, 1, 'the next save gets a new session');
    } finally { await stopped.terminate(); }
  });

  test('the last history line is found by index for companies of every size', { timeout: 60_000 }, async () => {
    const client = await db.pool.connect();
    try {
      // a copy with its indexes, so other tests' rows and saves are left alone
      await client.query('create temp table history (like public."auditLogs" including all)');
      await client.query(`insert into history (id, data) select w || '-' || n, jsonb_build_object('workspaceId', 'company-' || w, 'seq', n, 'entryHash', md5(n::text), 'note', repeat('x', 600))
        from generate_series(1, 300) w, generate_series(1, case when w = 1 then 5000 else 200 end) n`);
      await client.query('analyze history');
      for (const company of ['company-1', 'company-7', 'company-unknown']) {
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`explain ${auditChainHeadSql('history')}`, [company]);
        const plan = rows.map(row => row['QUERY PLAN']).join('\n');
        assert.match(plan, /Index Scan/, company);
        assert.doesNotMatch(plan, /Sort|Bitmap|Seq Scan/, `${company}: the rest of the history is not read\n${plan}`);
      }
    } finally { await client.query('drop table if exists history'); client.release(); }
  });
});
