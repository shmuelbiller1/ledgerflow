import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateFederalIncomeTaxWithholding,
  calculateFicaTax,
  calculateFutaTax,
  getFicaRatesOn,
  getFederalWithholdingTable,
  US_FEDERAL_WITHHOLDING_ANNUAL,
  US_FICA_FUTA_HISTORY,
} from '../areas/tax/domain/tax/usFederalPayroll';

describe('US Federal Payroll & Pub 15-T Golden Tests (D-15, D-18)', () => {
  it('every withholding and FICA table row carries validFrom and an authoritative IRS source', () => {
    const table = getFederalWithholdingTable('single', false, '2026-06-01');
    assert.ok(table, 'Must retrieve withholding table');

    const rates = getFicaRatesOn('2026-06-01');
    assert.ok(rates, 'Must retrieve FICA rates');

    for (const entry of US_FEDERAL_WITHHOLDING_ANNUAL) {
      assert.ok(entry.validFrom, 'Withholding entry must have validFrom');
      assert.ok(entry.source.authority.includes('IRS'), 'Source authority must be IRS');
      assert.ok(entry.source.url.startsWith('https://'), 'Source URL must be https');
      assert.ok(entry.brackets.length >= 7, 'Must have at least 7 tax brackets');
    }

    for (const fica of US_FICA_FUTA_HISTORY) {
      assert.ok(fica.validFrom, 'FICA entry must have validFrom');
      assert.ok(fica.socialSecurityWageBaseCents > 0, 'SS wage base must be positive');
      assert.equal(fica.socialSecurityEmployeeRate, 6.2);
      assert.equal(fica.medicareEmployeeRate, 1.45);
      assert.equal(fica.futaWageBaseCents, 700000); // $7,000
      assert.equal(fica.futaEffectiveRate, 0.6); // 0.6%
    }
  });

  describe('Pub 15-T Worked Golden Examples (2026 Independent Hand Calculations)', () => {
    it('Example 1: Single employee, Step 2 not checked, weekly wage $1,000 ($52,000/yr)', () => {
      // Annual wage: $52,000 (5,200,000 cents)
      // Worksheet 1A Step 2 unchecked single standard deduction adjustment: -$8,600 -> Adjusted annual wage = $43,400 (4,340,000 cents)
      // Table 1(a) Single bracket over $19,900: base tax $1,240.00 ($124,000 cents) + 12% over $19,900
      // Excess over $19,900 = $23,500 ($2,350,000 cents)
      // 12% of $23,500 = $2,820.00 ($282,000 cents)
      // Total annual tax = $1,240 + $2,820 = $4,060.00 ($406,000 cents)
      // Weekly tax = $4,060 / 52 = $78.0769... -> $78.08 (7808 cents)
      const weeklyWageCents = 100000; // $1,000.00
      const withholdingCents = calculateFederalIncomeTaxWithholding(
        weeklyWageCents,
        'single',
        false,
        'weekly',
        '2026-02-15',
      );
      assert.equal(withholdingCents, 7808, 'Weekly withholding should be $78.08 (7808 cents)');
    });

    it('Example 2: Married Filing Jointly, Step 2 not checked, biweekly wage $3,846.15 ($100,000/yr)', () => {
      // PY-02 (audit #1002), worked from the IRS 2026 Pub 15-T automated table (MFJ STANDARD):
      // annual wage $3,846.15 × 26 = $99,999.90; Worksheet 1A line 1g −$12,900 → adjusted $87,099.90
      // row $44,100–$120,100: $2,480.00 + 12% × ($87,099.90 − $44,100) = $2,480.00 + $5,159.99 = $7,639.99
      // biweekly = $7,639.99 / 26 = $293.846… → $293.85 (29385 cents)
      const biweeklyWageCents = 384615; // ~$3,846.15
      const withholdingCents = calculateFederalIncomeTaxWithholding(
        biweeklyWageCents,
        'married_filing_jointly',
        false,
        'biweekly',
        '2026-03-01',
      );
      assert.equal(withholdingCents, 29385, 'Biweekly withholding should be $293.85 (29385 cents)');
    });

    it('Example 3: Head of Household, Step 2 not checked, monthly wage $5,000 ($60,000/yr)', () => {
      // PY-02 (audit #1002), worked from the IRS 2026 Pub 15-T automated table (HOH STANDARD):
      // $60,000 − $8,600 = $51,400 adjusted; row $33,250–$83,000: $1,770.00 + 12% × $18,150 = $3,948.00
      // monthly = $3,948 / 12 = $329.00 (32900 cents)
      const monthlyWageCents = 500000; // $5,000.00
      const withholdingCents = calculateFederalIncomeTaxWithholding(
        monthlyWageCents,
        'head_of_household',
        false,
        'monthly',
        '2026-04-15',
      );
      assert.equal(withholdingCents, 32900, 'Monthly withholding should be $329.00 (32900 cents)');
    });

    it('Example 4: Single employee, Step 2 CHECKED (two jobs / higher rate), weekly wage $1,000 ($52,000/yr)', () => {
      // PY-02 (audit #1002), worked from the IRS 2026 Pub 15-T "Form W-4, Step 2, Checkbox" schedule (Single):
      // Step 2 checked: line 1g is $0, so the adjusted annual wage is $52,000
      // row $33,250–$60,900: $2,900.00 + 22% × ($52,000 − $33,250) = $2,900 + $4,125 = $7,025.00
      // [2 jobs × $7,025 = $14,050 == Single STANDARD on $104,000: $5,800 + 22% × ($95,400 − $57,900)]
      // weekly = $7,025 / 52 = $135.096… → $135.10 (13510 cents)
      const weeklyWageCents = 100000;
      const withholdingCents = calculateFederalIncomeTaxWithholding(
        weeklyWageCents,
        'single',
        true,
        'weekly',
        '2026-05-01',
      );
      assert.equal(withholdingCents, 13510, 'Weekly Step-2-checked withholding should be $135.10 (13510 cents)');
      assert.equal(
        2 * calculateFederalIncomeTaxWithholding(5200000, 'single', true, 'annually', '2026-05-01'),
        calculateFederalIncomeTaxWithholding(10400000, 'single', false, 'annually', '2026-05-01'),
        'Two equal Step-2 jobs must withhold identical annual tax to one combined Step-2-unchecked job',
      );
    });

    it('the published Step 2 schedules are half the standard ones, within the IRS rounding (a transcription check)', () => {
      const statuses = ['single', 'married_filing_jointly', 'head_of_household'] as const;
      const adjustment: Record<(typeof statuses)[number], number> = {
        single: 860000,
        married_filing_jointly: 1290000,
        head_of_household: 860000,
      };
      // PY-02: both schedules are transcribed separately from the IRS; the IRS rounds Step 2 thresholds to the
      // whole dollar and base amounts to the cent, so the halves agree to within 50 cents / 1 cent
      for (const date of ['2025-06-01', '2026-06-01', '2027-06-01']) for (const status of statuses) {
        const standard = getFederalWithholdingTable(status, false, date);
        const step2 = getFederalWithholdingTable(status, true, date);
        assert.ok(standard && step2);
        assert.equal(step2.standardDeductionAdjustmentCents, 0);
        assert.equal(step2.brackets.length, standard.brackets.length);
        for (let index = 1; index < standard.brackets.length; index += 1) {
          const label = `${date} ${status} row ${index}`;
          assert.ok(Math.abs(step2.brackets[index].overCents - (standard.brackets[index].overCents + adjustment[status]) / 2) <= 50, label);
          assert.ok(Math.abs(step2.brackets[index].baseTaxCents - standard.brackets[index].baseTaxCents / 2) <= 1, label);
          assert.equal(step2.brackets[index].rate, standard.brackets[index].rate, label);
        }
      }
    });

    it('Example 5: calculates withholding for 2025 dates using 2025 tax schedules', () => {
      const weeklyWageCents = 100000;
      const withholding2025 = calculateFederalIncomeTaxWithholding(
        weeklyWageCents,
        'single',
        false,
        'weekly',
        '2025-06-15',
      );
      assert.ok(withholding2025 > 0, 'Must calculate positive withholding for 2025 date');
    });

    it('2027: worked by hand from the IRS Pub 15-T (2027) table, and the 2027 wage base', () => {
      // Single, $120,000 a year, paid monthly: 120,000 - 8,600 = 111,400; 5,987.00 + 22% x (111,400 - 60,025) = 17,289.50; / 12 = 1,440.79
      assert.equal(calculateFederalIncomeTaxWithholding(1000000, 'single', false, 'monthly', '2027-01-31'), 144079);
      // Married, $260,000 a year: 260,000 - 12,900 = 247,100; 37,098 + 24% x (247,100 - 238,550) = 39,150
      assert.equal(calculateFederalIncomeTaxWithholding(26000000, 'married_filing_jointly', false, 'annually', '2027-06-01'), 3915000);
      // Head of household, Step 2 ticked, $50,000: 3,996.50 + 22% x (50,000 - 47,288) = 4,593.14
      assert.equal(calculateFederalIncomeTaxWithholding(5000000, 'head_of_household', true, 'annually', '2027-06-01'), 459314);
      // $192,300 is taxed and not a dollar more: $11,922.60 for the employee
      assert.equal(calculateFicaTax(25000000, 0, 'single', '2027-12-31').socialSecurityEmployeeCents, 1192260);
      assert.equal(calculateFicaTax(100000, 19230000, 'single', '2027-12-31').socialSecurityEmployeeCents, 0);
    });

    it('Example 6: throws explicit error when payroll date is outside supported range', () => {
      assert.throws(
        () => calculateFederalIncomeTaxWithholding(100000, 'single', false, 'weekly', '2024-06-01'),
        /No federal withholding table available for date "2024-06-01"/,
      );
      assert.throws(
        () => getFicaRatesOn('2024-06-01'),
        /No FICA\/FUTA rates available for date "2024-06-01"/,
      );
    });
  });

  describe('FICA & FUTA Worked Golden Examples (2026)', () => {
    it('calculates regular FICA when employee is below wage base cap ($184,500)', () => {
      // Gross period wage: $3,000 ($300,000 cents)
      // Prior YTD: $50,000 ($5,000,000 cents)
      // SS Employee (6.2% of $3,000): $186.00 (18600 cents)
      // SS Employer (6.2% of $3,000): $186.00 (18600 cents)
      // Medicare Employee (1.45% of $3,000): $43.50 -> $44.00 (4350 cents)
      // Medicare Employer (1.45% of $3,000): $43.50 -> $44.00 (4350 cents)
      // Additional Medicare: $0 (YTD $53k < $200k)
      const fica = calculateFicaTax(300000, 5000000, 'single', '2026-03-15');
      assert.equal(fica.socialSecurityEmployeeCents, 18600);
      assert.equal(fica.socialSecurityEmployerCents, 18600);
      assert.equal(fica.medicareEmployeeCents, 4350);
      assert.equal(fica.medicareEmployerCents, 4350);
      assert.equal(fica.additionalMedicareEmployeeCents, 0);
      assert.equal(fica.totalEmployeeFicaCents, 18600 + 4350);
      assert.equal(fica.totalEmployerFicaCents, 18600 + 4350);
    });

    it('caps Social Security tax at $184,500 wage base limit for 2026', () => {
      // 2026 SSA Wage Base: $184,500 ($18,450,000 cents)
      // Prior YTD: $180,000 ($18,000,000 cents)
      // Current wage: $5,000 ($500,000 cents)
      // Subject to SS: $184,500 - $180,000 = $4,500 ($450,000 cents)
      // SS Employee (6.2% of $4,500): $279.00 (27900 cents)
      // SS Employer (6.2% of $4,500): $279.00 (27900 cents)
      // Medicare Employee (1.45% of $5,000): $72.50 -> $73 (7250 cents)
      const fica = calculateFicaTax(500000, 18000000, 'single', '2026-11-01');
      assert.equal(fica.socialSecurityEmployeeCents, 27900);
      assert.equal(fica.socialSecurityEmployerCents, 27900);
      assert.equal(fica.medicareEmployeeCents, 7250);
    });

    it('assesses 0.9% Additional Medicare tax when crossing $200,000 single threshold', () => {
      // Prior YTD: $195,000 ($19,500,000 cents)
      // Current wage: $10,000 ($1,000,000 cents)
      // New YTD: $205,000 ($20,500,000 cents)
      // Subject to Addl Medicare: $205,000 - $200,000 = $5,000 ($500,000 cents)
      // 0.9% of $5,000 = $45.00 (4500 cents)
      const fica = calculateFicaTax(1000000, 19500000, 'single', '2026-10-15');
      assert.equal(fica.additionalMedicareEmployeeCents, 4500);
    });

    it('caps FUTA tax at $7,000 wage base limit at 0.6% effective rate', () => {
      // Prior YTD: $6,000 ($600,000 cents)
      // Current wage: $2,000 ($200,000 cents)
      // Subject to FUTA: $7,000 - $6,000 = $1,000 ($100,000 cents)
      // FUTA tax (0.6% of $1,000): $6.00 (600 cents)
      const futa = calculateFutaTax(200000, 600000, '2026-04-01');
      assert.equal(futa.futaSubjectWageCents, 100000);
      assert.equal(futa.futaTaxCents, 600);
    });
  });
});
