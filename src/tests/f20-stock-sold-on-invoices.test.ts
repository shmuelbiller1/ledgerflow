/**
 * F-20: stock sold on invoices. A stock line on a posted invoice lowers stock and books cost of
 * goods at the item's average cost (never the selling price); short stock and missing accounts are
 * refused plainly; a credit note returns stock and reverses cost; voiding reverses both; delivering
 * on posting and delivering by the separate Deliver step give the same entries; the item's trail
 * names the invoice; the setting defaults to delivering on posting.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { commandHarness, seedBooks, owner, type CommandHarness } from './helpers/commandTestUtils';
import { invoiceCreateCommand, invoiceUpdateCommand, invoiceDeleteCommand, creditNoteCreateCommand } from '../server/commands/documents';
import { invoiceDeliverCommand, inventoryStockPolicyCommand } from '../areas/stock/commands/inventory';
import { resetStockMovesReadyForTests } from '../server/services/stockMoveService';
import { goodsLeaveWith } from '../lib/deliveries';
import { stockTrail } from '../areas/stock/reads/stockTrail';
import type { Transaction } from '../types';

const WS = 'ws-f20-northwind-books';
const ITEM = `${WS}_juniper`;
const NUMBER = 'NORD-1001';
const COMMANDS = [invoiceCreateCommand, invoiceUpdateCommand, invoiceDeleteCommand, creditNoteCreateCommand, invoiceDeliverCommand, inventoryStockPolicyCommand];

function seed(db: Parameters<Parameters<typeof commandHarness>[0]['seed']>[0]) {
  resetStockMovesReadyForTests();
  seedBooks(db, WS);
  db.seed(`chartAccounts/${WS}_inv`, { workspaceId: WS, uid: owner.uid, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1200' });
  db.seed(`chartAccounts/${WS}_cogs`, { workspaceId: WS, uid: owner.uid, name: 'Cost of Goods Sold', type: 'expense', category: 'COGS', code: '5000' });
  db.seed(`inventory/${ITEM}`, { id: ITEM, workspaceId: WS, uid: owner.uid, name: 'Juniper Widget', sku: 'JW-1', quantityAtHand: 8, unitCostCents: 400, unitPriceCents: 1000 });
}

function makeHarness() {
  return commandHarness({ commands: COMMANDS, workspaceId: WS, seed });
}

const stockOf = (h: CommandHarness) => Number(h.db.read(`inventory/${ITEM}`)?.quantityAtHand);
const invoiceDoc = (id: string, quantity = 3, extra: Record<string, unknown> = {}) => ({
  id,
  number: NUMBER,
  customerId: `${WS}_c1`,
  customerName: 'Bright Side Co',
  date: '2026-07-15',
  dueDate: '2026-08-15',
  status: 'sent',
  currency: 'USD',
  amountCents: quantity * 1000,
  items: [{ id: 'l1', itemId: ITEM, description: 'Juniper Widget', quantity, rateCents: 1000, amountCents: quantity * 1000, accountId: `${WS}_sales` }],
  ...extra,
});
const cogsEntries = (h: CommandHarness, invoiceId: string) =>
  h.db.entries('transactions').map(row => ({ ...row.data, id: row.id }) as unknown as Transaction)
    .filter(tx => tx.metadata?.type === 'invoice-cogs-auto' && tx.metadata?.invoiceId === invoiceId && !tx.metadata?.isReversal);

async function run(h: CommandHarness, name: string, input: Record<string, unknown>) {
  const res = await h.run(owner.uid, name, input);
  const body = await res.json() as Record<string, unknown>;
  return { status: res.status, body, data: (body.data ?? body) as Record<string, unknown> };
}

test('F-20 posted invoice lowers stock and books cost of goods at average cost', async t => {
  const h = await makeHarness();
  t.after(h.close);
  const result = await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_inv1`, 3) });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(stockOf(h), 5, '8 on hand, 3 sold: 5 left');
  const cogs = cogsEntries(h, `${WS}_inv1`);
  assert.equal(cogs.length, 1);
  assert.equal(cogs[0].totalAmountCents, 1200, '3 × 4.00 average cost, not the 30.00 selling price');
  assert.deepEqual((cogs[0].lines || []).map(l => [l.accountId, l.amountCents]), [
    [`${WS}_cogs`, 1200],
    [`${WS}_inv`, -1200],
  ]);
});

test('F-20 short stock is refused with the item and both numbers', async t => {
  const h = await makeHarness();
  t.after(h.close);
  h.db.seed(`inventory/${ITEM}`, { ...h.db.read(`inventory/${ITEM}`), quantityAtHand: 2 });
  const result = await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_short`, 5) });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  const message = String(result.body.error || result.body.message || '');
  assert.match(message, /Juniper Widget/);
  assert.match(message, /5/);
  assert.match(message, /2/);
  assert.match(message, /Receive more stock first/i);
  assert.equal(stockOf(h), 2, 'nothing moved');
  assert.equal(cogsEntries(h, `${WS}_short`).length, 0);
});

test('F-20 missing stock or cost of goods account is refused and named', async t => {
  const h = await commandHarness({
    commands: COMMANDS,
    workspaceId: WS,
    seed(db) {
      resetStockMovesReadyForTests();
      seedBooks(db, WS);
      db.seed(`inventory/${ITEM}`, { id: ITEM, workspaceId: WS, uid: owner.uid, name: 'Juniper Widget', sku: 'JW-1', quantityAtHand: 8, unitCostCents: 400, unitPriceCents: 1000 });
    },
  });
  t.after(h.close);
  const result = await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_noaccounts`, 1) });
  assert.equal(result.status, 400, JSON.stringify(result.body));
  const message = String(result.body.error || result.body.message || '');
  assert.match(message, /Inventory/);
  assert.match(message, /Cost of Goods Sold/);
  assert.equal(stockOf(h), 8, 'nothing moved');
});

test('F-20 credit note puts stock back and reverses the cost', async t => {
  const h = await makeHarness();
  t.after(h.close);
  assert.equal((await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_sold`, 3) })).status, 200);
  assert.equal(stockOf(h), 5);
  const credit = await run(h, 'creditnote.create', {
    creditNote: {
      id: `${WS}_cn1`, number: 'CN-1', customerId: `${WS}_c1`, customerName: 'Bright Side Co',
      invoiceId: `${WS}_sold`, date: '2026-07-16', status: 'open', currency: 'USD', amountCents: 1000, remainingCents: 1000,
      returnedGoods: [{ invoiceLineId: 'l1', itemId: ITEM, quantity: 1 }],
    },
  });
  assert.equal(credit.status, 200, JSON.stringify(credit.body));
  assert.equal(stockOf(h), 6, 'one unit came back');
  const returns = h.db.entries('transactions').map(row => ({ ...row.data, id: row.id }) as unknown as Transaction)
    .filter(tx => tx.metadata?.type === 'credit-return-auto' && tx.metadata?.invoiceId === `${WS}_sold`);
  assert.equal(returns.length, 1);
  assert.deepEqual((returns[0].lines || []).map(l => [l.accountId, l.amountCents]), [
    [`${WS}_inv`, 400],
    [`${WS}_cogs`, -400],
  ]);
});

test('F-20 voiding a posted invoice reverses stock and cost', async t => {
  const h = await makeHarness();
  t.after(h.close);
  assert.equal((await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_void`, 3) })).status, 200);
  assert.equal(stockOf(h), 5);
  const voided = await run(h, 'invoice.update', { id: `${WS}_void`, data: { status: 'void' } });
  assert.equal(voided.status, 200, JSON.stringify(voided.body));
  assert.equal(stockOf(h), 8, 'all units came back');
  const all = h.db.entries('transactions').map(row => ({ ...row.data, id: row.id }) as unknown as Transaction)
    .filter(tx => tx.metadata?.invoiceId === `${WS}_void`);
  const liveCogs = all.filter(tx => tx.metadata?.type === 'invoice-cogs-auto' && !tx.metadata?.isReversal && !all.some(r => r.metadata?.reversesTxId === tx.id));
  assert.equal(liveCogs.length, 0, 'cost entry is reversed');
  assert.ok(all.some(tx => tx.metadata?.isReversal && tx.metadata?.reversesTxId), 'reversal entries exist');
});

test('F-20 deliver on posting and deliver later make the same entries', async t => {
  const onPosting = await makeHarness();
  t.after(onPosting.close);
  assert.equal((await run(onPosting, 'invoice.create', { invoice: invoiceDoc(`${WS}_auto`, 2) })).status, 200);
  const auto = cogsEntries(onPosting, `${WS}_auto`);
  assert.equal(stockOf(onPosting), 6);
  assert.equal(auto.length, 1);

  const later = await makeHarness();
  t.after(later.close);
  const changed = await run(later, 'inventory.stockpolicy', { goodsLeaveWith: 'delivery' });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(later.db.read(`workspaces/${WS}`)?.goodsLeaveWith, 'delivery');
  const posted = await run(later, 'invoice.create', { invoice: invoiceDoc(`${WS}_later`, 2) });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(stockOf(later), 8, 'stock waits for Deliver');
  assert.equal(cogsEntries(later, `${WS}_later`).length, 0, 'no cost booked yet');
  const delivered = await run(later, 'invoice.deliver', { invoiceId: `${WS}_later`, deliveryId: 'dlv_abcdef12', date: '2026-07-15' });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
  assert.equal(stockOf(later), 6, 'stock left on Deliver');
  const manual = cogsEntries(later, `${WS}_later`);
  assert.equal(manual.length, 1);
  const shape = (entry: Transaction) => ({
    totalAmountCents: entry.totalAmountCents,
    type: entry.metadata?.type,
    cogsForLineId: entry.metadata?.cogsForLineId,
    inventoryItemId: entry.metadata?.inventoryItemId,
    quantity: entry.metadata?.quantity,
    lines: (entry.lines || []).map(l => [l.accountId, l.amountCents, l.debitCents, l.creditCents]),
  });
  assert.deepEqual(shape(manual[0]), shape(auto[0]), 'the same ledger entry comes out either way');
});

test('F-20 item movement list names the invoice that moved it', async t => {
  const h = await makeHarness();
  t.after(h.close);
  assert.equal((await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_trail`, 1) })).status, 200);
  const moves = h.db.entries('stockMoves').map((row): Record<string, unknown> => ({ ...row.data, id: row.id })).filter(m => m.itemId === ITEM && m.documentId === `${WS}_trail`);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].documentType, 'invoice');
  const trail = stockTrail(moves as never, {
    bills: [], invoices: [{ id: `${WS}_trail`, number: NUMBER, customerId: `${WS}_c1`, customerName: 'Bright Side Co' }],
    creditNotes: [], vendorCredits: [], orders: [], purchaseOrders: [],
    transactions: h.db.entries('transactions').map(row => ({ id: row.id, metadata: row.data.metadata as Record<string, unknown> | undefined })),
    vendors: [], customers: [{ id: `${WS}_c1`, name: 'Bright Side Co' }],
  });
  assert.equal(trail.steps[0].document?.type, 'invoice');
  assert.match(String(trail.steps[0].document?.label), /NORD-1001/);
});

test('F-20 the default setting delivers on posting', async t => {
  assert.equal(goodsLeaveWith({}), 'invoice');
  const h = await makeHarness();
  t.after(h.close);
  assert.equal((await run(h, 'invoice.create', { invoice: invoiceDoc(`${WS}_default`, 1) })).status, 200);
  assert.equal(stockOf(h), 7, 'stock moves when the invoice is posted by default');
  assert.equal(cogsEntries(h, `${WS}_default`).length, 1);
});
