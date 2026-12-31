/**
 * D-36 (us-a): the payroll tables' dates and edges, and the expense-rate suggestions, worked by hand.
 * 2026: Social Security 6.2% to $184,500, Medicare 1.45%, Additional Medicare 0.9% over $200,000, FUTA 0.6% of the
 * first $7,000. Federal withholding, single, Step 2 unchecked, weekly $1,000: $52,000 a year less $8,600 is $43,400;
 * $1,240 plus 12% of the $23,500 over $19,900 ($2,820) is $4,060 a year, $78.08 a week.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateFederalIncomeTaxWithholding, calculateFicaTax, calculateFutaTax, getFederalWithholdingTable, getFicaRatesOn,
} from '../areas/tax/domain/tax/usFederalPayroll';
import { mileageRateFor, perDiemRateFor, rateSuggestionText, type MileageSuggestion } from '../areas/tax/domain/tax/expenseRateTables';

const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  assert.fail('no error');
};

test('D-36 us-a: the FICA/FUTA year and the withholding table in force, first and last days included', () => {
  assert.equal(getFicaRatesOn('2026-01-01').socialSecurityWageBaseCents, 18_450_000);
  assert.equal(getFicaRatesOn('2026-12-31').socialSecurityWageBaseCents, 18_450_000);
  assert.equal(getFicaRatesOn('2025-12-31').socialSecurityWageBaseCents, 17_610_000);
  assert.equal(getFicaRatesOn('2025-01-01').socialSecurityWageBaseCents, 17_610_000);
  assert.equal(error(() => getFicaRatesOn('2028-01-01')), 'No FICA/FUTA rates available for date "2028-01-01". Supported range: 2025-01-01 to 2027-12-31.');
  assert.equal(error(() => getFicaRatesOn('2024-12-31')), 'No FICA/FUTA rates available for date "2024-12-31". Supported range: 2025-01-01 to 2027-12-31.');
  assert.equal(getFederalWithholdingTable('single', false, '2026-12-31')?.validFrom, '2026-01-01');
  assert.equal(getFederalWithholdingTable('single', false, '2025-12-31')?.validFrom, '2025-01-01');
  assert.equal(getFederalWithholdingTable('head_of_household', true, '2026-01-01')?.validTo, '2026-12-31');
  assert.equal(getFederalWithholdingTable('single', false, '2027-01-01')?.validTo, '2027-12-31');
  assert.equal(getFicaRatesOn('2027-01-01').socialSecurityWageBaseCents, 19_230_000);
  assert.equal(getFederalWithholdingTable('single', false, '2028-01-01'), undefined);
});

test('D-36 us-a: withholding, FICA and FUTA default to 1 January 2026; no wage is no tax on any date', () => {
  assert.equal(calculateFederalIncomeTaxWithholding(100_000, 'single', false, 'weekly'), 7_808);
  assert.equal(calculateFederalIncomeTaxWithholding(0, 'single', false, 'weekly', '2030-01-01'), 0);
  assert.equal(calculateFederalIncomeTaxWithholding(-100, 'single', false, 'weekly', '2030-01-01'), 0);
  assert.match(error(() => calculateFederalIncomeTaxWithholding(100, 'single', false, 'weekly', '2030-01-01')), /No federal withholding table available for date "2030-01-01" and status "single"/);
  // $1,000 of wages: 6.2% is $62.00 and 1.45% is $14.50 on each side
  assert.deepEqual(calculateFicaTax(100_000), {
    socialSecurityEmployeeCents: 6_200, socialSecurityEmployerCents: 6_200, medicareEmployeeCents: 1_450, medicareEmployerCents: 1_450,
    additionalMedicareEmployeeCents: 0, totalEmployeeFicaCents: 7_650, totalEmployerFicaCents: 7_650,
  });
  const none = {
    socialSecurityEmployeeCents: 0, socialSecurityEmployerCents: 0, medicareEmployeeCents: 0, medicareEmployerCents: 0,
    additionalMedicareEmployeeCents: 0, totalEmployeeFicaCents: 0, totalEmployerFicaCents: 0,
  };
  assert.deepEqual(calculateFicaTax(0, 0, 'single', '2030-01-01'), none);
  assert.deepEqual(calculateFicaTax(-100, 0, 'single', '2030-01-01'), none);
  // $1,000 at 0.6% is $6.00
  assert.deepEqual(calculateFutaTax(100_000), { futaSubjectWageCents: 100_000, futaTaxCents: 600 });
  assert.deepEqual(calculateFutaTax(0, 0, '2030-01-01'), { futaSubjectWageCents: 0, futaTaxCents: 0 });
  assert.deepEqual(calculateFutaTax(-100, 0, '2030-01-01'), { futaSubjectWageCents: 0, futaTaxCents: 0 });
});

test('D-36 us-a: past every wage base, nothing more is due (and never less than nothing); Additional Medicare counts in the total', () => {
  // already $185,000 this year (over the $184,500 base) and $205,000 (over $200,000): $1,000 more
  const over = calculateFicaTax(100_000, 20_500_000, 'single', '2026-06-01');
  assert.deepEqual(over, {
    socialSecurityEmployeeCents: 0, socialSecurityEmployerCents: 0,
    medicareEmployeeCents: 1_450, medicareEmployerCents: 1_450,
    // 0.9% of the whole $1,000: $9.00, in the employee's total ($14.50 + $9.00)
    additionalMedicareEmployeeCents: 900, totalEmployeeFicaCents: 2_350, totalEmployerFicaCents: 1_450,
  });
  assert.equal(calculateFicaTax(100_000, 18_500_000, 'single', '2026-06-01').socialSecurityEmployeeCents, 0);
  // $184,000 so far: only $500 of the $1,000 is under the base, 6.2% of $500 is $31.00
  assert.equal(calculateFicaTax(100_000, 18_400_000, 'single', '2026-06-01').socialSecurityEmployeeCents, 3_100);
  // $8,000 so far, over the $7,000 FUTA base
  assert.deepEqual(calculateFutaTax(100_000, 800_000, '2026-06-01'), { futaSubjectWageCents: 0, futaTaxCents: 0 });
  // $6,500 so far: $500 at 0.6% is $3.00
  assert.deepEqual(calculateFutaTax(100_000, 650_000, '2026-06-01'), { futaSubjectWageCents: 50_000, futaTaxCents: 300 });
});

test('D-36 us-a: the mileage and per-diem rows in force, by vehicle, day and currency', () => {
  const us = mileageRateFor({ country: 'US', date: '2026-12-31T23:00:00Z', unit: 'mi', currency: 'USD' });
  assert.deepEqual([us?.row.validFrom, us?.rateText, us?.matchesCurrency, us?.matchesUnit], ['2026-07-01', '0.76', true, true]);
  assert.equal(mileageRateFor({ country: 'US', date: '2026-03-01', unit: 'km', currency: 'EUR' })?.matchesCurrency, false);
  assert.equal(mileageRateFor({ country: 'US', date: '2026-03-01', unit: 'km', currency: 'USD' })?.matchesUnit, false);
  assert.equal(mileageRateFor({ country: 'GB', date: '2026-05-01', vehicle: 'motorcycle', unit: 'mi', currency: 'GBP' })?.rateText, '0.24');
  assert.equal(mileageRateFor({ country: 'GB', date: '2026-05-01', unit: 'mi', currency: 'GBP' })?.rateText, '0.55');
  assert.equal(mileageRateFor({ country: 'GB', date: '', unit: 'mi', currency: 'GBP' }), null);
  assert.equal(mileageRateFor({ country: 'US', date: '2027-01-01', unit: 'mi', currency: 'USD' }), null);

  assert.equal(perDiemRateFor({ country: 'US', date: '2024-10-01', currency: 'USD' })?.row.validTo, '2025-09-30');
  assert.equal(perDiemRateFor({ country: 'US', date: '2024-09-30', currency: 'USD' }), null);
  assert.equal(perDiemRateFor({ country: 'US', date: '2027-09-30T12:00:00Z', currency: 'USD' })?.row.validFrom, '2026-10-01');
  assert.equal(perDiemRateFor({ country: 'GB', date: '', currency: 'GBP' }), null);
  const eur = perDiemRateFor({ country: 'US', date: '2026-03-01', currency: 'EUR' });
  assert.deepEqual([eur?.dailyText, eur?.matchesCurrency], ['68.00', false]);
  assert.equal(perDiemRateFor({ country: 'US', date: '2026-03-01', currency: 'USD' })?.matchesCurrency, true);
});

test('D-36 us-a: the line under a suggested rate says what it is, per what, and why it is or is not filled in', () => {
  const us = mileageRateFor({ country: 'US', date: '2026-03-01', unit: 'mi', currency: 'USD' })!;
  const irs = '(Internal Revenue Service, https://www.irs.gov/newsroom/irs-sets-2026-business-standard-mileage-rate-at-725-cents-per-mile-up-25-cents, read 2026-11-22)';
  assert.equal(rateSuggestionText(us, '2026-03-01'), `The table suggests USD 0.725 per mile for 2026-03-01. It fills the rate while the field is empty; what you type is what the claim records. ${irs}`);
  const onKm = mileageRateFor({ country: 'US', date: '2026-03-01', unit: 'km', currency: 'USD' })!;
  assert.equal(rateSuggestionText(onKm, '2026-03-01'), `The table suggests USD 0.725 per mile for 2026-03-01. The rate is per mile, so it does not fill this kilometer line. ${irs}`);
  const kmRow: MileageSuggestion = { ...us, row: { ...us.row, unit: 'km' }, matchesUnit: false };
  assert.equal(rateSuggestionText(kmRow, '2026-03-01'), `The table suggests USD 0.725 per km for 2026-03-01. The rate is per km, so it does not fill this mile line. ${irs}`);
  const gsa = '(U.S. General Services Administration, https://www.gsa.gov/travel/plan-a-trip/per-diem-rates, read 2026-10-21)';
  const eur = perDiemRateFor({ country: 'US', date: '2026-03-01', currency: 'EUR' })!;
  assert.equal(rateSuggestionText(eur, '2026-03-01'), `The table suggests USD 68.00 a day (standard CONUS, meals and incidental expenses (M&IE)) for 2026-03-01. It is in USD, not this claim's currency, so it is shown only — no conversion is made. ${gsa}`);
});
