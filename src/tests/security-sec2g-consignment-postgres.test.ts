/** SEC-2g/BF-05: real persisted authority on supplier-owned stock movements.
 * Tests the existing stock workflow, not a second posting implementation.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, it, type TestContext } from 'node:test';
import pg from 'pg';
import type { StockMove } from '../lib/stockMoves';
import { describePostgresEs256 } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';

const tables = ['inventory', 'dimensionNodes', 'vendors', 'stockMoves', 'transactions', 'auditLogs', 'outboxEvents', 'notifications', 'numberingSeries', 'idempotencyKeys', 'chartAccounts', 'periodBalances', 'repostQueue'];

describePostgresEs256('SEC-2g: persisted consignment item/location/supplier authority', 'sec2gpg', [], tables, getCtx => {
  afterEach(flushScheduledOutboxDrains);

  async function setup(t: TestContext) {
    const ctx = getCtx();
    const prefix = `${ctx.wsA}_${randomUUID().slice(0, 8)}`;
    const id = (name: string) => `${prefix}_${name}`;
    const reader = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await reader.connect();
    t.after(() => reader.end());
    for (const [suffix, workspaceId] of [['own', ctx.wsA], ['foreign', ctx.wsB]] as const) {
      await ctx.db.doc(`vendors/${id(suffix)}`).create({ workspaceId, name: `${suffix} supplier`, status: 'active' });
      await ctx.db.doc(`inventory/${id(suffix)}`).create({ workspaceId, name: `${suffix} item`, quantityAtHand: 0, unitCostCents: 0, currency: TEST_CURRENCY });
      await ctx.db.doc(`dimensionNodes/${id(suffix)}`).create({
        id: id(suffix), workspaceId, dimensionId: 'location', description: `${suffix} supplier rack`, status: 'active',
        consignment: { kind: 'from-supplier', vendorId: id(suffix), unitCost: { cents: 2200, currency: TEST_CURRENCY } },
      });
    }
    const input = { direction: 'receive', itemId: id('own'), locationId: id('own'), quantity: 20, date: '2026-10-01' };
    const move = (patch: Record<string, unknown> = {}, token = ctx.tokens.ownerA, workspaceId = ctx.wsA) =>
      ctx.call('POST', '/api/v1/commands/inventory.consignmentmove', token, { workspaceId, input: { ...input, ...patch } });
    const snapshot = async () => {
      // `ledgerHealth` is written by the ledger health job, which another test file running at the same time can
      // start for every workspace in the database (runLedgerHealthMonitor with no ids); a stock movement never
      // writes it, so it and the row's `updated_at` (bumped by that same write) are left out of the before/after
      // comparison (nightly #1343: it changed mid-test)
      const workspaces = (await reader.query<{ data: Record<string, unknown>; updated_at?: unknown }>('SELECT * FROM public.workspaces WHERE id = ANY($1::text[]) ORDER BY id', [[ctx.wsA, ctx.wsB]])).rows
        .map(({ updated_at: _updated, ...row }) => { const { ledgerHealth: _health, ...data } = row.data; return { ...row, data }; });
      const rows: Record<string, unknown> = { workspaces };
      for (const table of tables) rows[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[ctx.wsA, ctx.wsB]])).rows;
      return rows;
    };
    const stock = async () => (await reader.query<{ data: StockMove }>('SELECT data FROM public."stockMoves" WHERE workspace_id = $1 AND data->>\'itemId\' = $2 ORDER BY data->>\'seq\', id', [ctx.wsA, id('own')])).rows.map(r => r.data);
    return { ...ctx, reader, id, input, move, snapshot, stock };
  }

  it('a permitted receive and return persist vendor-owned zero-cost stock, never owned Inventory or a journal', async t => {
    const f = await setup(t);
    const before = await f.snapshot();
    for (const [patch, quantityAfter] of [[{}, 20], [{ direction: 'return', quantity: 4 }, 16]] as const) {
      const result = await f.move(patch, f.tokens.bookkeeperA);
      assert.equal(result.status, 200, result.text);
      assert.equal((result.json as { data: { consignedOnHandAfter: number } }).data.consignedOnHandAfter, quantityAfter);
    }
    const moves = await f.stock();
    assert.deepEqual(moves.map(m => [m.kind, m.quantity, m.valueCents, m.unitCostCents, m.ownedBy, m.transactionId]), [
      ['consignment-in', 20, 0, 0, { vendorId: f.id('own') }, null],
      ['consignment-return', -4, 0, 0, { vendorId: f.id('own') }, null],
    ]);
    assert.equal((await f.reader.query('SELECT data FROM public.inventory WHERE id = $1', [f.id('own')])).rows[0].data.quantityAtHand, 0);
    const after = await f.snapshot();
    for (const table of ['inventory', 'transactions', 'vendors', 'dimensionNodes', 'outboxEvents', 'notifications', 'numberingSeries']) assert.deepEqual(after[table], before[table], `${table}: non-posting movement`);
  });

  it('refuses a foreign item, foreign location, viewer and foreign-workspace envelope with both books unchanged', async t => {
    const f = await setup(t);
    for (const [patch, token, workspaceId, status] of [
      [{ itemId: f.id('foreign') }, f.tokens.ownerA, f.wsA, 404],
      [{ locationId: f.id('foreign') }, f.tokens.ownerA, f.wsA, 400],
      [{}, f.tokens.viewerA, f.wsA, 403],
      [{}, f.tokens.ownerA, f.wsB, 403],
    ] as const) {
      const before = await f.snapshot();
      const result = await f.move(patch, token, workspaceId);
      assert.equal(result.status, status, result.text);
      assert.deepEqual(await f.snapshot(), before);
    }
    const before = await f.snapshot();
    const unauthenticated = await f.call('POST', '/api/v1/commands/inventory.consignmentmove', undefined, { workspaceId: f.wsA, input: f.input });
    assert.equal(unauthenticated.status, 401, unauthenticated.text);
    assert.deepEqual(await f.snapshot(), before);
  });

  for (const parent of ['foreign', 'missing', 'moved'] as const) {
    it(`revalidates the stored location's ${parent} supplier inside the movement transaction`, async t => {
      const f = await setup(t);
      if (parent === 'moved') {
        await f.db.doc(`vendors/${f.id('own')}`).update({ workspaceId: f.wsB });
      } else {
        await f.db.doc(`dimensionNodes/${f.id('own')}`).update({ consignment: {
          kind: 'from-supplier', vendorId: f.id(parent), unitCost: { cents: 2200, currency: TEST_CURRENCY },
        } });
      }
      const before = await f.snapshot();
      for (const direction of ['receive', 'return']) {
        const result = await f.move({ direction });
        assert.equal(result.status, 404, result.text);
        assert.doesNotMatch(result.text, /foreign supplier/);
        assert.deepEqual(await f.snapshot(), before, 'parent permission must not authorize a missing/foreign supplier');
      }
      // Restore the local parent and prove the same schema-valid request is permitted.
      await f.db.doc(`vendors/${f.id('own')}`).update({ workspaceId: f.wsA });
      await f.db.doc(`dimensionNodes/${f.id('own')}`).update({ consignment: {
        kind: 'from-supplier', vendorId: f.id('own'), unitCost: { cents: 2200, currency: TEST_CURRENCY },
      } });
      const allowed = await f.move();
      assert.equal(allowed.status, 200, allowed.text);
      assert.equal((await f.stock()).length, 1);
    });
  }

  it('a closed period and a service item refuse stock changes without partial writes', async t => {
    const f = await setup(t);
    const workspace = f.db.doc(`workspaces/${f.wsA}`);
    const original = (await workspace.get()).data()!;
    t.after(() => workspace.set(original));
    await workspace.update({ lockDate: '2026-10-31' });
    const closed = await f.snapshot();
    const refused = await f.move();
    assert.equal(refused.status, 400, refused.text);
    assert.equal((refused.json as { code: string }).code, 'PERIOD_LOCKED');
    assert.deepEqual(await f.snapshot(), closed);
    await workspace.set(original);
    await f.db.doc(`inventory/${f.id('own')}`).update({ itemType: 'service' });
    const service = await f.snapshot();
    const invalid = await f.move();
    assert.equal(invalid.status, 400, invalid.text);
    assert.deepEqual(await f.snapshot(), service);
    await f.db.doc(`inventory/${f.id('own')}`).update({ itemType: 'product' });
    const allowed = await f.move({}, f.tokens.accountantA);
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal((await f.stock()).length, 1);
  });

  it('two concurrent returns cannot both consume the same supplier-owned units', async t => {
    const f = await setup(t);
    const received = await f.move();
    assert.equal(received.status, 200, received.text);
    const before = await f.snapshot();
    const results = await Promise.all([1, 2].map(() => f.move({ direction: 'return', quantity: 15 })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], results.map(r => r.text).join('\n'));
    const moves = await f.stock();
    assert.equal(moves.length, 2);
    assert.equal(moves.reduce((sum, m) => sum + m.quantity, 0), 5);
    assert.equal(moves.find(m => m.quantity < 0)?.quantityAfter, 5);
    const after = await f.snapshot();
    assert.deepEqual(after.transactions, before.transactions);
    assert.deepEqual(after.inventory, before.inventory);
    assert.equal((after.auditLogs as unknown[]).length - (before.auditLogs as unknown[]).length, 1);
  });
});
