/**
 * TB-2 last bit (#2086): an unapplied payment line carries the payment's rate in rateUsedId, not the cleared
 * invoice's rate. Worked example: USD books, EUR invoice at 1.10, EUR payment on the day at 1.12 typed.
 * The cleared line keeps the invoice's 1.10 label; the unapplied rest keeps 1.12, the same rate as its amount.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOffsetLines } from '../server/services/paymentOffsetLines';
import { rateUsedId, type RateUsed } from '../lib/rateUsed';

const bookedRate: RateUsed = { currency: 'EUR', base: 'USD', rate: 1.1, date: '2026-06-02', source: 'document' };
const paymentRate: RateUsed = { currency: 'EUR', base: 'USD', rate: 1.12, date: '2026-06-10', source: 'typed' };
const rateOn = (r: RateUsed | null) => (r ? { rateUsedId: rateUsedId(r) } : {});

test('TB-2: the unapplied rest line is labelled with the payment rate, the cleared line with the invoice rate', () => {
  const lines = buildOffsetLines({
    isReceipt: true, paymentNumber: 'PAY-1', offsetAccountId: 'ar', offsetBaseCents: 16_600, hasAdvance: false,
    cleared: [{ parts: [{ accountId: 'ar', cents: 11_000, base: 11_000 }] }],
    rateOn, bookedRate, unappliedRate: paymentRate,
  });
  assert.deepEqual(lines.map(l => [l.amountCents, l.rateUsedId]), [
    [-11_000, 'EUR>USD@2026-06-02:document:1.1'],
    [-5_600, 'EUR>USD@2026-06-10:typed:1.12'],
  ], 'unapplied line uses 1.12, the payment rate');
});
