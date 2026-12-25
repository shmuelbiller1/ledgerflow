/**
 * The moving average and what an invoice's own stock is worth when it is saved again, by hand.
 *   1.005 units at 1.00 = 1.005 → 1.01 (a plain multiplication gives 1.00499…, which would book 1.00)
 *   3 units sold for 3.00, later corrected by 3.00 more (a backdated purchase cost): the shelf is empty. Saved again, the
 *   three come back worth 6.00, 2.00 each, so selling 3 books 6.00 and selling 2 books 4.00, whatever order the entries
 *   are read in.
 *   20 at 5.00 on hand after a sale of 10 at an old standard of 4.00, saved again with 15: 30 - 15 = 15 left, still at 5.00.
 *   5 more at a named 10.00 leave (75.00 - 50.00) / 10 = 2.50 each, so one more costs 2.50. Standards are off now.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { averageAfter, REPOST_COGS_TYPE, valueOfUnits } from '../lib/averageCost';
import { INVOICE_COGS_TYPE, planInvoiceCogs, salesComingBack } from '../services/invoiceCogs';
import { makeTransaction } from './fixtures';

test('a part of a unit is rounded from its exact value, both ways', () => {
  assert.equal(valueOfUnits(1.005, 100_000_000), 101);
  assert.equal(valueOfUnits(-1.005, 100_000_000), -101);
  assert.equal(valueOfUnits(0, 100_000_000), 0);
  assert.equal(averageAfter(0, 0, 1.005, 101), 100_497_512); // 1.01 over 1.005 units
});

const sale = makeTransaction({ id: 'sale', totalAmountCents: 300, metadata: { type: INVOICE_COGS_TYPE, invoiceId: 'i', cogsForLineId: 'l', inventoryItemId: 'beam', quantity: 3 } });
const correction = makeTransaction({ id: 'a-correction', totalAmountCents: 300, metadata: { type: REPOST_COGS_TYPE, invoiceId: 'i', itemId: 'beam', correctsTxId: 'sale', stockValueCents: -300 } });
const otherItems = makeTransaction({ id: 'b-correction', totalAmountCents: 900, metadata: { type: REPOST_COGS_TYPE, invoiceId: 'i', itemId: 'beam', correctsTxId: 'a return', stockValueCents: -900 } });

for (const [order, entries] of [['the correction read first', [correction, otherItems, sale]], ['the sale read first', [sale, correction, otherItems]]] as const) {
  for (const [quantity, cost] of [[3, 600], [2, 400]]) {
    test(`an invoice saved again sells ${quantity} at the corrected cost (${order})`, () => {
      const plan = planInvoiceCogs({
        invoiceId: 'i', invoice: { items: [{ id: 'l', itemId: 'beam', description: 'Beam', quantity, rateCents: 0, amountCents: 0, accountId: 'sales' }] }, date: '2026-03-01', uid: 'u', workspaceId: 'w', baseCurrency: 'USD',
        inventoryAccount: { id: 'inv', name: 'Inventory' }, cogsAccount: { id: 'cogs', name: 'Cost of goods' },
        items: [{ id: 'beam', name: 'Beam', unitCostCents: 100, unitCostMicroCents: 100_000_000, quantityAtHand: 0 }],
        comingBack: salesComingBack(entries),
      });
      assert.deepEqual(plan.entries.map(e => e.totalAmountCents), [cost]);
    });
  }
}

test('units sold at an old standard leave the shelf and its average alone, as the server books them', () => {
  const old = makeTransaction({ id: 'old', totalAmountCents: 4000, metadata: { type: INVOICE_COGS_TYPE, invoiceId: 'i', cogsForLineId: 'grown', inventoryItemId: 'beam', quantity: 10, standard: true, standardCostCents: 400 } });
  const line = (id: string, quantity: number, named = {}) => ({ id, itemId: 'beam', description: 'Beam', quantity, rateCents: 0, amountCents: 0, accountId: 'sales', ...named });
  const plan = planInvoiceCogs({
    invoiceId: 'i', invoice: { items: [line('grown', 15), line('named', 5, { unitCostCents: 1000 }), line('last', 1)] }, date: '2026-03-01', uid: 'u', workspaceId: 'w', baseCurrency: 'USD',
    inventoryAccount: { id: 'inv', name: 'Inventory' }, cogsAccount: { id: 'cogs', name: 'Cost of goods' },
    items: [{ id: 'beam', name: 'Beam', unitCostCents: 500, unitCostMicroCents: 500_000_000, quantityAtHand: 20 }],
    originalStandards: new Map([['grown', { itemId: 'beam', cohorts: [{ standardCostCents: 400, quantity: 10 }] }]]),
    comingBack: salesComingBack([old]),
  });
  assert.deepEqual(plan.entries.map(e => e.totalAmountCents), [6500, 5000, 250]);
});
