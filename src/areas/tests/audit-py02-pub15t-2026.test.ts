/**
 * Audit #1002, PY-02: the federal withholding helper uses the IRS Pub 15-T automated percentage tables as
 * published (2026 and 2025), including the separately published Step 2 checkbox schedules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFederalIncomeTaxWithholding as withhold, getFederalWithholdingTable } from '../areas/tax/domain/tax/usFederalPayroll';

test('PY-02: 2026 single, $100,000, Step 2 unchecked withholds $13,170 a year', () => {
  // $100,000 − $8,600 = $91,400; $5,800 + 22% × ($91,400 − $57,900)
  assert.equal(withhold(10_000_000, 'single', false, 'annually', '2026-06-01'), 1_317_000);
});

test('PY-02: 2026 single, $52,000, Step 2 checked withholds $7,025 a year', () => {
  // $2,900 + 22% × ($52,000 − $33,250)
  assert.equal(withhold(5_200_000, 'single', true, 'annually', '2026-06-01'), 702_500);
});

test('PY-02: the first taxed thresholds are the published ones (MFJ $19,300, HOH $15,550; 2025 single $6,400)', () => {
  assert.equal(getFederalWithholdingTable('married_filing_jointly', false, '2026-01-01')!.brackets[1].overCents, 1_930_000);
  assert.equal(getFederalWithholdingTable('head_of_household', false, '2026-01-01')!.brackets[1].overCents, 1_555_000);
  assert.equal(getFederalWithholdingTable('single', true, '2026-01-01')!.brackets[1].overCents, 805_000);
  assert.equal(getFederalWithholdingTable('single', false, '2025-01-01')!.brackets[1].overCents, 640_000);
  // nothing is withheld at the threshold, and 10% just above it
  assert.equal(withhold(1_930_000 + 1_290_000, 'married_filing_jointly', false, 'annually', '2026-06-01'), 0);
  assert.equal(withhold(1_930_000 + 1_290_000 + 100_000, 'married_filing_jointly', false, 'annually', '2026-06-01'), 10_000);
});

test('PY-02: the top rows carry the published half-cent bases', () => {
  // 2026 single Step 2 at $400,000: $96,489.63 + 37% × ($400,000 − $328,350)
  assert.equal(withhold(40_000_000, 'single', true, 'annually', '2026-06-01'), 9_648_963 + 2_651_050);
});
