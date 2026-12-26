/** The bill window says beforehand what the server decides: the amount owed with its tax, against the server's own limit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { billDecision, copyBillLine } from '../areas/purchases/domain/billEntry';
import type { Bill } from '../types';

const limit = { billThresholdCents: 100_000 };
const ask = (amountCents: number, more: Partial<Parameters<typeof billDecision>[0]> = {}) =>
  billDecision({ asked: 'approved', bill: { currency: 'USD', amountCents }, home: 'USD', invoiceApproval: limit, lockedToPending: false, ...more });

test('over the limit is held first; at the limit it is free, as the server has it', () => {
  assert.deepEqual(ask(100_000), { status: 'approved', notTheirs: false, overLimit: false, deciding: false });
  assert.deepEqual(ask(100_001), { status: 'pending', notTheirs: false, overLimit: true, deciding: false });
  assert.equal(ask(500_000, { asked: 'draft' }).status, 'draft');
});

test('another currency is measured in the books’ own, by its own smallest unit', () => {
  // 1,200 dinars of three decimals at 3.25 are 3,900.00 dollars; 90,000 yen at 0.0067 are 603.00
  assert.equal(ask(1_200_000, { bill: { currency: 'KWD', exchangeRate: 3.25, amountCents: 1_200_000 } }).overLimit, true);
  assert.equal(ask(90_000, { bill: { currency: 'JPY', exchangeRate: 0.0067, amountCents: 90_000 } }).overLimit, false);
});

test('a held bill is decided once; raised, the limit counts again', () => {
  const saved: Partial<Bill> = { status: 'pending', currency: 'USD', amountCents: 250_000 };
  assert.deepEqual(ask(250_000, { saved }), { status: 'approved', notTheirs: false, overLimit: false, deciding: true });
  assert.equal(ask(250_001, { saved }).status, 'pending');
  assert.equal(ask(0, { saved }).deciding, false);
});

test('somebody who may not decide a held bill can correct or withdraw it, not release it', () => {
  const saved: Partial<Bill> = { status: 'pending', currency: 'USD', amountCents: 250_000 };
  for (const asked of ['unpaid', 'approved'] as const) assert.deepEqual([ask(250_000, { saved, asked, lockedToPending: true }).status, ask(250_000, { saved, asked, lockedToPending: true }).notTheirs], ['pending', true]);
  assert.equal(ask(250_000, { saved, asked: 'draft', lockedToPending: true }).status, 'draft');
});

test('a claim that was approved and goes up waits again, unless the owner turned that off', () => {
  const saved: Partial<Bill> = { status: 'approved', currency: 'USD', amountCents: 5_000, metadata: { expenseClaim: { state: 'approved' } } };
  assert.equal(ask(6_000, { saved }).overLimit, true);
  assert.equal(ask(6_000, { saved, invoiceApproval: { ...limit, raisedClaimsWait: false } }).overLimit, false);
});

test('a line copied to a new bill leaves the order line behind', () => {
  const line = { amountCents: 500, accountId: 'a', description: 'Paper', itemId: 'i', quantity: 2, orderLine: 1, orderQuantity: 2 } as NonNullable<Bill['splits']>[number];
  assert.equal(copyBillLine(line).orderLine, 1);
  assert.equal('orderLine' in copyBillLine(line, false), false);
  assert.equal(copyBillLine(line, false).quantity, 2);
});
