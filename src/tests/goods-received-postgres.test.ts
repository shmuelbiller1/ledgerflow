/**
 * Goods received before the supplier's bill, as an action of its own (#1620), against the running server and a real
 * PostgreSQL: parts of a delivery, goods sent back, two people at once, more than was ordered, and a delivery taken back.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const DAY = '2026-03-02';

describe('goods received on a purchase order', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company, n = 0;
  before(async () => {
    app = await startCompanies('goods-received');
    c = await app.company({ name: 'Tidewater Lamps', currency: 'JPY', timezone: 'Asia/Tokyo', labels: {}, kinds: ['multi_brand_ecommerce'] });
  });
  after(() => app?.stop());

  const order = async (status = 'approved') => {
    n += 1;
    const items = [
      { id: 'shade', description: 'Paper', quantity: 10, unitPriceCents: 1_500, totalCents: 15_000, receivedQuantity: 0 },
      // the same words on a second line: each is counted by itself
      { id: 'cord', description: 'Paper', quantity: 0.3, unitPriceCents: 1_000, totalCents: 300, receivedQuantity: 0 },
    ];
    const { id } = await c.run('record.save', { collection: 'purchaseOrders', create: true, data: { poNumber: `PO-${n}`, vendorId: 'v', vendorName: 'Saltmarsh', issueDate: DAY, status, items, receipts: [], totalAmountCents: 15_300, currency: 'JPY' } });
    return String(id);
  };
  const read = async (id: string) => (await c.rows('purchaseOrders')).find(row => row.id === id)!;
  const received = (row: Row) => row.items.map((item: Row) => item.receivedQuantity);

  test('it comes in parts; the last one completes the order; nothing is posted', async () => {
    const id = await order(), before = (await c.rows('transactions')).length;
    const first = await c.run('purchaseorder.receive', { id, receivedDate: '2026-03-05', lines: [{ poItemId: 'shade', quantity: 4, serialNumbers: ['A1', 'A2'], lotNumber: 'L-7', lotExpiryDate: '2027-01-31' }, { poItemId: 'cord', quantity: 0.1 }] });
    assert.deepEqual([first.receiptNumber, first.status], [`GR-PO-${n}-1`, 'partially_received']);
    const kept = (await read(id)).receipts[0];
    assert.deepEqual([kept.receivedDate, kept.status, kept.items[0].serialNumbers, kept.items[0].lotNumber, kept.items[0].lotExpiryDate], ['2026-03-05', 'verified', ['A1', 'A2'], 'L-7', '2027-01-31']);
    // no lines given: everything the order still waits for
    const rest = await c.run('purchaseorder.receive', { id });
    assert.deepEqual([rest.receiptNumber, rest.status], [`GR-PO-${n}-2`, 'received']);
    assert.deepEqual(received(await read(id)), [10, 0.3]);
    assert.equal((await c.refused('purchaseorder.receive', { id })).status, 409);
    assert.equal((await c.rows('transactions')).length, before);
  });

  test('goods sent back at the door are written down and not counted', async () => {
    const id = await order();
    const sent = await c.run('purchaseorder.receive', { id, condition: 'rejected', lines: [{ poItemId: 'shade', quantity: 10 }] });
    assert.equal(sent.status, 'approved');
    const row = await read(id);
    assert.deepEqual([received(row), row.receipts[0].status, row.receipts[0].items[0].condition], [[0, 0], 'discrepancy', 'rejected']);
  });

  test('two people record the same delivery: the second is told; without that sign both count', async () => {
    const id = await order(), lines = (quantity: number) => [{ poItemId: 'shade', quantity }];
    await c.run('purchaseorder.receive', { id, lines: lines(4), deliveriesSeen: 0 });
    const second = await c.refused('purchaseorder.receive', { id, lines: lines(5), deliveriesSeen: 0 });
    assert.equal(second.status, 409);
    assert.match(second.body.message, /Another delivery was recorded/);
    await Promise.all([c.run('purchaseorder.receive', { id, lines: lines(1) }), c.run('purchaseorder.receive', { id, lines: lines(2) })]);
    const row = await read(id);
    assert.equal(row.items[0].receivedQuantity, 7);
    assert.equal(new Set(row.receipts.map((receipt: Row) => receipt.receiptNumber)).size, 3);
  });

  test('taken back, the order waits for the goods again; not once it is billed', async () => {
    const id = await order();
    const one = await c.run('purchaseorder.receive', { id, lines: [{ poItemId: 'shade', quantity: 4 }] });
    const two = await c.run('purchaseorder.receive', { id, lines: [{ poItemId: 'shade', quantity: 6 }, { poItemId: 'cord', quantity: 0.3 }] });
    assert.equal(two.status, 'received');
    assert.equal((await c.run('purchaseorder.undoreceipt', { id, receiptId: one.receiptId })).status, 'partially_received');
    assert.deepEqual(received(await read(id)), [6, 0.3]);
    assert.equal((await c.refused('purchaseorder.undoreceipt', { id, receiptId: one.receiptId })).status, 404);
    // the next delivery does not get a number that is still in use
    assert.equal((await c.run('purchaseorder.receive', { id })).receiptNumber, `GR-PO-${n}-3`);
    await c.run('record.save', { collection: 'purchaseOrders', id, data: { status: 'billed', billId: 'bill-1' } });
    const billed = await c.refused('purchaseorder.undoreceipt', { id, receiptId: two.receiptId });
    assert.deepEqual([billed.status, billed.body.code], [409, 'CONFLICT']);
  });

  test('taking a delivery back never makes an order live again', async () => {
    for (const status of ['cancelled', 'closed']) {
      const id = await order();
      const one = await c.run('purchaseorder.receive', { id, lines: [{ poItemId: 'shade', quantity: 4 }] });
      assert.deepEqual(one.delivery, ['4 × Paper', `Dated ${(await read(id)).receipts[0].receivedDate}. Nothing is posted: stock and cost come in with the bill`]);
      await app.db.collection('purchaseOrders').doc(id).update({ status });
      assert.equal((await c.run('purchaseorder.undoreceipt', { id, receiptId: one.receiptId })).status, status);
      const row = await read(id);
      assert.deepEqual([row.status, received(row), row.receipts], [status, [0, 0], []]);
    }
    // raised after a delivery and waiting for a decision: correcting the delivery is not that decision
    const id = await order();
    const one = await c.run('purchaseorder.receive', { id, lines: [{ poItemId: 'shade', quantity: 4 }] });
    await app.db.collection('purchaseOrders').doc(id).update({ status: 'pending_approval', approvalStatus: 'pending' });
    assert.equal((await c.run('purchaseorder.undoreceipt', { id, receiptId: one.receiptId })).status, 'pending_approval');
    assert.deepEqual([(await read(id)).status, (await read(id)).approvalStatus], ['pending_approval', 'pending']);
  });

  test('refused: not approved, cancelled, a line of another order, a line or a serial twice, a day that does not exist', async () => {
    for (const status of ['draft', 'cancelled']) assert.equal((await c.refused('purchaseorder.receive', { id: await order(status) })).status, 409, status);
    const id = await order();
    for (const input of [
      { lines: [{ poItemId: 'other', quantity: 1 }] },
      { lines: [{ poItemId: 'shade', quantity: 1 }, { poItemId: 'shade', quantity: 2 }] },
      { lines: [{ poItemId: 'shade', quantity: 2, serialNumbers: ['x1', 'X1'] }] },
      { receivedDate: '2026-02-30' },
      { lines: [{ poItemId: 'shade', quantity: -1 }] },
    ]) assert.equal((await c.refused('purchaseorder.receive', { id, ...input })).status, 400, JSON.stringify(input));
    assert.deepEqual((await read(id)).receipts, []);
    assert.equal((await c.refused('purchaseorder.receive', { id: 'elsewhere' })).status, 404);
  });
});
