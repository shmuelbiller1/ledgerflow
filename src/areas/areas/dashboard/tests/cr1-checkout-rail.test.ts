import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutRail } from '../server/services/onlinePaymentService';
import { computePlatformFeeQuote, summarizePaymentVolume } from '../lib/paymentVolumeFee';

test('only single-rail checkout sessions are identified; historical mixed sessions stay unknown', () => {
  assert.equal(checkoutRail({ id: 'old', metadata: { rail: 'card' } }), null);
  assert.equal(checkoutRail({ id: 'bad', metadata: { railSelectionVersion: '1', rail: 'unknown' } }), null);
  assert.equal(checkoutRail({ id: 'card', metadata: { railSelectionVersion: '1', rail: 'card' } }), 'card');
  assert.equal(checkoutRail({ id: 'bank', metadata: { railSelectionVersion: '1', rail: 'us_bank_account' } }), 'us_bank_account');
});

test('worked USD and JPY amounts: selected rail quotes and recorded fees are not interchanged', () => {
  // USD $100 = 10,000 cents; JPY ¥10,000 = 10,000 yen. Free card is 50bp; ACH is 25bp.
  // Only USD payments are aggregated below; different currencies are never mixed.
  assert.equal(computePlatformFeeQuote(10_000, 'free', 'card').platformFeeCents, 50);
  assert.equal(computePlatformFeeQuote(10_000, 'free', 'us_bank_account').platformFeeCents, 25);
  const sum = summarizePaymentVolume([
    { paymentDate: '2026-12-17', amountCents: 10_000, paymentMethod: 'card', metadata: { rail: 'card', platformFeeCents: 50 } },
    { paymentDate: '2026-12-17', amountCents: 10_000, paymentMethod: 'bank_transfer', metadata: { rail: 'us_bank_account', platformFeeCents: 25 } },
    { paymentDate: '2026-12-17', amountCents: 5_000, paymentMethod: 'other', metadata: { stripeSessionId: 'old', rail: 'unknown' } },
  ], '2026-12', 'free');
  assert.equal(sum.cardVolumeCents, 10_000);
  assert.equal(sum.bankVolumeCents, 10_000);
  assert.equal(sum.unknownOnlineVolumeCents, 5_000);
  assert.equal(sum.totalVolumeCents, 25_000);
  assert.equal(sum.platformFeesEarnedCents, 75);
  assert.equal(sum.platformFeeUnknownVolumeCents, 5_000);
});


test('missing and invalid fees are unknown, not recomputed from today’s plan', () => {
  const rows = [
    { amountCents: 10_000, paymentMethod: 'card', metadata: { stripeSessionId: 'a', rail: 'card' } },
    { amountCents: 10_000, paymentMethod: 'bank_transfer', metadata: { stripeSessionId: 'b', rail: 'us_bank_account', platformFeeCents: null } },
    { amountCents: 10_000, paymentMethod: 'card', metadata: { stripeSessionId: 'c', rail: 'card', platformFeeCents: -1 } },
    { amountCents: 10_000, paymentMethod: 'card', metadata: { stripeSessionId: 'd', rail: 'card', platformFeeCents: 0 } },
  ];
  for (const currency of ['USD', 'JPY']) {
    const result = summarizePaymentVolume(rows, '', 'free');
    assert.equal(result.platformFeesEarnedCents, 0, currency);
    assert.equal(result.platformFeeUnknownVolumeCents, 30_000, currency);
    assert.equal(result.totalVolumeCents, 40_000, currency);
  }
});


test('historical Stripe receipts with a card placeholder are not counted as confirmed card volume', () => {
  const summary = summarizePaymentVolume([
    { amountCents: 10_000, paymentMethod: 'card', memo: 'Paid online (Stripe cs_test_123)' },
    { amountCents: 20_000, paymentMethod: 'card', memo: 'Paid by card in person' },
  ], '', 'free');
  assert.equal(summary.unknownOnlineVolumeCents, 10_000);
  assert.equal(summary.cardVolumeCents, 20_000);
  assert.equal(summary.platformFeeUnknownVolumeCents, 30_000);
  assert.equal(summary.platformFeesEarnedCents, 0);
});


test('full-value payouts do not imply a fee in USD, JPY or KWD minor units', () => {
  for (const amount of [12_500, 185_000, 45_750]) {
    const quote = computePlatformFeeQuote(amount, 'free', 'vendor_payout');
    assert.equal(quote.platformFeeCents, 0);
    assert.equal(quote.netToMerchantCents, amount);
    assert.equal(quote.estimatedProcessorFeeCents, null);
  }
});


test('unsafe volume totals fail rather than rounding away minor units', () => {
  assert.throws(() => summarizePaymentVolume([
    { amountCents: Number.MAX_SAFE_INTEGER, paymentMethod: 'card' },
    { amountCents: 1, paymentMethod: 'card' },
  ], '', 'free'), /safe integer/);
});

test('checkout fee quotes do not invent processor costs or net settlement for USD and JPY', () => {
  for (const [currency, rail] of [['USD', 'card'], ['USD', 'us_bank_account'], ['JPY', 'card']] as const) {
    const quote = computePlatformFeeQuote(10_000, 'free', rail);
    assert.equal(quote.platformFeeCents, rail === 'card' ? 50 : 25, `${currency} application fee`);
    assert.equal(quote.estimatedProcessorFeeCents, null, `${currency} processor fee is not verified`);
    assert.equal(quote.netToMerchantCents, null, `${currency} merchant net cannot be established`);
  }
});
