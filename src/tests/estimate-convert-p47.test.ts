/**
 * #1333 P4.7 independent review: an expired quote is closed and is not converted; a non-stock
 * order part cannot change the lines the order itself gives it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Estimate } from '../types';
import { orderPartInvoice, orderProgress } from '../lib/salesOrders';
import { buildWholeInvoice, quote, runConvert, seedBooks } from './helpers/estimateConvertTestUtils';
import { MemoryDb, owner, workspaceId } from './helpers/commandTestUtils';

process.env.SYSTEM_SALT ||= 'estimate-convert-test-salt-0123456789abcdef';

test('an expired quote is closed and not converted into an invoice', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote({ status: 'expired' }));
  const refused = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote()), postingDay: '2026-12-11' });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.code, 'CONFLICT');
    assert.match(String(refused.message), /expired/i);
  }
  assert.equal(db.entries('invoices').length, 0, 'no invoice was written');
  assert.equal(db.read('estimates/est_1')!.status, 'expired', 'the quote stays closed');
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, undefined);
});

test('a non-stock part cannot change order-line description, account, tax rate or item', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({
    status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
    lines: [{ description: 'Consulting', quantity: 1, unitPriceCents: 250_000, amountCents: 250_000 }],
  });
  db.seed('estimates/est_1', order);
  const progress = orderProgress(order as unknown as Estimate, []);
  const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, '50% of order EST-1042');
  const baseLine = (draft.items || [])[0] as Record<string, unknown>;
  const mutated: Array<[string, Record<string, unknown>]> = [
    ['another description', { ...baseLine, description: 'Totally different' }],
    ['an account', { ...baseLine, accountId: 'attacker_account' }],
    ['a tax rate', { ...baseLine, taxRate: 99 }],
    ['a stock item', { ...baseLine, itemId: 'some_item' }],
    ['another metadata link', { ...baseLine, metadata: { orderLine: 1 } }],
    ['a different amount', { ...baseLine, amountCents: 50_000 }],
  ];
  for (const [label, line] of mutated) {
    const id = `invoice-bad-${label.replace(/\W+/g, '-')}`;
    const refused = await runConvert(db, {
      id: 'est_1',
      invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number: 'INV-BAD', currency: 'USD', items: [line] },
      postingDay: '2026-12-11', partCents: 100_000,
    });
    assert.equal(refused.ok, false, label);
    if (!refused.ok) assert.equal(refused.code, 'INVALID_INPUT', label);
    assert.equal(db.entries('invoices').length, 0, `${label}: nothing was written`);
    assert.equal(db.read('estimates/est_1')!.status, 'accepted', `${label}: the order is untouched`);
  }

  const clean = await runConvert(db, {
    id: 'est_1',
    invoice: { ...draft, id: 'invoice-clean-part', uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number: 'INV-CLEAN', currency: 'USD' },
    postingDay: '2026-12-11', partCents: 100_000,
  });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(db.entries('invoices').length, 1);
});
