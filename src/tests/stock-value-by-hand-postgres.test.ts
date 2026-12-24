/**
 * What the random stock plays (stock-play-postgres.test.ts) found, each once more with figures worked out by hand: the units
 * on hand × their average cost, the item's history and the Inventory account (1300) say the same.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { averageAfter, stockWorthCents, unitCostMicroCentsOf, valueOfUnits } from '../lib/averageCost';
import { lineAmount } from '../lib/txFilters';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

test('the average: a lot of 3 for 1.00 leaves as 0.33, 0.34 and 0.33, and nothing is left', () => {
  let micro = averageAfter(0, 0, 3, 100), onHand = 3;
  const out: number[] = [];
  for (; onHand > 0; onHand -= 1) {
    const value = valueOfUnits(-1, micro);
    out.push(value);
    micro = averageAfter(onHand, micro, -1, value);
  }
  assert.deepEqual(out, [-33, -34, -33]);
});

test('the average: below zero keeps the last cost, and goods coming in after a guess that was too high stand at their own price', () => {
  assert.equal(averageAfter(1, 500_000_000, -3, -1500), 500_000_000, '1 on hand, 3 sold: still 5.00');
  // 2 owed at 5.00 and 3 came in for 6.00: 1 on hand cannot be worth 6.00 − 10.00, so it stands at 2.00
  assert.equal(averageAfter(-2, 500_000_000, 3, 600), 200_000_000);
  assert.equal(stockWorthCents({ quantityAtHand: 3, unitCostCents: 33, unitCostMicroCents: 33_333_333 }), 100, 'not 3 × 0.33');
  assert.equal(stockWorthCents({ quantityAtHand: -3, unitCostCents: 33 }), 0);
  assert.equal(unitCostMicroCentsOf({ unitCostCents: 40, unitCostMicroCents: 33_333_333 }), 40_000_000, 'the cost in cents is newer');
});

describe('stock and Inventory by hand', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('stock-by-hand');
    c = await app.company({ name: 'Marsh & Finch', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Dublin', labels: { location: { values: ['Dock Four', 'Canal Yard'], ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    await c.addAccount('5990', 'Stock differences', 'expense', 'Expense');
  });
  after(async () => { await app?.stop(); });

  const place = { location: 'Dock Four' };
  const item = async (name: string): Promise<string> => { await c.importRows('items', [{ name, sku: name.toUpperCase() }]); return c.idOf('inventory', name); };
  const buy = async (number: string, date: string, itemId: string, quantity: number, amount: number) => {
    await c.bill(number, 'Claywork', date, '2026-12-31', [['1300', amount, place, { itemId, quantity }]]);
    return (await c.rows('bills')).find(b => b.number === number)!;
  };
  const sell = async (number: string, date: string, lines: Array<[itemId: string, quantity: number]>) => {
    await c.invoice(number, 'Acme', date, '2026-12-31', lines.map(([itemId, quantity]) => ['4000', quantity * 2_000, place, { itemId, quantity, rateCents: 2_000 }]));
    return (await c.rows('invoices')).find(i => i.number === number)!;
  };
  const save = (collection: string, document: Row, change: Row) => c.refused('document.post', { action: 'update', collection, docId: document.id, data: { ...document, ...change } });
  const come = (number: string, invoice: Row, quantity: number) => c.refused('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_${number}`, data: { number, customerId: invoice.customerId, customerName: 'Acme', invoiceId: invoice.id, date: '2026-03-20', status: 'open', currency: 'EUR', amountCents: 2_000 * quantity, remainingCents: 2_000 * quantity, returnedGoods: [{ invoiceLineId: invoice.items[0].id, itemId: invoice.items[0].itemId, quantity }] } });
  const adjust = (itemId: string) => ({ inventoryAccountId: c.account('1300'), offsetAccountId: c.account('5990'), date: '2026-03-25', itemId });
  const repost = async () => {
    const answer = await fetch(`${app.base}/api/v1/repost`, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, body: JSON.stringify({ workspaceId: c.id }) });
    assert.equal(answer.status, 200, await answer.clone().text());
  };
  /** Units on hand, cost in cents, worth of the history, and what the entries that name the item put into Inventory. */
  const stock = async (itemId: string) => {
    const [items, moves, entries] = await Promise.all([c.rows('inventory'), c.rows('stockMoves'), c.rows('transactions')]);
    const own = moves.filter(m => m.itemId === itemId), from = new Set(own.map(m => m.transactionId)), it = items.find(i => i.id === itemId)!;
    return {
      units: it.quantityAtHand, cost: it.unitCostCents, history: own.reduce((s, m) => s + m.valueCents, 0),
      inventory: entries.filter(t => from.has(t.id)).flatMap(t => (t.lines as Row[]).filter(l => l.accountId === c.account('1300')).map(l => lineAmount(l as never, t as never, 'EUR'))).reduce((a, b) => a + b, 0),
    };
  };

  test('saving an invoice again, or voiding it, leaves the goods that came back where they are', async () => {
    const id = await item('Tern');
    await buy('B-1', '2026-03-01', id, 10, 5_000);
    const invoice = await sell('I-1', '2026-03-05', [[id, 4]]);
    assert.equal((await come('CN-1', invoice, 1)).status, 200);
    // 10 bought at 5.00, 4 sold, 1 came back: 7 on hand worth 35.00
    assert.deepEqual(await stock(id), { units: 7, cost: 500, history: 3_500, inventory: 3_500 });
    const again = await save('invoices', invoice, { notes: 'Thank you' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(await stock(id), { units: 7, cost: 500, history: 3_500, inventory: 3_500 });
    const note = (await c.rows('creditNotes')).find(n => n.number === 'CN-1')!;
    const undone = await save('creditNotes', note, { status: 'void' });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual(await stock(id), { units: 6, cost: 500, history: 3_000, inventory: 3_000 });
  });

  test('an invoice or a bill cannot be corrected below what already came back or went back', async () => {
    const id = await item('Heron');
    const bill = await buy('B-2', '2026-03-01', id, 10, 5_000);
    const invoice = await sell('I-2', '2026-03-05', [[id, 4]]);
    assert.equal((await come('CN-2', invoice, 3)).status, 200);
    const fewer = await save('invoices', invoice, { items: [{ ...invoice.items[0], quantity: 2 }] });
    assert.equal(fewer.status, 409);
    assert.match(String(fewer.body.message ?? fewer.body.error), /Only 2 of that item were sold/);
    const sent = await c.refused('document.post', { action: 'create', collection: 'vendorCredits', docId: `${c.id}_VC-2`, data: { number: 'VC-2', vendorId: bill.vendorId, vendorName: 'Claywork', billId: bill.id, date: '2026-03-21', status: 'open', currency: 'EUR', amountCents: 2_500, remainingCents: 2_500, returnedGoods: [{ billLine: 0, itemId: id, quantity: 5, valueCents: 2_500 }] } });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const smaller = await save('bills', bill, { splits: [{ ...bill.splits[0], quantity: 4 }] });
    assert.equal(smaller.status, 409);
    assert.match(String(smaller.body.message ?? smaller.body.error), /Only 4 of that item came in/);
    // 10 in, 4 sold, 3 back, 5 sent back: 4 on hand at 5.00
    assert.deepEqual(await stock(id), { units: 4, cost: 500, history: 2_000, inventory: 2_000 });
  });

  test('the price of a bill corrected with the same quantity changes what the stock is worth', async () => {
    const id = await item('Plover');
    const bill = await buy('B-3', '2026-03-01', id, 10, 5_000);
    const saved = await save('bills', bill, { amountCents: 6_000, splits: [{ ...bill.splits[0], amountCents: 6_000 }] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(await stock(id), { units: 10, cost: 600, history: 6_000, inventory: 6_000 });
  });

  test('a sale that was voided counts for nothing when the cost is worked out again', async () => {
    const id = await item('Siskin');
    const bill = await buy('B-8', '2026-03-01', id, 2, 200);
    const invoice = await sell('I-8', '2026-03-05', [[id, 2]]);
    // the bill was 6.00: both units went out for 2.00, so 4.00 is left with nothing on hand; then the sale is voided
    assert.equal((await save('bills', bill, { amountCents: 600, splits: [{ ...bill.splits[0], amountCents: 600 }] })).status, 200);
    assert.equal((await save('invoices', invoice, { status: 'void' })).status, 200);
    await repost();
    assert.deepEqual(await stock(id), { units: 2, cost: 300, history: 600, inventory: 600 });
  });

  test('3 bought for 1.00: two lines of one invoice, one written off, and nothing is left behind', async () => {
    const id = await item('Knot');
    await buy('B-4', '2026-03-01', id, 3, 100);
    await sell('I-4', '2026-03-05', [[id, 1], [id, 1]]);
    // 0.33 and 0.34 went out: 0.33 left
    assert.deepEqual(await stock(id), { units: 1, cost: 33, history: 33, inventory: 33 });
    const off = await c.run('inventory.adjust', { ...adjust(id), quantityChange: -1, locationId: 'Dock Four' }) as Row;
    assert.deepEqual({ ...await stock(id), cost: 0 }, { units: 0, cost: 0, history: 0, inventory: 0 });
    const entry = (await c.rows('transactions')).find(t => t.id === off.transactionId)!;
    assert.deepEqual((entry.lines as Row[]).map(l => [l.amountCents, l.dimensions?.location]), [[-33, 'Dock Four'], [33, 'Dock Four']], 'both sides carry the warehouse');
  });

  test('a count of two items, one less and one more, is corrected on the difference account, not on the other item', async () => {
    const less = await item('Snipe'), more = await item('Ruff');
    await buy('B-5', '2026-03-10', less, 10, 1_000);
    await buy('B-6', '2026-03-10', more, 10, 2_000);
    const { itemId: _one, ...accounts } = adjust(less);
    const count = await c.run('inventory.count', { ...accounts, counts: [{ itemId: less, counted: 9 }, { itemId: more, counted: 12 }], locationId: 'Dock Four' }) as Row;
    // a bill entered late: 10 more at 3.00 from before the count, so the average on that day was 2.00, not 1.00
    await buy('B-7', '2026-03-02', less, 10, 3_000);
    await repost();
    const fix = (await c.rows('transactions')).find(t => t.metadata?.type === 'repost-cogs-adjust' && t.metadata.correctsTxId === count.transactionId);
    assert.ok(fix, 'the count is corrected');
    // the one missing cost 2.00, not 1.00: Inventory 1.00 less, the difference 1.00 more
    assert.deepEqual((fix.lines as Row[]).map(l => [l.accountId, l.amountCents, l.dimensions?.location]), [[c.account('1300'), -100, 'Dock Four'], [c.account('5990'), 100, 'Dock Four']]);
    const now = await stock(less);
    assert.deepEqual([now.units, now.cost, now.history], [19, 200, 3_800]);
  });
});
