/**
 * D-36 step 3: tax withheld at source (src/areas/tax/domain/tax/withholding.ts) and Israel's allocation numbers
 * (src/areas/tax/domain/tax/ilAllocation.ts), for the mutants Stryker left alive. Amounts are worked by hand in agorot:
 * the threshold steps (₪25,000 from 5 May 2024, ₪20,000 in 2025, ₪10,000 to 31 May 2026, ₪5,000 from
 * 1 Jun 2026) and 18% VAT. Tests only — no tax code changed.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { isWithholdingAccount, withholdingOf } from '../areas/tax/domain/tax/withholding';
import {
  IL_ALLOCATION_THRESHOLD, allocationNumberProblem, allocationOpenQuestion, allocationThresholdCents, assessAllocationNumber, needsAllocationNumber,
  type AllocationInput,
} from '../areas/tax/domain/tax/ilAllocation';

const vendor = (withholding: unknown) => ({ metadata: { withholding } });

describe('D-36 withholding certificates', () => {
  test('a vendor with metadata but no certificate has none', () => {
    assert.equal(withholdingOf({ metadata: {} }), undefined);
    assert.equal(withholdingOf({ metadata: { withholding: null } }), undefined);
  });

  test('the rate must be 0 to 100: −5 and 100.5 are refused, 0 and 100 kept', () => {
    assert.equal(withholdingOf(vendor({ ratePercent: -5 })), undefined);
    assert.equal(withholdingOf(vendor({ ratePercent: 100.5 })), undefined);
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 100 })), { ratePercent: 100 });
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 0 })), { ratePercent: 0 });
  });

  test('the certificate number is trimmed and kept to 40 characters; a blank one is dropped', () => {
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, number: '  CERT-77  ' })), { ratePercent: 5, number: 'CERT-77' });
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, number: '   ' })), { ratePercent: 5 });
    const long = `  ${'A'.repeat(45)}`;
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, number: long })), { ratePercent: 5, number: 'A'.repeat(40) });
  });

  test('the last day must be a whole YYYY-MM-DD string, nothing before or after it', () => {
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, expires: '2026-12-31' })), { ratePercent: 5, expires: '2026-12-31' });
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, expires: '2026-12-31T23:59' })), { ratePercent: 5 });
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, expires: 'x2026-12-31' })), { ratePercent: 5 });
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, expires: 'soon' })), { ratePercent: 5 });
    // a list that prints as a date is still not a date string
    assert.deepEqual(withholdingOf(vendor({ ratePercent: 5, expires: ['2026-12-31'] })), { ratePercent: 5 });
  });
});

describe('D-36 the withholding liability account', () => {
  test('only a live liability account can be it', () => {
    assert.equal(isWithholdingAccount({ type: 'liability', subtype: 'withholding', name: 'Payables' }), true);
    assert.equal(isWithholdingAccount({ type: 'Liability', subtype: 'withholding' }), true);
    assert.equal(isWithholdingAccount({ type: 'asset', subtype: 'withholding', name: 'Withholding tax' }), false);
    assert.equal(isWithholdingAccount({ type: 'liability', subtype: 'withholding', isArchived: true }), false);
  });

  test('the subtype is read in any letter case; without one the name decides', () => {
    assert.equal(isWithholdingAccount({ type: 'liability', subtype: 'WithHolding', name: 'Other payables' }), true);
    assert.equal(isWithholdingAccount({ type: 'liability', name: 'Other payables' }), false);
    assert.equal(isWithholdingAccount({ type: 'liability', name: 'Tax witheld at source' }), true);
    assert.equal(isWithholdingAccount({ type: 'liability', name: 'Tax withheld at source' }), true);
    assert.equal(isWithholdingAccount({ type: 'liability', name: 'ניכוי במקור ספקים' }), true);
  });
});

const ITA = 'https://www.gov.il/he/departments/topics/israel-invoices';
const invoice = (over: Partial<AllocationInput>): AllocationInput => ({
  date: '2026-07-01', netCents: 600_000, currency: 'ILS', buyerVatNumber: '514000001', taxCents: 108_000, ...over,
});

describe('D-36 Israel allocation numbers', () => {
  test('the threshold rows, each from the Tax Authority page', () => {
    assert.deepEqual(IL_ALLOCATION_THRESHOLD, [
      { validFrom: '2024-05-05', validTo: '2024-12-31', rate: 25000, source: ITA },
      { validFrom: '2025-01-01', validTo: '2025-12-31', rate: 20000, source: ITA },
      { validFrom: '2026-01-01', validTo: '2026-05-31', rate: 10000, source: ITA },
      { validFrom: '2026-06-01', rate: 5000, source: ITA },
    ]);
  });

  test('the threshold in agorot on each side of every step', () => {
    assert.equal(allocationThresholdCents('2024-05-04'), undefined);
    assert.equal(allocationThresholdCents('2024-05-05'), 2_500_000);
    assert.equal(allocationThresholdCents('2024-12-31'), 2_500_000);
    assert.equal(allocationThresholdCents('2025-01-01'), 2_000_000);
    assert.equal(allocationThresholdCents('2025-12-31'), 2_000_000);
    assert.equal(allocationThresholdCents('2026-01-01'), 1_000_000);
    assert.equal(allocationThresholdCents('2026-05-31'), 1_000_000);
    assert.equal(allocationThresholdCents('2026-06-01'), 500_000);
  });

  test('each answer says exactly why', () => {
    assert.deepEqual(assessAllocationNumber(invoice({ date: '2024-05-04' })), { status: 'not-required', reason: 'before-rule' });
    // no VAT on a ₪6,000 invoice: no number, whatever the size
    assert.deepEqual(assessAllocationNumber(invoice({ taxCents: 0 })), { status: 'not-required', reason: 'no-vat', thresholdCents: 500_000 });
    // ₪5,000.00 net is at the threshold, not above it
    assert.deepEqual(assessAllocationNumber(invoice({ netCents: 500_000, taxCents: 90_000 })), { status: 'not-required', reason: 'below-threshold', thresholdCents: 500_000 });
    // a blank buyer number is no number
    assert.deepEqual(assessAllocationNumber(invoice({ buyerVatNumber: '   ' })), { status: 'unknown', reason: 'no-buyer-vat-number', thresholdCents: 500_000 });
    assert.deepEqual(assessAllocationNumber(invoice({})), { status: 'required', reason: 'above-threshold', thresholdCents: 500_000 });
  });

  test('one agora short of full VAT is rounding, not a partly taxed invoice', () => {
    // ₪5,000.01 × 18% = 90,000.18 agorot → full VAT 90,000; 89,999 is one agora short: still fully taxed
    assert.deepEqual(assessAllocationNumber(invoice({ netCents: 500_001, taxCents: 89_999 })), { status: 'required', reason: 'above-threshold', thresholdCents: 500_000 });
  });

  test('a partly taxed invoice is for review while its VAT is at or under the threshold’s VAT', () => {
    // ₪6,000 net would carry ₪1,080 VAT; it carries ₪900.00 = ₪5,000 × 18%, exactly the threshold's VAT
    assert.deepEqual(assessAllocationNumber(invoice({ taxCents: 90_000 })), { status: 'review', reason: 'mixed-tax', thresholdCents: 500_000 });
    // one agora more is above the threshold's VAT
    assert.deepEqual(assessAllocationNumber(invoice({ taxCents: 90_001 })), { status: 'required', reason: 'above-threshold', thresholdCents: 500_000 });
    // only a definite answer needs the number: review and unknown do not
    assert.equal(needsAllocationNumber(invoice({ taxCents: 90_001 })), true);
    assert.equal(needsAllocationNumber(invoice({ taxCents: 90_000 })), false);
    assert.equal(needsAllocationNumber(invoice({ buyerVatNumber: '' })), false);
  });

  test('the open question in plain words, only for the answers that leave one', () => {
    assert.equal(allocationOpenQuestion({ status: 'unknown', reason: 'no-buyer-vat-number' }), 'The buyer has no VAT (dealer) number recorded. If the buyer is a business, this invoice needs an allocation number: record the number or confirm the buyer is not a business.');
    assert.equal(allocationOpenQuestion({ status: 'review', reason: 'mixed-tax' }), 'Part of this invoice is not taxed at the standard rate. Whether it needs an allocation number may turn on the VAT amount rather than the net: check with an Israeli tax adviser.');
    assert.match(allocationOpenQuestion({ status: 'unknown', reason: 'no-exchange-rate' }) ?? '', /^The exchange rate is not recorded yet/);
    for (const reason of ['before-rule', 'no-vat', 'below-threshold', 'above-threshold'] as const) {
      assert.equal(allocationOpenQuestion({ status: 'not-required', reason }), null, reason);
    }
  });

  test('an allocation number is exactly nine digits, spaces around it ignored', () => {
    const problem = 'An allocation number is 9 digits';
    assert.equal(allocationNumberProblem('123456789'), null);
    assert.equal(allocationNumberProblem(' 123456789 '), null);
    for (const bad of ['12345678', '1234567890', 'x123456789', '123456789x', 'abcdefghi', '1']) assert.equal(allocationNumberProblem(bad), problem, bad);
  });
});
