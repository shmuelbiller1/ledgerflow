/**
 * Who may edit budgets, on real PostgreSQL and the real HTTP app: the saved choice and the budgets themselves are
 * read back from the tables, and a browser role cannot change the choice. The rules in detail: budget-editors.test.ts.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, readDoc, request, restoreEnv, saveEnv, setTestEnv, startServer, type Db,
} from './helpers/secHarness';

const MIGRATION = 'supabase/migrations/20261222100000_workspace_budget_editors.sql';

describe('budget editors on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_budget_${tag}`;
  const otherWs = `ws_budget_other_${tag}`;
  const guardedWs = `ws_budget_guard_${tag}`;
  const people = { owner: crypto.randomUUID(), accountant: crypto.randomUUID(), bookkeeper: crypto.randomUUID(), viewer: crypto.randomUUID(), outsider: crypto.randomUUID() };
  type Person = keyof typeof people;
  const tokens = {} as Record<Person, string>;
  const savedEnv = saveEnv();
  let db: Db;
  let server: Server | undefined;
  let base = '';

  const run = async (person: Person, command: string, body: Record<string, unknown>, workspaceId = ws) => {
    const result = await request(base, 'POST', `/api/v1/commands/${command}`, tokens[person], { workspaceId, input: body });
    return result.status < 300 ? 'ok' : `${result.status} ${(result.json as { code?: string }).code}`;
  };
  const line = (amountCents: number, id = `${ws}_b1`) =>
    ({ id, targetId: `${ws}_rent`, targetType: 'account', amountCents, period: 'monthly', startDate: '2026-11-01' });
  const inline = (amountCents: number) => ({ collection: 'budgets', id: `${ws}_b1`, fields: { amountCents } });
  const amount = async () => (await readDoc(db)('budgets', `${ws}_b1`))?.amountCents;
  const choice = async (workspaceId = ws) => (await readDoc(db)('workspaces', workspaceId))?.budgetEditors;

  before(async () => {
    setTestEnv('budget-editors');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server');
    db = getDb();
    for (const [name, uid] of Object.entries(people)) {
      const email = `${name}_${tag}@budget.test`;
      await insertUser(db, uid, email);
      tokens[name as Person] = await mintJwt(uid, email);
    }
    await makeWorkspace(db, ws, 'Budget Books', people.owner, {
      [people.owner]: 'owner', [people.accountant]: 'accountant', [people.bookkeeper]: 'bookkeeper', [people.viewer]: 'viewer',
    });
    await makeWorkspace(db, otherWs, 'Other Books', people.outsider, { [people.outsider]: 'owner' });
    await makeAccount(db, `${ws}_rent`, ws, '6100', 'Rent', 'Expense', 'Operating Expenses');
    ({ server, base } = await startServer(createApp));
    await db.collection('budgets').doc(`${ws}_b1`).set({ ...line(1000), workspaceId: ws, uid: people.owner });
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) await db.pool.query('delete from public.budgets where workspace_id = any($1)', [[ws, otherWs]]);
    restoreEnv(savedEnv);
  });

  it('refuses everyone but the owner until the owner allows it, and again after the owner takes it back', async () => {
    const refuseAll = async (staff: Person[], expected: number) => {
      for (const person of staff) {
        assert.equal(await run(person, 'budget.save', line(777)), '403 ROLE_REQUIRED', `${person} save`);
        assert.equal(await run(person, 'record.fields', inline(777)), '403 ROLE_REQUIRED', `${person} inline edit`);
        assert.equal(await run(person, 'budget.delete', { id: `${ws}_b1` }), '403 ROLE_REQUIRED', `${person} delete`);
      }
      assert.equal(await amount(), expected);
    };
    await refuseAll(['accountant', 'bookkeeper', 'viewer'], 1000);
    assert.equal(await run('bookkeeper', 'workspace.budgeteditors', { budgetEditors: 'bookkeepers' }), '403 ROLE_REQUIRED');
    assert.equal(await choice(), undefined);

    assert.equal(await run('owner', 'workspace.budgeteditors', { budgetEditors: 'bookkeepers' }), 'ok');
    assert.equal(await choice(), 'bookkeepers');
    assert.equal(await run('accountant', 'budget.save', line(2000)), 'ok');
    assert.equal(await amount(), 2000);
    assert.equal(await run('bookkeeper', 'record.fields', inline(3000)), 'ok');
    assert.equal(await amount(), 3000);
    await refuseAll(['viewer'], 3000);

    assert.equal(await run('owner', 'workspace.budgeteditors', { budgetEditors: 'owners' }), 'ok');
    assert.equal(await choice(), 'owners');
    await refuseAll(['accountant', 'bookkeeper', 'viewer'], 3000);
  });

  it('an owner of other books changes neither the choice nor a budget here, even when their own books allow it', async () => {
    assert.equal(await run('outsider', 'workspace.budgeteditors', { budgetEditors: 'bookkeepers' }, otherWs), 'ok');
    const before = [await choice(), await amount()];
    assert.match(await run('outsider', 'workspace.budgeteditors', { budgetEditors: 'bookkeepers' }), /^403 /);
    assert.match(await run('outsider', 'budget.save', line(5)), /^403 /);
    // the same budget id, sent through the outsider's own books
    assert.notEqual(await run('outsider', 'budget.save', line(5), otherWs), 'ok');
    assert.notEqual(await run('outsider', 'record.fields', inline(5), otherWs), 'ok');
    assert.notEqual(await run('outsider', 'budget.delete', { id: `${ws}_b1` }, otherWs), 'ok');
    assert.deepEqual([await choice(), await amount()], before);
  });

  it('a save already under way when the owner takes the permission away starts over and is refused', async () => {
    assert.equal(await run('owner', 'workspace.budgeteditors', { budgetEditors: 'bookkeepers' }), 'ok');
    const before = await amount();
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query(`update public.workspaces set data = data || '{"budgetEditors":"owners"}'::jsonb where id = $1`, [ws]);
      // The same transaction holds the budget row, so the save has read the old choice and then has to wait.
      await client.query('update public.budgets set data = data where id = $1', [`${ws}_b1`]);
      const { rows: [{ pid }] } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
      const save = run('bookkeeper', 'budget.save', line(9999));
      // The save must really be waiting on this transaction, or the test proves nothing.
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        const { rows } = await db.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        waiting = rows.length > 0;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
      }
      await client.query('commit');
      assert.equal(await save, '403 ROLE_REQUIRED');
      assert.ok(waiting, 'the save was waiting inside its transaction');
    } finally {
      await client.query('rollback');
      client.release();
    }
    assert.equal(await amount(), before);
  });

  it('a browser cannot change the choice: not with the table grants, and not past the row guard', async () => {
    const client = await db.pool.connect();
    const asOwner = async (patch: Record<string, unknown>) => {
      await client.query('set local role authenticated');
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: people.owner, role: 'authenticated', aal: 'aal2' })]);
      return client.query('update public.workspaces set data = data || $2::jsonb where id = $1', [guardedWs, JSON.stringify(patch)]);
    };
    const attempt = async (patch: Record<string, unknown>, setup: string[] = []) => {
      await client.query('begin');
      try {
        for (const sql of setup) await client.query(sql);
        return (await asOwner(patch)).rowCount;
      } finally {
        await client.query('rollback');
      }
    };
    try {
      // only fields a browser may hold, so the guard has nothing else to refuse
      await client.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)',
        [guardedWs, JSON.stringify({ uid: people.owner, name: 'Guarded Books', currency: 'USD', budgetEditors: 'owners' })]);
      await assert.rejects(attempt({ budgetEditors: 'bookkeepers' }), { code: '42501' });
      // Give the browser role the table and take the policies away, so only lf_guard is left to refuse it.
      const open = ['alter table public.workspaces disable row level security', 'grant update on public.workspaces to authenticated'];
      assert.equal(await attempt({ name: 'Renamed' }, open), 1, 'the guard lets an ordinary field through');
      await assert.rejects(attempt({ budgetEditors: 'bookkeepers' }, open), { code: '42501', message: /budgetEditors/ });
    } finally {
      client.release();
    }
    assert.equal(await choice(guardedWs), 'owners');
  });

  it('the migration teaches the row guard the field once, however often it runs', async () => {
    const client = await db.pool.connect();
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    const count = async () => (await client.query<{ a: number; i: number }>(`select cardinality(array_positions(allowed_keys, 'budgetEditors')) a,
      cardinality(array_positions(immutable_keys, 'budgetEditors')) i from public.lf_rules where table_name = 'workspaces'`)).rows[0];
    try {
      await client.query('begin');
      await client.query(`update public.lf_rules set allowed_keys = array_remove(allowed_keys, 'budgetEditors'),
        immutable_keys = array_remove(immutable_keys, 'budgetEditors') where table_name = 'workspaces'`);
      assert.deepEqual(await count(), { a: 0, i: 0 });
      await client.query(sql);
      await client.query(sql);
      assert.deepEqual(await count(), { a: 1, i: 1 });
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
