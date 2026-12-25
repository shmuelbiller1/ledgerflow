/** BUG-09: a delivery or return sent twice is answered from its entries, but only when they are of the same order. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('a delivery sent again', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, other: Company;
  const company = async (name: string) => {
    const made = await app.company({ name, kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Dublin', labels: {} });
    await made.importRows('vendors', [{ name: 'Claywork' }]);
    await made.importRows('items', [{ name: 'Lamp', sku: 'LMP', unitPriceCents: '30.00' }]);
    const itemId = (await made.rows('inventory'))[0].id;
    await made.bill('B-1', 'Claywork', '2026-03-02', '2026-04-01', [['1300', 100_00, undefined, { itemId, quantity: 10 }]]);
    await app.db.collection('workspaces').doc(made.id).update({ goodsLeaveWith: 'delivery' });
    for (const n of [1, 2]) {
      await app.db.collection('estimates').doc(`${made.id}_o${n}`).set({
        workspaceId: made.id, number: `SO-${n}`, status: 'accepted', orderedAt: '2026-03-03T12:00:00Z', date: '2026-03-03', currency: 'EUR', amountCents: 120_00,
        lines: [{ id: 'l1', itemId, description: 'Lamp', quantity: 4, rateCents: 30_00, amountCents: 120_00 }],
      });
    }
    return made;
  };
  before(async () => {
    app = await startCompanies('delivery-replay');
    c = await company('Marl & Moss');
    other = await company('Fern & Flint');
  });
  after(async () => { await app?.stop(); });

  const input = async (of: Company, order: number, ids: Row, quantity: number) => {
    const accounts = await of.rows('chartAccounts'), account = (code: string) => accounts.find(a => String(a.code) === code)!.id;
    return { orderId: `${of.id}_o${order}`, date: '2026-03-10', lines: [{ position: 0, quantity }], inventoryAccountId: account('1300'), cogsAccountId: account('5000'), ...ids };
  };
  const onHand = async (of: Company) => (await of.rows('inventory'))[0].quantityAtHand;

  test('the same order: nothing is posted twice; another order or company: refused, never "already done"', { timeout: 60_000 }, async () => {
    const deliver = async (of: Company, order: number) => of.refused('inventory.deliver', await input(of, order, { deliveryId: 'dlv_abcdef12' }, 2));
    const back = async (of: Company, order: number) => of.refused('inventory.return', await input(of, order, { returnId: 'ret_abcdef12' }, 1));
    await c.run('inventory.deliver', await input(c, 1, { deliveryId: 'dlv_abcdef12' }, 2));
    await c.run('inventory.deliver', await input(c, 1, { deliveryId: 'dlv_abcdef12' }, 2));
    assert.equal(await onHand(c), 8);
    assert.match(JSON.stringify(await deliver(c, 2)), /another order/);
    assert.match(JSON.stringify(await deliver(other, 1)), /another order/);
    await c.run('inventory.deliver', await input(c, 2, { deliveryId: 'dlv_abcdef34' }, 2));
    await other.run('inventory.deliver', await input(other, 1, { deliveryId: 'dlv_abcdef56' }, 2));

    await c.run('inventory.return', await input(c, 1, { returnId: 'ret_abcdef12' }, 1));
    await c.run('inventory.return', await input(c, 1, { returnId: 'ret_abcdef12' }, 1));
    assert.match(JSON.stringify(await back(c, 2)), /another order/);
    assert.match(JSON.stringify(await back(other, 1)), /another order/);
    assert.deepEqual([await onHand(c), await onHand(other)], [7, 8]);
  });

  test('a deleted order does not stop the owner from changing when stock leaves', { timeout: 60_000 }, async () => {
    await app.db.collection('estimates').doc(`${other.id}_o1`).delete();
    await other.run('inventory.stockpolicy', { goodsLeaveWith: 'invoice' });
  });
});
