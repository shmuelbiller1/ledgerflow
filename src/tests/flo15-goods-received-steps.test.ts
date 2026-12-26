/** A drafted delivery shows the goods, their condition and the day, not only a receipt number. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { sandboxFixture, stepOf } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
describe('goods received as a draft', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('the person who accepts reads what came, and what is taken back', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-goods', tables: ['purchaseOrders'] });
    const path = `purchaseOrders/${f.id('po')}`;
    await live.doc(path).create({ id: f.id('po'), workspaceId: f.workspaceId, uid: f.owner.uid, poNumber: 'PO-1', vendorId: 'v', vendorName: 'Saltmarsh', status: 'approved', currency: 'USD', totalAmountCents: 5000, receipts: [],
      items: [{ id: 'lamp', description: 'Desk lamp', quantity: 5, unitPriceCents: 1000, totalCents: 5000, receivedQuantity: 0 }] });
    const draft = await f.add('purchaseorder.receive', { id: f.id('po'), receivedDate: '2026-03-05', condition: 'damaged', lines: [{ poItemId: 'lamp', quantity: 3, lotNumber: 'L-7' }] });
    assert.deepEqual(stepOf(draft, 'purchaseorder.receive').preview.lines, ['3 × Desk lamp (damaged), lot L-7', 'Dated 2026-03-05. Nothing is posted: stock and cost come in with the bill']);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const [receipt] = (await f.data(path))?.receipts as Array<{ id: string }>;
    const undo = await f.add('purchaseorder.undoreceipt', { id: f.id('po'), receiptId: receipt.id });
    const shown = undo.steps.find(step => step.command === 'purchaseorder.undoreceipt');
    assert.match(shown?.preview.lines.join('\n') ?? '', /3 × Desk lamp \(damaged\), lot L-7\nDated 2026-03-05/);
  });
});
