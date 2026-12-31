/**
 * An item that is sold out may be removed, but its sale and its bill stay in the books. When one of them is undone the
 * goods are worth something again, so the card is back too: with its code and prices, its count and its cost. Real server,
 * real database; the figures were worked out by hand.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const url = process.env.LF_TEST_DATABASE_URL;

describe('a removed item comes back with its stock (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, db: Firestore, item: string, sale: string, number = 1;
  before(async () => {
    db = new Firestore({ connectionString: url, max: 2 });
    app = await startCompanies('removed-item');
    c = await app.company({ name: 'Larkmoor Goods', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Paris', labels: {} });
    await c.importRows('customers', [{ name: 'Marrow Bakery' }]);
    await c.importRows('vendors', [{ name: 'Flintlock Paper' }]);
    await c.importRows('items', [{ name: 'Lamp', sku: 'LMP-1' }]);
    item = await c.idOf('inventory', 'Lamp');
    await c.run('inventoryitem.save', { id: item, unitPriceCents: 50_00, reorderPoint: 4 });
    // 2 lamps bought for 40.00, both sold for 100.00
    await c.bill('B-1', 'Flintlock Paper', '2026-03-01', '2026-03-31', [['1300', 40_00, undefined, { itemId: item, quantity: 2 }]]);
    sale = await c.invoice('S-1', 'Marrow Bakery', '2026-03-05', '2026-04-05', [['4000', 100_00, undefined, { itemId: item, quantity: 2, rateCents: 50_00 }]]);
  });
  after(async () => { await app?.stop(); await db?.terminate(); });

  const card = async (): Promise<Row | undefined> => (await c.rows('inventory')).find(i => i.id === item);
  const kept = async () => (await db.collection('deletedItems').doc(`${c.id}_${item}`).get()).data();
  const inventory = async () => (await c.trialBalance('2026-12-31'))['1300'] || 0;
  const remove = async () => { await c.run('inventoryitem.delete', { id: item }); assert.equal(await card(), undefined); };
  const save = async (id: string, change: Row) => {
    const { id: _id, ...data } = (await c.rows('invoices')).find(i => i.id === id)!;
    return c.run('document.post', { action: 'update', collection: 'invoices', docId: id, data: { ...data, ...change } });
  };

  test('correcting its sale to one lamp: one lamp of 20.00 is back, with its code and prices', async () => {
    await remove();
    assert.equal((await kept())?.item.sku, 'LMP-1');
    assert.equal(await inventory(), 0);
    const [line] = (await c.rows('invoices')).find(i => i.id === sale)!.items;
    await save(sale, { amountCents: 50_00, items: [{ ...line, quantity: 1, amountCents: 50_00 }] });
    const back = await card();
    assert.deepEqual([back?.name, back?.sku, back?.unitPriceCents, back?.reorderPoint, back?.quantityAtHand, back?.unitCostCents], ['Lamp', 'LMP-1', 50_00, 4, 1, 20_00]);
    assert.equal(await inventory(), 20_00);
    assert.equal(await kept(), undefined, 'the kept copy is used up');
  });

  test('an item with stock, or with more sold than there was, is not removed: the books still carry its value', async () => {
    const refused = await c.refused('inventoryitem.delete', { id: item });
    assert.equal(refused.status, 409);
    // 3 more lamps sold with 1 there: 2 below zero
    const over = await c.invoice(`S-${++number}`, 'Marrow Bakery', '2026-03-06', '2026-04-05', [['4000', 150_00, undefined, { itemId: item, quantity: 3, rateCents: 50_00 }]]);
    assert.equal((await card())?.quantityAtHand, -2);
    assert.equal((await c.refused('inventoryitem.delete', { id: item })).status, 409);
    await save(over, { status: 'void' });
    assert.equal((await card())?.quantityAtHand, 1);
  });

  test('sold again after it was removed: the sale has its cost, and the card shows what is owed', async () => {
    // the last lamp goes
    await c.invoice(`S-${++number}`, 'Marrow Bakery', '2026-03-07', '2026-04-05', [['4000', 50_00, undefined, { itemId: item, quantity: 1, rateCents: 50_00 }]]);
    await remove();
    const again = await c.invoice(`S-${++number}`, 'Marrow Bakery', '2026-03-08', '2026-04-05', [['4000', 50_00, undefined, { itemId: item, quantity: 1, rateCents: 50_00 }]]);
    assert.equal((await card())?.quantityAtHand, -1);
    assert.equal(await inventory(), -20_00);
    await save(again, { status: 'void' });
    assert.equal((await card())?.quantityAtHand, 0);
    assert.equal(await inventory(), 0);
  });

  test('removed before copies were kept: its name and cost come back from its stock history', async () => {
    await remove();
    await db.collection('deletedItems').doc(`${c.id}_${item}`).delete();
    // the sale of one lamp is voided: one lamp of 20.00
    await save(sale, { status: 'void' });
    const back = await card();
    assert.deepEqual([back?.name, back?.quantityAtHand, back?.unitCostCents], ['Lamp', 1, 20_00]);
    assert.equal(await inventory(), 20_00);
  });
});
