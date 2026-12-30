/**
 * TB-19 (#2086): selling stock on an invoice must move it at the same moment.
 *
 * Invoice for 3 units of a stock item with 15 on hand and a stored cost of 4.00 each:
 * revenue 30.00, cost of goods sold 12.00, 12 units left on hand.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser } from '../server/auth/requestUser';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { postDocument } from '../server/services/documentPostService';
import type { Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['chartAccounts', 'customers', 'invoices', 'inventory', 'stockMoves', 'transactions', 'paymentAllocations',
  'numberingSeries', 'periodBalances', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys'];

describe('TB-19 selling stock moves it on the invoice (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext, opts: { itemCostCents?: number | null } = {}) {
    const workspaceId = `tb19-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner = { uid: id('owner'), email: 'owner@example.test', aal: 'aal2' } as RequestUser;
    t.after(async () => {
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'TB-19 Books', members: [owner.uid],
      roles: {}, currency: 'USD', timezone: 'UTC', defaultAccountMappings: { ar: id('ar'), ap: id('ap') } });
    for (const [key, name, type, category, role] of [
      ['bank', 'Bank', 'asset', 'Cash', 'cash'], ['ar', 'Receivables', 'asset', 'Receivables', ''],
      ['sales', 'Sales', 'income', 'Revenue', ''], ['inventory', 'Inventory', 'asset', 'Inventory', 'inventory'],
      ['cogs', 'Cost of Goods Sold', 'expense', 'COGS', 'cogs'], ['ap', 'Accounts Payable', 'liability', 'Payables', ''],
    ] as const) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, code: key, name, type, category, ...(role ? { role } : {}) });
    }
    const customerId = id('customer');
    await live.doc(`customers/${customerId}`).create({ id: customerId, workspaceId, name: 'Acme Design' });
    const itemId = id('widget');
    await live.doc(`inventory/${itemId}`).create({ id: itemId, workspaceId, name: 'Widget', sku: 'W-1', itemType: 'stock',
      quantityAtHand: 15, unitPriceCents: 1_000, ...(opts.itemCostCents === null ? {} : { unitCostCents: opts.itemCostCents ?? 400 }) });
    return { id, workspaceId, owner, customerId, itemId };
  }

  const invoiceFor = (f: Awaited<ReturnType<typeof setup>>, docId: string) => ({
    id: docId, workspaceId: f.workspaceId, customerId: f.customerId, customerName: 'Acme Design', number: 'INV-1',
    date: '2026-10-05', dueDate: '2026-11-05', status: 'sent', currency: 'USD', exchangeRate: 1,
    amountCents: 3_000, amountPaidCents: 0, taxVersion: 2, taxAmountCents: 0,
    items: [{ itemId: f.itemId, description: 'Widget', quantity: 3, rateCents: 1_000, amountCents: 3_000, accountId: f.id('sales') }],
  });

  test('an invoice for 3 units posts revenue, cost of goods sold of 12.00, and leaves 12 on hand', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const docId = f.id('invoice');
    const data = invoiceFor(f, docId);
    await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });

    const item = (await live.doc(`inventory/${f.itemId}`).get()).data();
    assert.equal(item?.quantityAtHand, 12, '3 units left stock: 15 - 3 = 12');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    const cogs = txs.filter(tx => tx.metadata?.type === 'invoice-cogs-auto');
    assert.equal(cogs.length, 1, 'one cost of goods sold entry was posted');
    assert.equal(cogs[0].totalAmountCents, 1_200, '3 units at the stored cost of 4.00');
    assert.equal(cogs[0].metadata?.quantity, 3);
    assert.equal(cogs[0].metadata?.inventoryItemId, f.itemId);
    const revenueCents = txs.flatMap(tx => tx.lines || []).filter(line => line.accountId === f.id('sales'))
      .reduce((sum, line) => sum + line.amountCents, 0);
    assert.equal(revenueCents, -3_000, 'the invoice booked 30.00 of revenue');
  });

  test('a stock line with no recorded cost is refused with a plain message and posts no revenue', { timeout: 30_000 }, async t => {
    const f = await setup(t, { itemCostCents: null });
    const docId = f.id('invoice-unknown-cost');
    const data = invoiceFor(f, docId);
    await assert.rejects(
      postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data }),
      /stock item has no cost recorded/,
    );
    const item = (await live.doc(`inventory/${f.itemId}`).get()).data();
    assert.equal(item?.quantityAtHand, 15, 'the refused sale did not move stock');
    assert.equal((await live.doc(`invoices/${docId}`).get()).exists, false, 'the refused invoice was not saved');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs;
    assert.equal(txs.length, 0, 'no revenue or cost entry was posted');
  });
});
