/**
 * #1470 H10: drafts of unrelated workspaces must not stop each other, and what that rests on: a draft-only batch
 * reads one snapshot, cannot write the live books, touches only the tables its own steps wrote, and still keeps the
 * workspace's storage limit when two drafts are saved at once.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { PoolClient } from 'pg';
import type { UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { Firestore } from '../server/db/firestore';
import { sandboxBatch } from '../server/db/pg/sandboxBatch';
import { quoteIdent } from '../server/db/pg/sql';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Drafts of different workspaces side by side (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 10 }); });
  after(() => live.terminate());

  async function books(t: TestContext) {
    const workspaceId = `sbx-iso-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const req = { user: { uid: id('owner'), email: 'owner@example.test' } } as UserRequest;
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      await live.pool.query('delete from public."chartAccounts" where workspace_id = $1', [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: id('owner'), name: 'Side by side', members: [id('owner')], currency: 'USD', timezone: 'UTC',
      defaultAccountMappings: { ap: id('ap'), expense: id('exp') } });
    for (const [key, name, type, category] of [['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Office Expense', 'expense', 'Operating'], ['bank', 'Bank', 'asset', 'Cash']]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type, category });
    }
    const open = async () => (await openSandbox(req, workspaceId, live)).id;
    const change = (sandboxId: string, intent: SandboxReviewIntent) => reviewSandbox(req, { workspaceId, sandboxId }, intent, live);
    const bill = (sandboxId: string, number: string, notes = '') => change(sandboxId, { kind: 'add', command: 'bill.create', input: { bill: {
      vendorId: id('vendor'), vendorName: 'Harbor Paper', number, date: '2026-12-01', dueDate: '2026-12-31', status: 'pending', currency: 'USD', amountCents: 1_000,
      taxAmountCents: 0, splits: [{ accountId: id('exp'), amountCents: 1_000, description: `Paper ${notes}` }], metadata: {} } } });
    return { workspaceId, open, change, bill };
  }

  /** Every way a transaction begins while `work` runs. */
  async function begins(t: TestContext, work: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    const connect = live.pool.connect.bind(live.pool);
    const wrap = (client: PoolClient) => new Proxy(client, { get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (key === 'query' && typeof args[0] === 'string' && args[0].startsWith('begin')) seen.push(args[0]);
        return (value as (...rest: unknown[]) => unknown).apply(target, args);
      };
    } });
    const spy = t.mock.method(live.pool, 'connect', (...args: unknown[]) => {
      type ConnectCallback = (err: Error | undefined, client: PoolClient | undefined, done: (release?: unknown) => void) => void;
      const callback = args.find((arg): arg is ConnectCallback => typeof arg === 'function');
      if (!callback) return connect().then(wrap);
      return connect((err, client, done) => {
        callback(err, err ? client : client ? wrap(client) : client, done);
      });
    });
    try { await work(); } finally { spy.mock.restore(); }
    return seen;
  }

  test('six workspaces draft and recheck at the same time, and none has to start again', { timeout: 60_000 }, async t => {
    const all = await Promise.all(Array.from({ length: 6 }, () => books(t)));
    const drafts = await Promise.all(all.map(row => row.open()));
    const seen = await begins(t, () => Promise.all(all.map(async (row, i) => {
      await row.bill(drafts[i], 'B-1');
      await row.bill(drafts[i], 'B-2');
      assert.equal((await row.change(drafts[i], { kind: 'review' })).steps.length, 2);
    })));
    const batches = seen.filter(text => text.includes('isolation level') && !text.includes('read only'));
    assert.deepEqual(batches, Array.from({ length: 18 }, () => 'begin isolation level repeatable read'), 'one try for each of the 18 saves');
  });

  test('removing the last step leaves no row in any draft table', { timeout: 30_000 }, async t => {
    const row = await books(t);
    const id = await row.open();
    const draft = await row.bill(id, 'B-1');
    const { rows: tables } = await live.pool.query<{ name: string }>(`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'sandbox_id' where n.nspname = 'sandbox' and c.relkind = 'r' and c.relname <> 'sandboxSteps'`);
    const filled = async () => {
      const found: string[] = [];
      for (const { name } of tables) {
        if ((await live.pool.query(`select 1 from sandbox.${quoteIdent(name)} where sandbox_id = $1 limit 1`, [id])).rowCount) found.push(name);
      }
      return found;
    };
    const before = await filled();
    assert.ok(['bills', 'transactions', 'transaction_lines'].every(name => before.includes(name)), before.join());
    await row.change(id, { kind: 'reject', stepIds: [draft.steps[0].id], revision: draft.revision });
    assert.deepEqual(await filled(), []);
  });

  test('a draft-only batch cannot write the live books', async () => {
    await assert.rejects(live[sandboxBatch](batch => batch.live({ ids: new Map(), writable: new Set() }, async () => undefined), { draftOnly: true }),
      /cannot write the live books/);
  });

  test('two drafts saved at once cannot both take the last of the workspace’s storage', { timeout: 30_000 }, async t => {
    const row = await books(t);
    const [first, second, full] = [await row.open(), await row.open(), await row.open()];
    const one = await row.bill(first, 'B-1', 'x'.repeat(20_000));
    const { rows: [{ bytes }] } = await live.pool.query<{ bytes: number }>('select overlay_bytes::int as bytes from sandbox.sandboxes where id = $1', [first]);
    await row.change(first, { kind: 'reject', stepIds: [one.steps[0].id], revision: one.revision });
    const { rows: [{ left }] } = await live.pool.query<{ left: number }>('select overlay_bytes::int as left from sandbox.sandboxes where id = $1', [first]);
    // room for one such bill and a half, beside the removed step that is still on record
    await live.pool.query('update sandbox.sandboxes set overlay_bytes = $2 where id = $1', [full, 50_000_000 - left - Math.round(bytes * 1.5)]);
    const results = await Promise.allSettled([row.bill(first, 'B-2', 'x'.repeat(20_000)), row.bill(second, 'B-3', 'x'.repeat(20_000))]);
    assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'SANDBOX_STORAGE_LIMIT');
  });

  test('three large drafts saved at once stay within the workspace’s storage together', { timeout: 60_000 }, async t => {
    const row = await books(t);
    const drafts = [await row.open(), await row.open(), await row.open()];
    const results = await Promise.allSettled(drafts.map((id, i) => row.bill(id, `B-${i}`, 'x'.repeat(10_000_000))));
    const { rows } = await live.pool.query<{ bytes: number }>('select overlay_bytes::int as bytes from sandbox.sandboxes where workspace_id = $1', [row.workspaceId]);
    const sizes = rows.map(draft => draft.bytes).filter(Boolean);
    assert.ok(sizes.every(bytes => bytes < 25_000_000) && sizes[0] * 3 > 50_000_000, `each fits alone, all three do not: ${sizes.join()}`);
    assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'fulfilled', 'rejected']);
    assert.equal((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'SANDBOX_STORAGE_LIMIT');
  });
});
