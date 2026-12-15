/** SEC-2h: the persisted supplier ownership check must cover sales, not just receive/return.
 * Uses the existing invoice posting/stock owners; no alternative posting model.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, it, type TestContext } from 'node:test';
import pg from 'pg';
import { request as httpRequest } from 'node:http';
import { describePostgresEs256, type Es256ApiResult } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { CONSIGNMENT_ACCRUED_ACCOUNT_ID } from '../lib/consignmentStock';
import type { SandboxReview } from '../server/commands/sandboxReview';
import type { Transaction } from '../types';

const tables = ['customers', 'vendors', 'inventory', 'dimensionNodes', 'stockMoves', 'invoices', 'transactions', 'chartAccounts', 'auditLogs', 'outboxEvents', 'notifications', 'numberingSeries', 'idempotencyKeys', 'periodBalances', 'repostQueue', 'payments', 'paymentAllocations', 'allocationOperations'];

describePostgresEs256('SEC-2h: consignment sale supplier authority at ledger commit', 'sec2hpg', [
  ['cash', '1000', 'Cash', 'Asset', 'Cash'],
  ['ar', '1100', 'Accounts Receivable', 'Asset', 'Receivables'],
  ['sales', '4000', 'Sales', 'Revenue', 'Revenue'],
  ['inventory', '1400', 'Inventory', 'Asset', 'Inventory'],
  ['cogs', '5000', 'Cost of Goods Sold', 'Expense', 'COGS'],
], tables, getCtx => {
  afterEach(flushScheduledOutboxDrains);
  async function setup(t: TestContext) {
    const f = getCtx();
    const tag = randomUUID().slice(0, 8);
    const id = (key: string) => `${f.wsA}_${tag}_${key}`;
    const account = (key: string) => `${f.wsA}_${key}`;
    // Other test files share this database and run the real daily job (security-sec13m calls
    // GET /api/cron/daily), whose book alerts reach every workspace: from the 5th of a month a
    // workspace with entries gets a "close last month" notification. These books assert that the
    // command makes no notification, so turn that unrelated, date-driven reminder off for both.
    await f.db.doc(`workspaces/${f.wsA}`).update({ defaultAccountMappings: { cash: account('cash'), ar: account('ar'), revenue: account('sales'), inventory: account('inventory'), cogs: account('cogs') }, alerts: { closeReminderDay: null } });
    await f.db.doc(`workspaces/${f.wsB}`).update({ alerts: { closeReminderDay: null } });
    await f.db.doc(`vendors/${id('supplier')}`).create({ workspaceId: f.wsA, name: 'Local consignor' });
    await f.db.doc(`customers/${id('customer')}`).create({ workspaceId: f.wsA, name: 'Local buyer' });
    await f.db.doc(`inventory/${id('item')}`).create({ workspaceId: f.wsA, name: 'Consigned scarf', quantityAtHand: 0, unitCostCents: 0, currency: TEST_CURRENCY });
    await f.db.doc(`dimensionNodes/${id('rack')}`).create({
      id: id('rack'), workspaceId: f.wsA, dimensionId: 'location', description: 'Supplier rack', status: 'active',
      consignment: { kind: 'from-supplier', vendorId: id('supplier'), unitCost: { cents: 2200, currency: TEST_CURRENCY } },
    });
    const received = await f.call('POST', '/api/v1/commands/inventory.consignmentmove', f.tokens.ownerA, {
      workspaceId: f.wsA, input: { direction: 'receive', itemId: id('item'), locationId: id('rack'), quantity: 20, date: '2026-10-01' },
    });
    assert.equal(received.status, 200, received.text);
    const reader = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await reader.connect();
    t.after(() => reader.end());
    const invoice = {
      id: id('invoice'), workspaceId: f.wsA, customerId: id('customer'), customerName: 'Local buyer',
      number: id('INV'), amountCents: 21000, currency: TEST_CURRENCY, date: '2026-10-02', dueDate: '2026-11-02', status: 'sent',
      items: [{ id: 'line', itemId: id('item'), description: '6 scarves', quantity: 6, rateCents: 3500, amountCents: 21000, accountId: account('sales'), dimensions: { location: id('rack') } }],
    };
    // The documents router has a real pre-auth per-IP PDF limiter. Each
    // disposable fixture gets its own actual loopback source address; requests
    // within it share that address. No forwarded-header spoof/reset/limit change.
    const localAddress = `127.${[...randomBytes(3)].join('.')}`;
    const legacySale = (data = invoice, token: string | null = f.tokens.ownerA, workspaceId = f.wsA) => new Promise<Es256ApiResult>((resolve, reject) => {
      const body = JSON.stringify({ workspaceId, action: 'create', data });
      const req = httpRequest(`${f.base}/api/v1/documents/invoices/${data.id}/post`, {
        method: 'POST', localAddress,
        headers: { 'X-LedgerFlow-Request': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => { try { resolve({ status: res.statusCode!, text, json: JSON.parse(text) }); } catch (error) { reject(error); } });
      });
      req.setTimeout(15_000, () => req.destroy(new Error('Timed out posting a fixture invoice')));
      req.on('error', reject);
      req.end(body);
    });
    const sell = (path: 'command' | 'legacy', token: string | null = f.tokens.ownerA, workspaceId = f.wsA) => path === 'command'
      ? f.call('POST', '/api/v1/commands/invoice.create', token ?? undefined, { workspaceId, input: { invoice } })
      : legacySale(invoice, token, workspaceId);
    const snapshot = async () => {
      const state: Record<string, unknown> = {
        workspaces: (await reader.query('SELECT * FROM public.workspaces WHERE id = ANY($1::text[]) ORDER BY id', [[f.wsA, f.wsB]])).rows,
        targetSupplier: (await reader.query('SELECT * FROM public.vendors WHERE id = $1', [id('supplier')])).rows,
        rememberedDecisions: (await reader.query('SELECT * FROM assistant."rememberedDecisions" WHERE workspace_id = ANY($1::text[]) ORDER BY workspace_id, command_name, subject, field', [[f.wsA, f.wsB]])).rows,
      };
      for (const table of tables) state[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[f.wsA, f.wsB]])).rows;
      return state;
    };
    const journal = async () => (await reader.query<{ data: Transaction }>('SELECT data FROM public.transactions WHERE workspace_id = $1 AND data->\'metadata\'->>\'invoiceId\' = $2 ORDER BY id', [f.wsA, invoice.id])).rows.map(r => r.data);
    const holdings = async () => Number((await reader.query('SELECT sum((data->>\'quantity\')::numeric) AS n FROM public."stockMoves" WHERE workspace_id = $1 AND data->>\'itemId\' = $2', [f.wsA, id('item')])).rows[0].n);
    return { ...f, id, account, invoice, sell, legacySale, reader, snapshot, journal, holdings };
  }

  for (const path of ['command', 'legacy'] as const) {
    for (const supplier of ['missing', 'foreign', 'unscoped'] as const) {
      it(`${path}: a ${supplier} supplier cannot acquire a new consigned-sale liability`, async t => {
        const f = await setup(t);
        // Deliberately create a stale parent AFTER the legitimate receipt; do not
        // claim the dimension-mark editor permits a foreign supplier at creation.
        if (supplier === 'missing') await f.db.doc(`vendors/${f.id('supplier')}`).delete();
        else await f.db.doc(`vendors/${f.id('supplier')}`).update({ workspaceId: supplier === 'foreign' ? f.wsB : null, name: 'Private supplier marker' });
        const before = await f.snapshot();
        const refused = await f.sell(path);
        assert.equal(refused.status, 404, refused.text);
        assert.doesNotMatch(refused.text, /Private supplier marker/);
        await flushScheduledOutboxDrains();
        assert.deepEqual(await f.snapshot(), before, 'no stock, invoice, accrued account, ledger, audit or outbox effect in either book');
        await f.db.doc(`vendors/${f.id('supplier')}`).set({ workspaceId: f.wsA, name: 'Restored supplier' });
        const allowed = await f.sell(path);
        assert.equal(allowed.status, 200, allowed.text);
        assert.equal(await f.holdings(), 14);
        const txs = await f.journal();
        const sums = new Map<string, number>();
        for (const tx of txs) {
          assert.equal(tx.currency, TEST_CURRENCY);
          assert.equal(tx.lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
          for (const line of tx.lines) sums.set(line.accountId, (sums.get(line.accountId) || 0) + line.amountCents);
        }
        assert.deepEqual([...sums].filter(([, amount]) => amount !== 0).sort(), [
          [f.account('ar'), 21000], [f.account('sales'), -21000], [f.account('cogs'), 13200], [CONSIGNMENT_ACCRUED_ACCOUNT_ID(f.wsA), -13200],
        ].sort());
        assert.equal((await f.reader.query('SELECT data FROM public.inventory WHERE id = $1', [f.id('item')])).rows[0].data.quantityAtHand, 0);
      });
    }
  }

  for (const path of ['command', 'legacy'] as const) {
    it(`${path}: low role, foreign envelope and unsigned caller cannot post a consigned sale`, async t => {
      const f = await setup(t);
      for (const [token, workspaceId, status] of [
        [f.tokens.viewerA, f.wsA, 403], [f.tokens.ownerA, f.wsB, 403], [null, f.wsA, 401],
      ] as const) {
        const before = await f.snapshot();
        const result = await f.sell(path, token, workspaceId);
        assert.equal(result.status, status, result.text);
        assert.deepEqual(await f.snapshot(), before);
      }
      const valid = await f.sell(path, f.tokens.accountantA);
      assert.equal(valid.status, 200, valid.text);
      assert.equal(await f.holdings(), 14);
    });
  }

  it('sandbox acceptance invalidates a sale review when its supplier moves to B, then permits an explicit fresh review', async t => {
    const f = await setup(t);
    const root = `/api/v1/workspaces/${f.wsA}/sandboxes`;
    const created = await f.call('POST', root, f.tokens.ownerA, {});
    assert.equal(created.status, 201, created.text);
    const sid = (created.json as { sandbox: SandboxReview }).sandbox.id;
    t.after(() => f.db.pool.query('DELETE FROM sandbox.sandboxes WHERE id = $1', [sid]).then(() => undefined));
    const drafted = await f.call('POST', `${root}/${sid}/steps`, f.tokens.ownerA, { command: 'invoice.create', input: { invoice: f.invoice } });
    assert.equal(drafted.status, 201, drafted.text);
    const review = drafted.json as SandboxReview;
    await f.db.doc(`vendors/${f.id('supplier')}`).update({ workspaceId: f.wsB });
    const before = await f.snapshot();
    const stale = await f.call('POST', `${root}/${sid}/accept`, f.tokens.ownerA, { revision: review.revision });
    assert.equal(stale.status, 200, stale.text);
    const failed = stale.json as SandboxReview;
    assert.equal(failed.outcome, 'review-changed');
    assert.deepEqual(failed.accepted, []);
    assert.equal(failed.steps[0].state, 'failed');
    assert.deepEqual(await f.snapshot(), before);
    await f.db.doc(`vendors/${f.id('supplier')}`).update({ workspaceId: f.wsA });
    const refresh = await f.call('GET', `${root}/${sid}`, f.tokens.ownerA);
    assert.equal(refresh.status, 200, refresh.text);
    const current = refresh.json as SandboxReview;
    const accepted = await f.call('POST', `${root}/${sid}/accept`, f.tokens.ownerA, { revision: current.revision, stepIds: [current.steps[0].id], confirmRechecked: [current.steps[0].id] });
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [current.steps[0].id]);
    assert.equal(await f.holdings(), 14);
  });

  it('concurrent command and legacy sales cannot consume the same last consigned units', async t => {
    const f = await setup(t);
    const returned = await f.call('POST', '/api/v1/commands/inventory.consignmentmove', f.tokens.ownerA, {
      workspaceId: f.wsA, input: { direction: 'return', itemId: f.id('item'), locationId: f.id('rack'), quantity: 10, date: '2026-10-01' },
    });
    assert.equal(returned.status, 200, returned.text);
    assert.equal(await f.holdings(), 10);
    const before = await f.snapshot();
    const other = { ...f.invoice, id: f.id('invoice2'), number: f.id('INV2') };
    const results = await Promise.all([
      f.sell('command'),
      f.legacySale(other),
    ]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], results.map(r => r.text).join('\n'));
    await flushScheduledOutboxDrains();
    assert.equal(await f.holdings(), 4, '10 available minus one six-unit sale, never minus two');
    const after = await f.snapshot();
    assert.equal((after.invoices as unknown[]).length - (before.invoices as unknown[]).length, 1);
    assert.equal((after.transactions as unknown[]).length - (before.transactions as unknown[]).length, 2, 'one revenue and one COGS accrual only');
    assert.equal((after.stockMoves as unknown[]).length - (before.stockMoves as unknown[]).length, 1);
    assert.deepEqual(after.inventory, before.inventory, 'supplier-owned sales do not consume owned stock');
  });

  it('voiding a recorded sale still restores its original stock and reverses its balances after the supplier is deleted', async t => {
    const f = await setup(t);
    const sale = await f.sell('command');
    assert.equal(sale.status, 200, sale.text);
    assert.equal(await f.holdings(), 14);
    await f.db.doc(`vendors/${f.id('supplier')}`).delete();
    const voided = await f.call('POST', '/api/v1/commands/invoice.update', f.tokens.ownerA, { workspaceId: f.wsA, input: { id: f.invoice.id, data: { status: 'void' } } });
    assert.equal(voided.status, 200, voided.text);
    assert.equal(await f.holdings(), 20);
    const txs = await f.journal();
    assert.equal(txs.length, 4, 'two original and two reversing journals');
    assert.ok(txs.some(tx => tx.metadata?.isReversal), 'persisted reversal journal, not merely a status edit');
    const sums = new Map<string, number>();
    for (const tx of txs) for (const line of tx.lines) sums.set(line.accountId, (sums.get(line.accountId) || 0) + line.amountCents);
    assert.ok([...sums.values()].every(amount => amount === 0), JSON.stringify([...sums]));
    assert.equal((await f.reader.query('SELECT data FROM public.inventory WHERE id = $1', [f.id('item')])).rows[0].data.quantityAtHand, 0);
  });
});
