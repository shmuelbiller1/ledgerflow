/**
 * BF-08 (deliveries): where stock leaves with deliveries, the cost of goods is booked by the delivery
 * from the order. An invoice made without an order has no order to deliver from, so the invoice
 * posting still books its cost (and the server moves the stock); an invoice made from an order books
 * none. Captured from the real invoice posting, nothing sent.
 */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DELIVERY_COGS_PENDING_WARNING, postInvoiceLedger } from '../services/ledgerPost/invoicePosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingKit';
import '../services/ledgerPost/postingKit';
import { makeChartAccount } from './fixtures';
import type { InventoryItem, Invoice, Workspace } from '../types';

const accounts = [
  makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'rev', name: 'Sales', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory' }),
  makeChartAccount({ id: 'cogs', name: 'Cost of Goods Sold', type: 'expense', category: 'COGS' }),
];
const chair = { id: 'chair', workspaceId: 'w1', name: 'Chair', unitCostCents: 400, unitPriceCents: 9000, quantityAtHand: 10 } as InventoryItem;

async function invoicePosting(metadata: Record<string, unknown>, leaves: 'invoice' | 'delivery') {
  const capture: NonNullable<LedgerPostContext['capture']> = [];
  const invoice = {
    id: 'i1', workspaceId: 'w1', number: 'INV-1', customerId: 'c1', date: '2026-10-05', dueDate: '2026-11-04', status: 'sent', currency: 'USD',
    amountCents: 9000, taxVersion: 2, taxAmountCents: 0, metadata,
    items: [{ id: 'l1', itemId: 'chair', description: 'Chair', quantity: 1, rateCents: 9000, amountCents: 9000, accountId: 'rev' }],
  } as unknown as Invoice;
  const result = await postInvoiceLedger('i1', invoice, 'w1', 'u1', { collection: 'invoices', docId: 'i1', action: 'create', data: invoice as never }, {
    accounts, lockDate: null, uid: 'u1', inventory: [chair], transactions: [], capture, today: '2026-10-05',
    workspaces: [{ id: 'w1', uid: 'u1', name: 'Chairs', currency: 'USD', goodsLeaveWith: leaves } as Workspace],
  });
  return { cost: capture.flatMap(c => c.txs).filter(tx => tx.metadata?.type === 'invoice-cogs-auto'), result };
}

async function costEntries(metadata: Record<string, unknown>, leaves: 'invoice' | 'delivery') {
  return (await invoicePosting(metadata, leaves)).cost;
}

test('where deliveries ship the goods, an invoice made without an order still books its cost', async () => {
  const own = await costEntries({}, 'delivery');
  assert.equal(own.length, 1, 'no order to deliver from: the invoice ships the chair');
  assert.equal(own[0].totalAmountCents, 400);
});

test('an invoice made from an order books no cost there: the delivery does', async () => {
  const posted = await invoicePosting({ convertedFromEstimateId: 'order-7' }, 'delivery');
  assert.deepEqual(posted.cost, [], 'no cost of goods on the invoice; the delivery posts it');
  assert.deepEqual(posted.result.warnings, [DELIVERY_COGS_PENDING_WARNING], 'the invoice warns that delivery still has to happen');
  assert.match(posted.result.warnings?.[0] ?? '', /Deliver the goods from the order/);
});

test('a direct stock invoice in delivery mode still books cost and does not warn about delivery', async () => {
  const posted = await invoicePosting({}, 'delivery');
  assert.equal(posted.cost.length, 1, 'no order to deliver from: the invoice ships the chair');
  assert.equal(posted.result.warnings, undefined);
});

test('where the invoice ships the goods, both book their cost, as before', async () => {
  assert.equal((await costEntries({}, 'invoice')).length, 1);
  assert.equal((await costEntries({ convertedFromEstimateId: 'order-7' }, 'invoice')).length, 1);
});
