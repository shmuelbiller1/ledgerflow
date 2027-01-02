/**
 * What goods cost when they left stays what it was. Worked by hand: 10 bought at 10.00, 2 sold in March (20.00), 8 more
 * bought at 14.00. Correcting a text on the March invoice changes nothing of the cost; selling 3 instead of 2 adds one at
 * today's average; naming another cost on the line is a person's own choice and wins.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('an invoice saved again keeps the cost its goods left at', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, itemId: string, invoiceId: string;
  before(async () => {
    app = await startCompanies('cost-kept');
    c = await app.company({ name: 'Marl & Moss', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Dublin', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    await c.importRows('items', [{ name: 'Lamp', sku: 'LMP', unitPriceCents: '30.00' }]);
    itemId = (await c.rows('inventory'))[0].id;
    await c.bill('B-1', 'Claywork', '2026-03-02', '2026-04-01', [['1300', 100_00, undefined, { itemId, quantity: 10 }]]);
    invoiceId = await c.invoice('I-1', 'Acme', '2026-03-05', '2026-04-05', [['4000', 60_00, undefined, { itemId, quantity: 2, rateCents: 30_00 }]]);
    await c.bill('B-2', 'Claywork', '2026-05-02', '2026-06-01', [['1300', 112_00, undefined, { itemId, quantity: 8 }]]);
  });
  after(async () => { await app?.stop(); });

  /** Cost of goods sold in March, and what is on the stock account. */
  const books = async () => {
    const tb = await c.trialBalance('2026-12-31'), march = await c.report('profit-and-loss', { startDate: '2026-03-01', endDate: '2026-03-31' });
    return { march: march.cogs.total, stock: tb['1300'] };
  };
  const save = async (change: (line: Row) => Row, more: Row = {}) => {
    const stored = (await c.rows('invoices')).find(i => i.id === invoiceId)!;
    const items = stored.items.map(change);
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: invoiceId, data: { ...stored, items, amountCents: items.reduce((sum: number, l: Row) => sum + l.amountCents, 0), ...more } });
  };

  test('a corrected text, then another quantity, then a cost of one\'s own', { timeout: 60_000 }, async () => {
    assert.deepEqual(await books(), { march: 20_00, stock: 192_00 });
    await save(l => ({ ...l, description: 'Lamp, brass' }), { notes: 'Thank you' });
    assert.deepEqual(await books(), { march: 20_00, stock: 192_00 });
    // 16 on hand for 192.00: one more leaves at 12.00
    await save(l => ({ ...l, quantity: 3, amountCents: 90_00 }));
    assert.deepEqual(await books(), { march: 32_00, stock: 180_00 });
    await save(l => ({ ...l, unitCostCents: 9_00 }));
    assert.deepEqual(await books(), { march: 27_00, stock: 185_00 });
  });

  test('a cost run after a late bill is in the profit and loss at once', { timeout: 60_000 }, async () => {
    // 10 more for 50.00, dated before the sale: 3 of the 20 leave at 7.50
    await save(({ unitCostCents: _own, ...l }) => l);
    await books(); // the answer the server keeps for a minute
    await c.bill('B-0', 'Claywork', '2026-03-01', '2026-04-01', [['1300', 50_00, undefined, { itemId, quantity: 10 }]]);
    await books();
    const answer = await callApi(app.base, 'POST', '/api/v1/repost', { token: app.token, body: { workspaceId: c.id } });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    assert.deepEqual(await books(), { march: 22_50, stock: 100_00 + 112_00 + 50_00 - 22_50 });
  });

  // found by an independent check of the first version of this rule
  describe('and in the harder cases', () => {
    let n = 0;
    const item = async () => {
      const name = `Vase ${++n}`;
      await c.importRows('items', [{ name, sku: `V-${n}`, unitPriceCents: '30.00' }]);
      return (await c.rows('inventory')).find(i => i.name === name)!.id as string;
    };
    const buy = (id: string, quantity: number, cents: number, day: string) => c.bill(`VB-${++n}`, 'Claywork', day, '2026-07-01', [['1300', quantity * cents, undefined, { itemId: id, quantity }]]);
    const sell = (id: string, lines: Row[], day = '2026-03-05') => c.invoice(`VI-${++n}`, 'Acme', day, '2026-07-01', lines.map(l => ['4000', l.quantity * 30_00, undefined, { itemId: id, rateCents: 30_00, ...l }]) as never);
    const again = async (id: string, change: (items: Row[]) => Row[]) => {
      const stored = (await c.rows('invoices')).find(i => i.id === id)!, items = change(stored.items).map(l => ({ ...l, amountCents: l.quantity * 30_00 }));
      return c.refused('document.post', { action: 'update', collection: 'invoices', docId: id, data: { ...stored, items, amountCents: items.reduce((sum, l) => sum + l.amountCents, 0) } });
    };
    /** The invoice's cost of goods, and what is left of the item: units and value. */
    const state = async (invoice: string, id: string) => {
      const entries = await c.rows('transactions'), of = new Set(entries.filter(t => t.metadata?.cogsForInvoiceId === invoice && !t.metadata.isReversal).map(t => t.id));
      for (const t of entries) if (of.has(t.metadata?.correctsTxId)) of.add(t.id);
      const cost = entries.filter(t => of.has(t.id) || of.has(t.metadata?.reversesTxId)).flatMap(t => t.lines as Row[]).filter(l => l.accountId !== c.account('1300')).reduce((sum, l) => sum + l.amountCents, 0);
      const moves = (await c.rows('stockMoves')).filter(m => m.itemId === id);
      return [cost, moves.reduce((sum, m) => sum + m.quantity, 0), moves.reduce((sum, m) => sum + m.valueCents, 0)];
    };
    const costRun = async () => { await callApi(app.base, 'POST', '/api/v1/repost', { token: app.token, body: { workspaceId: c.id } }); };
    const text = (items: Row[]) => items.map(l => ({ ...l, description: `Vase, blue ${++n}` }));
    const ledgerOf = async (invoice: string) => (await c.rows('transactions'))
      .filter(t => t.metadata?.invoiceId === invoice)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));

    test('a corrected cost stays through every saving, also when the form named the cost on the line', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ quantity: 2, unitCostCents: 10_00 }]);
      await buy(id, 10, 20_00, '2026-03-01');
      await costRun();
      assert.deepEqual(await state(invoice, id), [30_00, 18, 270_00]);
      for (const _ of [1, 2, 3]) { assert.equal((await again(invoice, text)).status, 200); assert.deepEqual(await state(invoice, id), [30_00, 18, 270_00]); }
    });
    test('a cost a person names after a cost run wins, also when it is the first cost again', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ quantity: 2 }]);
      await buy(id, 10, 20_00, '2026-03-01');
      await costRun();
      assert.equal((await again(invoice, text)).status, 200);
      assert.equal((await again(invoice, items => items.map(l => ({ ...l, unitCostCents: 10_00 })))).status, 200);
      assert.deepEqual(await state(invoice, id), [20_00, 18, 280_00]);
    });
    test('an added unit is one still on the shelf, whichever line it is on', { timeout: 60_000 }, async () => {
      for (const raised of [0, 1]) {
        const id = await item();
        await buy(id, 4, 10_00, '2026-03-02');
        const invoice = await sell(id, [{ quantity: 2 }, { quantity: 2 }]);
        await buy(id, 1, 14_00, '2026-05-02');
        assert.equal((await again(invoice, items => items.map((l, i) => (i === raised ? { ...l, quantity: 3 } : l)))).status, 200);
        assert.deepEqual(await state(invoice, id), [54_00, 0, 0]);
      }
    });
    test('goods sold ahead of their purchase take its cost when the invoice is saved again', { timeout: 60_000 }, async () => {
      const id = await item();
      const invoice = await sell(id, [{ quantity: 2 }]);
      await buy(id, 10, 10_00, '2026-03-01');
      assert.equal((await again(invoice, text)).status, 200);
      assert.deepEqual(await state(invoice, id), [20_00, 8, 80_00]);
    });
    test('a posted invoice saved again keeps its stock cost and its ledger', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ quantity: 2 }]);
      const beforeState = await state(invoice, id);
      assert.deepEqual(beforeState, [20_00, 8, 80_00]);
      const beforeLedger = await ledgerOf(invoice);
      assert.equal((await again(invoice, text)).status, 200);
      assert.deepEqual(await state(invoice, id), beforeState, 'the recorded stock cost is unchanged');
      assert.deepEqual(await ledgerOf(invoice), beforeLedger, 'the ledger entries are unchanged');
    });
    test('two lines under one id both keep their goods', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ id: 'a', quantity: 2 }, { id: 'a', quantity: 2 }]);
      assert.equal((await again(invoice, text)).status, 200);
      assert.deepEqual(await state(invoice, id), [40_00, 6, 60_00]);
    });
    test('a line added under an id that is there already sells goods of its own', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 4, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ id: 'a', quantity: 2 }]);
      await buy(id, 2, 14_00, '2026-05-02');
      // 4 left for 48.00: the two sold before stay at 10.00, the two added leave at 12.00
      assert.equal((await again(invoice, items => [...items, { ...items[0], quantity: 2 }])).status, 200);
      assert.deepEqual(await state(invoice, id), [44_00, 2, 24_00]);
    });
    test('a cost taken off the line again is remembered as taken off', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ quantity: 2, unitCostCents: 10_00 }]);
      assert.equal((await again(invoice, items => items.map(({ unitCostCents: _own, ...l }) => l))).status, 200);
      await buy(id, 8, 14_00, '2026-05-02');
      assert.equal((await again(invoice, text)).status, 200);
      assert.deepEqual(await state(invoice, id), [20_00, 16, 192_00]);
    });
    test('a line can be added to an invoice that shipped its goods before deliveries did', { timeout: 60_000 }, async () => {
      const id = await item();
      await buy(id, 10, 10_00, '2026-03-02');
      const invoice = await sell(id, [{ quantity: 2 }]);
      await app.db.collection('invoices').doc(invoice).update({ metadata: { convertedFromEstimateId: 'order-1' } });
      await app.db.collection('workspaces').doc(c.id).update({ goodsLeaveWith: 'delivery' });
      const added = await again(invoice, items => [...items, { ...items[0], id: 'more', quantity: 1 }]);
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.deepEqual(await state(invoice, id), [30_00, 7, 70_00]);
    });
  });
});
