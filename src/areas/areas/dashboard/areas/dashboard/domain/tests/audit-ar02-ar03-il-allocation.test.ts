/**
 * Audit #1002, AR-02 / AR-03: the Israeli allocation-number decision keeps "a fact is missing" and
 * "a mixed-tax invoice to review" apart from "not needed", and no caller turns them into "not needed".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assessAllocationNumber, needsAllocationNumber } from '../areas/tax/domain/tax/ilAllocation';
import { ilAllocationCases } from '../lib/israelMonthJourney';

const business = { buyerVatNumber: '514000000' };

test('AR-02: a USD invoice with no exchange rate is unknown, not "not needed"', () => {
  const a = assessAllocationNumber({ ...business, date: '2026-07-01', netCents: 200_000, taxCents: 36_000, currency: 'USD' });
  assert.equal(a.status, 'unknown');
  assert.equal(a.reason, 'no-exchange-rate');
  for (const exchangeRate of [0, -3.7, Number.NaN]) {
    assert.equal(assessAllocationNumber({ ...business, date: '2026-07-01', netCents: 200_000, taxCents: 36_000, currency: 'USD', exchangeRate }).status, 'unknown', String(exchangeRate));
  }
  // with its rate, USD 2,000 × 3.7 = ₪7,400 > ₪5,000 (from 1 June 2026)
  assert.equal(assessAllocationNumber({ ...business, date: '2026-07-01', netCents: 200_000, taxCents: 36_000, currency: 'USD', exchangeRate: 3.7 }).status, 'required');
});

test('AR-02: above the threshold with no buyer VAT number is unknown; at or below it is not needed', () => {
  assert.equal(assessAllocationNumber({ date: '2026-07-01', netCents: 600_000, taxCents: 108_000, currency: 'ILS' }).status, 'unknown');
  assert.equal(assessAllocationNumber({ date: '2026-07-01', netCents: 500_000, taxCents: 90_000, currency: 'ILS' }).status, 'not-required', 'exactly ₪5,000 is not above it');
  assert.equal(assessAllocationNumber({ ...business, date: '2026-05-31', netCents: 600_000, taxCents: 108_000, currency: 'ILS' }).status, 'not-required', '₪10,000 until 31 May 2026');
  assert.equal(assessAllocationNumber({ ...business, date: '2026-06-01', netCents: 500_001, taxCents: 90_000, currency: 'ILS' }).status, 'required', '₪5,000 from 1 June 2026');
});

test('AR-03: ₪6,000 net with ₪180 VAT (mostly zero-rated) is a review flag, not "required"', () => {
  const a = assessAllocationNumber({ ...business, date: '2026-07-01', netCents: 600_000, taxCents: 18_000, currency: 'ILS' });
  assert.equal(a.status, 'review');
  assert.equal(a.reason, 'mixed-tax');
  assert.equal(needsAllocationNumber({ ...business, date: '2026-07-01', netCents: 600_000, taxCents: 18_000, currency: 'ILS' }), false);
  // a mixed invoice whose VAT is still above the threshold's VAT (₪900) meets both readings: required
  assert.equal(assessAllocationNumber({ ...business, date: '2026-07-01', netCents: 1_000_000, taxCents: 100_000, currency: 'ILS' }).status, 'required');
});

test('AR-02/03: the month checklist lists the open cases with their question instead of dropping them', () => {
  const invoices = [
    { id: 'usd', date: '2026-07-02', status: 'sent', taxVersion: 2, amountCents: 236_000, taxAmountCents: 36_000, customerId: 'biz', currency: 'USD' },
    { id: 'small', date: '2026-07-03', status: 'sent', taxVersion: 2, amountCents: 118_000, taxAmountCents: 18_000, customerId: 'biz', currency: 'ILS' },
  ];
  const cases = ilAllocationCases({ invoices: invoices as never, customers: [{ id: 'biz', name: 'Biz', metadata: { vatNumber: '514000000' } }] as never, month: '2026-07', currency: 'ILS' });
  assert.deepEqual(cases.map(c => [c.invoiceId, c.status]), [['usd', 'unknown']]);
  assert.match(cases[0].problem || '', /exchange rate is not recorded/);
});
