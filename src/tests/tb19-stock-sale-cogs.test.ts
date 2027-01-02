/**
 * TB-19 (#2086): selling stock on an invoice moves it at the same moment.
 *
 * Invoice for 3 units of a stock item with 15 on hand and a stored cost of 4.00 each:
 * revenue 30.00, cost of goods sold 12.00, 12 units left on hand.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import { COGS_ACCOUNTS_MISSING, COGS_COST_UNKNOWN, INVOICE_COGS_TYPE } from '../services/invoiceCogs';
import { postInvoiceLedger } from '../services/ledgerPost/invoicePosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingCore';
import { returnableLines } from '../lib/salesReturns';
import type { RequestUser } from '../server/auth/requestUser';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { postDocument } from '../server/services/documentPostService';
import type { ChartAccount, InventoryItem, Invoice, Transaction, Workspace } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['chartAccounts', 'customers', 'invoices', 'creditNotes', 'inventory', 'stockMoves', 'transactions', 'paymentAllocations',
  'numberingSeries', 'periodBalances', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys'];

describe('TB-19 selling stock moves it on the invoice (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext, opts: { itemCostCents?: number | null; omitCostAccounts?: boolean } = {}) {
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
      if (opts.omitCostAccounts && (key === 'inventory' || key === 'cogs')) continue;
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

  test('an invoice made from an order in delivery mode warns, posts no cost, and leaves the stock for delivery', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    await live.doc(`workspaces/${f.workspaceId}`).update({ goodsLeaveWith: 'delivery' });
    const docId = f.id('invoice-from-order');
    const data = { ...invoiceFor(f, docId), metadata: { convertedFromEstimateId: f.id('order') } };
    const result = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });
    assert.equal(result.cogsPendingReason, undefined, 'this is not an unknown cost to retry');
    const warnings = (result.body.warnings as string[] | undefined) ?? [];
    assert.ok(warnings.some(warning => /Deliver the goods from the order/.test(warning)), 'the invoice says delivery still has to happen');
    const item = (await live.doc(`inventory/${f.itemId}`).get()).data();
    assert.equal(item?.quantityAtHand, 15, 'the stock stays in place until the delivery');
    const stored = (await live.doc(`invoices/${docId}`).get()).data();
    assert.notEqual(stored?.metadata?.cogsPending, true, 'the invoice is not flagged as a failed cost posting');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    assert.equal(txs.filter(tx => tx.metadata?.type === 'invoice-cogs-auto').length, 0, 'no cost of goods was posted');
    const revenueCents = txs.flatMap(tx => tx.lines || []).filter(line => line.accountId === f.id('sales'))
      .reduce((sum, line) => sum + line.amountCents, 0);
    assert.equal(revenueCents, -3_000, 'revenue was still posted');
  });

  test('a stock line with no recorded cost is flagged for review: it posts revenue, no cost of goods, and leaves stock alone', { timeout: 30_000 }, async t => {
    const f = await setup(t, { itemCostCents: null });
    const docId = f.id('invoice-unknown-cost');
    const data = invoiceFor(f, docId);
    const result = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });
    assert.equal(result.cogsPendingReason, COGS_COST_UNKNOWN, 'the invoice is flagged for review');
    const stored = (await live.doc(`invoices/${docId}`).get()).data();
    assert.equal(stored?.metadata?.cogsPending, true, 'the stored invoice is flagged');
    const item = (await live.doc(`inventory/${f.itemId}`).get()).data();
    assert.equal(item?.quantityAtHand, 15, 'the sale with an unknown cost did not move stock');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    assert.equal(txs.filter(tx => tx.metadata?.type === 'invoice-cogs-auto').length, 0, 'no cost of goods was posted');
    const revenueCents = txs.flatMap(tx => tx.lines || []).filter(line => line.accountId === f.id('sales'))
      .reduce((sum, line) => sum + line.amountCents, 0);
    assert.equal(revenueCents, -3_000, 'revenue was still posted');
  });

  test('an invoice posted with an unknown cost posts its cost and moves stock when saved again after the cost is supplied', { timeout: 30_000 }, async t => {
    const f = await setup(t, { itemCostCents: null });
    const docId = f.id('invoice-cost-later');
    const data = invoiceFor(f, docId);
    const first = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });
    assert.equal(first.cogsPendingReason, COGS_COST_UNKNOWN, 'the first posting flags the missing cost');
    assert.equal((await live.doc(`invoices/${docId}`).get()).data()?.metadata?.cogsPending, true);
    assert.equal((await live.doc(`inventory/${f.itemId}`).get()).data()?.quantityAtHand, 15, 'no stock moved while the cost was unknown');
    await live.doc(`inventory/${f.itemId}`).update({ unitCostCents: 400 });
    const saved = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'update', data: { notes: 'Called the customer' } });
    assert.equal(saved.cogsPendingReason, undefined, 'the cost posted, nothing is pending');
    const stored = (await live.doc(`invoices/${docId}`).get()).data();
    assert.equal(stored?.notes, 'Called the customer');
    assert.equal(stored?.metadata?.cogsPending, false, 'the invoice is no longer pending');
    assert.equal((await live.doc(`inventory/${f.itemId}`).get()).data()?.quantityAtHand, 12, 'the retry moved the 3 sold units');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    const cogs = txs.filter(tx => tx.metadata?.type === INVOICE_COGS_TYPE && !tx.metadata?.isReversal);
    assert.equal(cogs.length, 1, 'one cost of goods sold entry was posted');
    assert.equal(cogs[0].totalAmountCents, 1_200, '3 units at the supplied cost of 4.00');
    assert.equal(cogs[0].metadata?.quantity, 3);
    assert.equal(cogs[0].metadata?.inventoryItemId, f.itemId);
  });

  test('missing Inventory and Cost of Goods Sold accounts flag the invoice for review instead of refusing it', { timeout: 30_000 }, async t => {
    const f = await setup(t, { omitCostAccounts: true });
    const docId = f.id('invoice-missing-accounts');
    const data = invoiceFor(f, docId);
    const result = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });
    assert.equal(result.cogsPendingReason, COGS_ACCOUNTS_MISSING, 'the invoice is flagged for review');
    const stored = (await live.doc(`invoices/${docId}`).get()).data();
    assert.equal(stored?.metadata?.cogsPending, true, 'the stored invoice is flagged');
    const item = (await live.doc(`inventory/${f.itemId}`).get()).data();
    assert.equal(item?.quantityAtHand, 15, 'no stock moved without the cost accounts');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    assert.equal(txs.filter(tx => tx.metadata?.type === 'invoice-cogs-auto').length, 0, 'no cost of goods was posted');
    const revenueCents = txs.flatMap(tx => tx.lines || []).filter(line => line.accountId === f.id('sales'))
      .reduce((sum, line) => sum + line.amountCents, 0);
    assert.equal(revenueCents, -3_000, 'revenue was still posted');
  });

  test('a stock line sold without a line id gets a stored id and can be returned', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const docId = f.id('invoice-no-line-id');
    const data = invoiceFor(f, docId);
    await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });

    const stored = { ...(await live.doc(`invoices/${docId}`).get()).data(), id: docId } as Invoice & { metadata?: Record<string, unknown> };
    const storedLine = stored.items?.[0] as { id?: string; itemId?: string } | undefined;
    assert.ok(storedLine?.id && storedLine.id.trim(), 'the sold stock line has a stored id');
    assert.equal(storedLine?.itemId, f.itemId);
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    const sale = txs.find(tx => tx.metadata?.type === 'invoice-cogs-auto');
    assert.ok(sale, 'the cost entry was posted');
    assert.equal(sale?.metadata?.cogsForLineId, storedLine?.id, 'the cost entry names the stored line id');
    assert.equal(sale?.totalAmountCents, 1_200);
    assert.equal(returnableLines(stored, txs).length, 1, 'the stored line can be returned');
    assert.equal((await live.doc(`inventory/${f.itemId}`).get()).data()?.quantityAtHand, 12, 'the sale moved 3 units');

    const cnId = f.id('credit-note');
    await postDocument(live, f.owner, { collection: 'creditNotes', docId: cnId, workspaceId: f.workspaceId, action: 'create', data: {
      id: cnId, workspaceId: f.workspaceId, customerId: f.customerId, customerName: 'Acme Design', number: 'CN-1',
      invoiceId: docId, date: '2026-10-10', status: 'open', currency: 'USD', exchangeRate: 1,
      amountCents: 1_000, remainingCents: 1_000, taxVersion: 2, taxAmountCents: 0,
      returnedGoods: [{ invoiceLineId: storedLine?.id, itemId: f.itemId, quantity: 1 }],
    } });

    assert.equal((await live.doc(`inventory/${f.itemId}`).get()).data()?.quantityAtHand, 13, '1 returned unit went back on hand');
    const allTxs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    const returns = allTxs.filter(tx => tx.metadata?.type === 'credit-return-auto');
    assert.equal(returns.length, 1, 'the return posted one goods entry');
    assert.equal(returns[0].totalAmountCents, 400, 'the returned unit came back at its sale cost of 4.00');
    assert.equal(returns[0].metadata?.returnForLineId, storedLine?.id);
    assert.equal(returns[0].metadata?.invoiceId, docId);
    assert.equal(returns[0].metadata?.inventoryItemId, f.itemId);
    assert.equal(returns[0].metadata?.quantity, 1);
  });

  test('a service catalog item beside a stock line is not stock: it posts no cost, flags nothing, and moves no stock', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const serviceId = f.id('service');
    await live.doc(`inventory/${serviceId}`).create({ id: serviceId, workspaceId: f.workspaceId, name: 'Setup', sku: 'SVC-1',
      itemType: 'service', quantityAtHand: 0, unitPriceCents: 5_000, unitCostCents: 100 });
    const docId = f.id('invoice-service-stock');
    const data = {
      ...invoiceFor(f, docId),
      amountCents: 8_000,
      items: [
        { id: f.id('line-stock'), itemId: f.itemId, description: 'Widget', quantity: 3, rateCents: 1_000, amountCents: 3_000, accountId: f.id('sales') },
        { id: f.id('line-service'), itemId: serviceId, description: 'Setup', quantity: 1, rateCents: 5_000, amountCents: 5_000, accountId: f.id('sales') },
      ],
    };
    const result = await postDocument(live, f.owner, { collection: 'invoices', docId, workspaceId: data.workspaceId, action: 'create', data });
    assert.equal(result.cogsPendingReason, undefined, 'the service line does not flag the invoice');
    const stored = (await live.doc(`invoices/${docId}`).get()).data();
    assert.equal(stored?.metadata?.cogsPending, undefined, 'the stored invoice is not pending');
    const txs = (await live.collection('transactions').where('workspaceId', '==', data.workspaceId).get()).docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
    const cogs = txs.filter(tx => tx.metadata?.type === 'invoice-cogs-auto');
    assert.equal(cogs.length, 1, 'only the stock line posted cost of goods');
    assert.equal(cogs[0].metadata?.inventoryItemId, f.itemId);
    assert.equal(cogs[0].metadata?.cogsForLineId, f.id('line-stock'));
    assert.equal(cogs[0].totalAmountCents, 1_200);
    assert.equal((await live.doc(`inventory/${f.itemId}`).get()).data()?.quantityAtHand, 12, 'the stock line moved 3 units');
    const service = (await live.doc(`inventory/${serviceId}`).get()).data();
    assert.equal(service?.quantityAtHand, 0, 'the service item moved no stock');
  });
});

describe('TB-19 generated line ids survive a sandbox replay (no database)', () => {
  // a sandbox step runs once to draft its preview and again on replay from the original command
  // input, which carries no line ids: both runs must assign the stored line the same id, or a
  // later credit-note step that names the drafted line's goods cannot resolve them after replay.
  const account = (id: string, name: string, type: string, category: string, role = '') =>
    ({ id, name, type, category, workspaceId: 'ws', ...(role ? { role } : {}) }) as ChartAccount;
  const chart = [
    account('ar', 'Accounts Receivable', 'asset', 'Receivables'),
    account('sales', 'Sales', 'income', 'Revenue'),
    account('inventory', 'Inventory', 'asset', 'Inventory', 'inventory'),
    account('cogs', 'Cost of Goods Sold', 'expense', 'COGS', 'cogs'),
    account('bank', 'Bank', 'asset', 'Cash', 'cash'),
  ];
  const widget = { id: 'widget', workspaceId: 'ws', name: 'Widget', itemType: 'stock', quantityAtHand: 15, unitCostCents: 400 } as InventoryItem;

  async function postIdLessInvoice() {
    const invoice = {
      id: 'inv-replay', workspaceId: 'ws', customerId: 'cust', customerName: 'Acme', number: 'INV-9',
      date: '2026-10-05', status: 'sent', currency: 'USD', exchangeRate: 1,
      amountCents: 3_000, amountPaidCents: 0, taxVersion: 2, taxAmountCents: 0,
      items: [{ itemId: 'widget', description: 'Widget', quantity: 3, rateCents: 1_000, amountCents: 3_000, accountId: 'sales' }],
    } as unknown as Invoice;
    const context: LedgerPostContext = {
      accounts: chart, transactions: [], inventory: [widget],
      workspaces: [{ id: 'ws', currency: 'USD', defaultAccountMappings: {} } as unknown as Workspace],
      today: '2026-10-05', capture: [],
    };
    const result = await postInvoiceLedger('inv-replay', invoice, 'ws', 'u1', undefined, context);
    return { invoice, result, txs: context.capture!.flatMap(c => c.txs) as unknown as Transaction[] };
  }

  test('draft and replay assign the same stored line id, the cost entry names it, and the goods stay returnable', async () => {
    const draft = await postIdLessInvoice();
    const replay = await postIdLessInvoice();
    const draftLine = draft.invoice.items![0], replayLine = replay.invoice.items![0];
    assert.ok(draftLine.id && draftLine.id.trim(), 'the id-less line was given a stored id');
    assert.equal(replayLine.id, draftLine.id, 'replaying the same command input assigns the same line id');
    assert.equal(draft.result.cogsPendingReason, undefined, 'the stock cost posted, nothing is pending');
    const cogs = draft.txs.filter(tx => tx.metadata?.type === INVOICE_COGS_TYPE);
    assert.equal(cogs.length, 1, 'one cost of goods sold entry was planned');
    assert.equal(cogs[0].metadata?.cogsForLineId, draftLine.id, 'the cost entry names the stored line id');
    const returnable = returnableLines(draft.invoice, draft.txs);
    assert.equal(returnable.length, 1, 'the sold stock line is returnable');
    assert.equal(returnable[0].invoiceLineId, draftLine.id);
    assert.equal(returnable[0].returnable, 3);
  });
});
