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
});
