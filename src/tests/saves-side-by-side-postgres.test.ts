/**
 * #1319 ANY-19: companies that save at the same moment must not make each other fail. A save reads the last line of its
 * own history by index, and one that keeps being stopped takes a turn of its own instead of giving up.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import type { Request } from 'express';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { Firestore } from '../server/db/firestore';
import { auditChainHeadSql } from '../server/db/pg/auditChain';
import { waitForOwnTurn } from '../server/db/pg/ownTurn';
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

  test('a save that others keep overtaking takes its turn, and then nobody can overtake it', { timeout: 60_000 }, async () => {
    const { ws } = await books();
    const row = db.doc(`chartAccounts/${ws}-bank`);
    let tries = 0;
    let overtaken = 0;
    // another save that changes what this one read, and writes the history as every save does
    const overtake = async () => {
      const other = await db.pool.connect();
      try {
        await other.query('begin');
        await other.query("set local lock_timeout = '200ms'");
        await other.query(`insert into public."auditLogs" (id, data) values ($1, $2)`, [randomUUID(), { workspaceId: ws, action: 'NOTE' }]);
        await other.query(`update public."chartAccounts" set data = data || jsonb_build_object('name', $2::text) where id = $1`, [`${ws}-bank`, `Checking ${tries}`]);
        await other.query('commit');
        overtaken += 1;
      } catch (err) {
        await other.query('rollback');
        assert.equal((err as { code?: string }).code, '55P03', 'only the wait for the turn may stop it');
      } finally { other.release(); }
    };
    await db.runTransaction(async tx => {
      tries += 1;
      const now = await tx.get(row);
      await overtake();
      tx.update(row, { name: `${now.data()?.name} (saved)` });
      tx.set(db.doc(`auditLogs/${randomUUID()}`), { workspaceId: ws, action: 'NOTE' });
    });
    assert.equal(tries, 7, 'six tries beside the others, then its own turn');
    assert.equal(overtaken, 6);
    assert.equal((await row.get()).data()?.name, 'Checking 6 (saved)', 'nothing the others saved is lost');
  });

  test('a save without a history line never holds up the others', { timeout: 60_000 }, async t => {
    const { ws } = await books();
    const row = db.doc(`chartAccounts/${ws}-bank`);
    const seen: string[] = [];
    const connect = db.pool.connect.bind(db.pool) as () => Promise<import('pg').PoolClient>;
    const spy = t.mock.method(db.pool, 'connect', (async () => {
      const client = await connect();
      return new Proxy(client, { get(target, key) {
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { if (key === 'query') seen.push(String(args[0])); return (value as (...rest: unknown[]) => unknown).apply(target, args); };
      } });
    }) as never);
    const other = new Firestore({ connectionString: url, max: 1 });
    try {
      let tries = 0;
      await assert.rejects(db.runTransaction(async tx => {
        tries += 1;
        await tx.get(row);
        await other.pool.query(`update public."chartAccounts" set data = data || jsonb_build_object('name', $2::text) where id = $1`, [`${ws}-bank`, `Checking ${tries}`]);
        tx.update(row, { name: 'mine' });
      }), /conflicted with another write/);
      assert.equal(tries, 8);
      assert.equal(seen.some(sql => sql.startsWith('lock table')), false);
    } finally { spy.mock.restore(); await other.terminate(); }
  });

  test('a turn that does not come in time is given up, and the save goes on beside the others', { timeout: 30_000 }, async () => {
    const [busy, waiting] = [await db.pool.connect(), await db.pool.connect()];
    try {
      await busy.query('begin');
      await busy.query('lock table public."auditLogs" in row exclusive mode');
      await waiting.query('begin isolation level serializable');
      await waitForOwnTurn(waiting);
      assert.equal((await waiting.query<{ ok: number }>('select 1 as ok')).rows[0].ok, 1, 'the transaction can still be used');
    } finally {
      for (const client of [waiting, busy]) { await client.query('rollback'); client.release(); }
    }
  });

  test('the last history line is found by index, without reading or sorting the rest', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      await client.query('set local enable_sort = off');
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`explain ${auditChainHeadSql('public."auditLogs"')}`, ['any-company']);
      const plan = rows.map(row => row['QUERY PLAN']).join('\n');
      assert.match(plan, /auditLogs_ws_seq_idx/);
      assert.doesNotMatch(plan, /Sort/);
    } finally { await client.query('rollback'); client.release(); }
  });
});
