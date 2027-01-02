import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import {
  PAYOUT_COOLING_OFF_HOURS, PAYOUT_COOLING_OFF_MS, payoutCoolingOffRemainingMs, payoutLedgerEntry,
  payoutMayLeave, planPayouts, processorPayoutAmount, type PayoutRequest,
} from '../areas/accounting/domain/payoutModel';
import { modelOptions } from './helpers/longRun';
import { toStripeAmount } from '../lib/stripeAmount';

const CURRENCIES = ['USD', 'EUR', 'JPY', 'KWD', 'HUF', 'ISK', 'UGX', 'IDR', 'COP'] as const;
const SCALED = new Set(['HUF', 'ISK', 'UGX', 'IDR', 'COP']);
const minor = fc.integer({ min: 1, max: 100_000_000 });
const currency = fc.constantFrom(...CURRENCIES);
const requestArb: fc.Arbitrary<PayoutRequest> = fc.record({
  workspaceId: fc.constant('ws_1'),
  operationId: fc.string({ minLength: 1, maxLength: 12 }),
  vendorId: fc.string({ minLength: 1, maxLength: 8 }),
  amountMinor: minor,
  currency,
  allocations: fc.array(fc.record({ documentId: fc.string({ minLength: 1, maxLength: 8 }), amountMinor: fc.integer({ min: 1, max: 10_000 }) }), { maxLength: 4 }),
});

describe('payout model properties', () => {
  test('balanced-entries: every payout entry has whole minor-unit lines that sum to zero', () => {
    fc.assert(fc.property(requestArb, currency, (request, cur) => {
      const plan = planPayouts([{ ...request, currency: cur, allocations: [{ documentId: 'bill_1', amountMinor: request.amountMinor }] }], new Set());
      assert.equal(plan.accepted.length, 1);
      const entry = payoutLedgerEntry(plan.accepted[0], 'cash', 'payable');
      assert.equal(entry.lines.length, 2);
      assert.ok(entry.lines.every(line => Number.isSafeInteger(line.amountCents)));
      assert.equal(entry.lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
      assert.equal(entry.lines.find(line => line.accountId === 'cash')?.amountCents, -request.amountMinor, 'cash is credited (negative)');
      assert.equal(entry.lines.find(line => line.accountId === 'payable')?.amountCents, request.amountMinor, 'vendor payable is debited (positive)');
    }), modelOptions(70511, 200));
  });

  test('worked figure: a $100 payout debits payable 10,000 and credits cash 10,000', () => {
    const plan = planPayouts([{
      workspaceId: 'ws_1', operationId: 'pay_100', vendorId: 'v_1', amountMinor: 10_000, currency: 'USD',
      allocations: [{ documentId: 'bill_1', amountMinor: 10_000 }],
    }], new Set());
    assert.equal(plan.accepted.length, 1);
    assert.deepEqual(payoutLedgerEntry(plan.accepted[0], 'cash', 'payable').lines, [
      { accountId: 'payable', amountCents: 10_000 },
      { accountId: 'cash', amountCents: -10_000 },
    ]);
  });

  test('minor-units: the processor amount delegates to toStripeAmount for every currency', () => {
    fc.assert(fc.property(minor, currency, (amount, cur) => {
      const expected = toStripeAmount(amount, cur);
      if (cur === 'KWD' && amount % 10 !== 0) {
        assert.equal(expected, null);
        assert.throws(() => processorPayoutAmount(amount, cur), /cannot be sent/);
        return;
      }
      assert.ok(expected !== null);
      const sent = processorPayoutAmount(amount, cur);
      assert.equal(sent, expected);
      assert.ok(Number.isSafeInteger(sent));
      if (SCALED.has(cur)) assert.equal(sent, amount * 100);
      else assert.equal(sent, amount);
      assert.throws(() => processorPayoutAmount(amount + 0.5, cur), /non-negative safe integer/);
    }), modelOptions(70511, 200));
  });

  test('minor-units: ISK scales by 100 and KWD refuses an amount Stripe cannot take', () => {
    assert.equal(processorPayoutAmount(1_000, 'ISK'), 100_000);
    assert.equal(processorPayoutAmount(1_050, 'KWD'), 1_050);
    assert.throws(() => processorPayoutAmount(12_345, 'KWD'), /cannot be sent/);
    assert.throws(() => processorPayoutAmount(1_000, 'LBP'), /cannot be sent/);
  });

  test('payment-once: duplicates and already-paid operation ids never enter the plan', () => {
    fc.assert(fc.property(fc.array(requestArb, { maxLength: 30 }), fc.array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 10 }), (requests, paidIds) => {
      const paid = new Set(paidIds);
      const plan = planPayouts(requests, paid);
      const acceptedIds = plan.accepted.map(payout => payout.operationId);
      assert.equal(new Set(acceptedIds).size, acceptedIds.length, 'accepted operation ids are unique');
      for (const id of acceptedIds) assert.equal(paid.has(id), false, 'a paid operation is never paid again');
      assert.equal(acceptedIds.length + plan.skippedPaid.length + plan.skippedDuplicate.length + plan.rejected.length, requests.length);
      assert.ok(plan.accepted.every(payout => Number.isSafeInteger(payout.amountMinor) && payout.amountMinor > 0));
    }), modelOptions(70511, 200));
  });

  test('cooling-off: 24 hours from the first attempt, then the payout may leave', () => {
    assert.equal(PAYOUT_COOLING_OFF_HOURS, 24);
    fc.assert(fc.property(fc.integer({ min: 0, max: 10_000_000_000 }), fc.integer({ min: 0, max: PAYOUT_COOLING_OFF_MS * 2 }), (start, elapsed) => {
      const remaining = payoutCoolingOffRemainingMs(start, start + elapsed);
      assert.equal(remaining, Math.max(0, PAYOUT_COOLING_OFF_MS - elapsed));
      assert.equal(payoutMayLeave(start, start + elapsed), elapsed >= PAYOUT_COOLING_OFF_MS);
    }), modelOptions(70511, 200));
    assert.equal(payoutMayLeave(null, 1), true);
  });
});
