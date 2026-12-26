import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { remarkLines } from '../areas/sales/domain/documentRemarks';
import { priceDifferences } from '../areas/sales/domain/priceDifferences';
import type { InventoryItem } from '../types';
import { startCompanies, type Companies } from './helpers/companyJourney';

const item = (id: string, unitPriceCents: number, metadata?: Record<string, unknown>) => ({ id, name: id, unitPriceCents, ...(metadata ? { metadata } : {}) }) as unknown as InventoryItem;
const lamp = item('Lamp', 5000), courier = item('Courier', 900, { shippingMethod: { freeAboveCents: 20000 } });
const line = (itemId: string, rateCents: number, quantity = 1) => ({ itemId, quantity, rateCents, amountCents: rateCents * quantity });
const books = { currency: 'EUR' };
const trade = { id: 'pl_trade01', name: 'Trade', discountPercent: 10, customerIds: ['c1'] };

describe('the prices on an invoice somebody typed', () => {
  const asked = (items: unknown[], more: Record<string, unknown> = {}, lists = [trade]) => priceDifferences({ customerId: 'c1', date: '2026-03-02', items, ...more }, [lamp, courier], lists, books);
  test('a customer on a price list has the price of that list, everybody else the price of the item', () => {
    assert.deepEqual(asked([line('Lamp', 4500)]), []);
    assert.deepEqual(asked([{ description: 'Advice', amountCents: 100 }, line('Lamp', 5000)]), [{ line: 2, itemId: 'Lamp', item: 'Lamp', rateCents: 5000, usualCents: 4500, priceList: 'Trade' }]);
    assert.deepEqual(asked([line('Lamp', 5000)], { customerId: 'c2' }), []);
    assert.deepEqual(asked([line('Lamp', 4900)], { customerId: 'c2' }), [{ line: 1, itemId: 'Lamp', item: 'Lamp', rateCents: 4900, usualCents: 5000 }]);
  });
  test('another currency is compared at its rate, one smallest unit off is nothing, and without a rate nothing is said', () => {
    const dollars = (rateCents: number, exchangeRate?: number) => asked([line('Lamp', rateCents)], { customerId: 'c2', currency: 'USD', exchangeRate }, []);
    assert.deepEqual(dollars(5556, 0.9), []);
    assert.deepEqual(dollars(5557, 0.9), []);
    assert.equal(dollars(5000, 0.9)[0].usualCents, 5556);
    assert.deepEqual(dollars(5000), []);
    const listed = (list: object) => asked([line('Lamp', 5000)], { currency: 'USD' }, [{ ...trade, ...list } as never]).map(one => one.usualCents);
    assert.deepEqual(listed({}), [], 'a percentage off a price nobody knows');
    assert.deepEqual(listed({ currency: 'USD', prices: { Lamp: 4800 } }), [4800], 'a price in dollars needs no rate');
    assert.deepEqual(priceDifferences({ customerId: 'c1', items: [line('Repair', 7000)] }, [item('Repair', 0)], [trade], books), [], 'nor off no price at all');
  });
  test('shipping is free from its amount, and an item without a price of its own has no usual price', () => {
    assert.deepEqual(asked([line('Lamp', 4500, 5), line('Courier', 900)], {}, [{ ...trade, discountPercent: 10 }]).map(one => [one.line, one.usualCents]), [[2, 0]]);
    const abroad = item('Abroad', 900, { shippingMethod: { currency: 'GBP' } });
    assert.deepEqual(priceDifferences({ items: [line('Abroad', 1100)] }, [abroad], [], books), [], 'priced in pounds, on an invoice in euro');
    assert.deepEqual(priceDifferences({ items: [line('Repair', 7000)] }, [item('Repair', 0)], [], books), []);
    assert.deepEqual(priceDifferences({ items: [line('Gone', 7000)] }, [lamp], [], books), [], 'an item that is not there');
  });
  test('a long invoice names five lines and says how many more there are', () => {
    const many = Array.from({ length: 7 }, (_, at) => ({ line: at + 1, itemId: 'Lamp', item: 'Lamp', rateCents: 4000, usualCents: 5000 }));
    const said = remarkLines({ priceDifferences: many }, 'EUR');
    assert.equal(said.length, 6);
    assert.equal(said[0], 'Lamp is €40.00 here; its own price is €50.00.');
    assert.equal(said[5], '2 more lines are not at the usual price.');
    assert.equal(remarkLines({ priceDifferences: many.slice(1) }, 'EUR')[5], '1 more line is not at the usual price.');
  });
});

describe('it is said with what was recorded', { concurrency: 1, skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('price-differences'); });
  after(async () => { await app?.stop(); });

  for (const [currency, unit, said] of [['EUR', 100, /Lamp is €50\.00 here; its price on the list Trade is €45\.00\./], ['JPY', 1, /Lamp is ¥50 here; its price on the list Trade is ¥45\./]] as const) {
    test(currency, { timeout: 60_000 }, async () => {
      const c = await app.company({ name: `Alder ${currency}`, kinds: ['service'], currency, timezone: 'Europe/Dublin', labels: {} });
      await c.importRows('customers', [{ name: 'Claywork' }]);
      const customerId = (await c.rows('customers'))[0].id as string;
      const itemId = `lamp-${currency}`;
      await app.db.collection('inventory').doc(itemId).set({ workspaceId: c.id, name: 'Lamp', type: 'service', unitPriceCents: 50 * unit });
      await app.db.collection('workspaces').doc(c.id).update({ priceLists: [{ ...trade, customerIds: [customerId] }] });
      const invoice = (number: string, rate: number) => ({ invoice: { id: `${number}-${currency}`, workspaceId: c.id, customerId, customerName: 'Claywork', number, date: '2026-03-02', dueDate: '2026-04-01', status: 'sent', currency,
        amountCents: rate * unit, items: [{ itemId, description: 'Lamp', quantity: 1, rateCents: rate * unit, amountCents: rate * unit }] } });
      assert.match(JSON.stringify((await c.refused('invoice.create/preview', invoice('I-1', 50))).body), said);
      assert.doesNotMatch(JSON.stringify((await c.refused('invoice.create/preview', invoice('I-1', 45))).body), /price/);
      const answer = JSON.stringify(await c.run('invoice.create', invoice('I-1', 50)));
      assert.match(answer, new RegExp(`"priceDifferences":\\[\\{"line":1,"itemId":"${itemId}","item":"Lamp","rateCents":${50 * unit},"usualCents":${45 * unit},"priceList":"Trade"\\}\\]`));
      assert.doesNotMatch(JSON.stringify(await c.run('invoice.create', invoice('I-2', 45))), /priceDifferences/);
      const { rows } = await app.db.pool.query('select (data->>\'amountCents\')::int as amount from public."invoices" where id = $1', [`I-1-${currency}`]);
      assert.deepEqual(rows, [{ amount: 50 * unit }], 'the price somebody typed stays');
    });
  }
});
