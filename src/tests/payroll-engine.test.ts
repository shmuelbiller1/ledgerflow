import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { computePeriodPayroll, PAYROLL_DISCLAIMER } from '../areas/payroll/domain/payroll-engine.js';
import { Employee } from '../types.js';

describe('Payroll Engine Mathematical Tie-Out & Cap Verification', () => {
  // PY-01 (audit #1002): the engine's own tax-year table (a $183,000 wage base, 3% extrapolation) is gone;
  // the dated limits are tested in us-federal-payroll-golden.test.ts and audit-py01-payroll-ytd.test.ts

  test('FUTA is capped at $7,000 wage base (maximum $42/yr)', () => {
    const highEarner: Employee = {
      id: 'emp_1',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Alice High Earner',
      email: 'alice@example.com',
      role: 'Executive',
      salaryCents: 20000000, // $200,000/yr
      payFrequency: 'Monthly', // 12 periods
      status: 'Active',
      createdAt: '2026-01-01'
    };

    // PY-01: FUTA runs on the year to date — 0.6% of the first $7,000 ($42) in January, nothing after
    assert.equal(computePeriodPayroll(highEarner, 2026).employerFutaCents, 4200, 'FUTA was not capped at $7,000 wage base');
    assert.equal(computePeriodPayroll(highEarner, 2026, 1_666_667).employerFutaCents, 0);
  });

  test('Social Security is capped at annual wage limit', () => {
    const standardEarner: Employee = {
      id: 'emp_2',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Bob Standard',
      email: 'bob@example.com',
      role: 'Engineer',
      salaryCents: 6000000, // $60,000/yr
      payFrequency: 'Monthly', // 12 periods
      status: 'Active',
      createdAt: '2026-01-01'
    };

    const highEarner: Employee = {
      id: 'emp_3',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Charlie Executive',
      email: 'charlie@example.com',
      role: 'VP',
      salaryCents: 30000000, // $300,000/yr
      payFrequency: 'Monthly', // 12 periods
      status: 'Active',
      createdAt: '2026-01-01'
    };

    const stdBreakdown = computePeriodPayroll(standardEarner, 2026);
    const highBreakdown = computePeriodPayroll(highEarner, 2026);

    // Standard earner: 6.2% of $60,000 = $3,720/yr -> $310/mo = 31000 cents
    assert.equal(stdBreakdown.employeeFicaSocialSecurityCents, 31000);
    assert.equal(stdBreakdown.employerFicaSocialSecurityCents, 31000);

    // PY-01: $25,000 a month is fully taxed until the $184,500 2026 wage base is reached on the year to date
    assert.equal(highBreakdown.employeeFicaSocialSecurityCents, 155000);
    assert.equal(highBreakdown.employerFicaSocialSecurityCents, 155000);
    // the 8th month: $175,000 already paid leaves $9,500 under the base
    assert.equal(computePeriodPayroll(highEarner, 2026, 17_500_000).employeeFicaSocialSecurityCents, 58900);
    assert.equal(computePeriodPayroll(highEarner, 2026, 20_000_000).employeeFicaSocialSecurityCents, 0);
  });

  test('Additional Medicare Tax applies only to high earners over threshold and is not matched by employer', () => {
    const singleExec: Employee = {
      id: 'emp_4',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Diana Single VP',
      email: 'diana@example.com',
      role: 'VP',
      salaryCents: 30000000, // $300,000/yr
      payFrequency: 'Monthly', // 12 periods
      filingStatus: 'Single',
      status: 'Active',
      createdAt: '2026-01-01'
    };

    // PY-01: withheld once the year to date passes $200,000 (whatever the filing status), not spread evenly.
    // The 9th month: $200,000 already paid, $25,000 now: base Medicare 1.45% = $362.50, additional 0.9% = $225
    assert.equal(computePeriodPayroll(singleExec, 2026).employeeAdditionalMedicareCents, 0);
    const breakdown = computePeriodPayroll(singleExec, 2026, 20_000_000);
    assert.equal(breakdown.employeeAdditionalMedicareCents, 22500);
    assert.equal(breakdown.employeeFicaMedicareCents, 36250 + 22500);
    assert.equal(breakdown.employerFicaMedicareCents, 36250);
  });

  test('Pre-tax deductions reduce taxable income and net pay correctly', () => {
    const employeeWithBenefits: Employee = {
      id: 'emp_5',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Evan Benefits',
      email: 'evan@example.com',
      role: 'Staff',
      salaryCents: 12000000, // $120,000/yr ($10,000/mo)
      payFrequency: 'Monthly',
      preTaxDeductionsCents: 100000, // $1,000/mo 401(k) / Health
      status: 'Active',
      createdAt: '2026-01-01'
    };

    const breakdown = computePeriodPayroll(employeeWithBenefits, 2026);
    assert.equal(breakdown.grossPayCents, 1000000); // $10,000
    assert.equal(breakdown.preTaxDeductionsCents, 100000); // $1,000
    assert.equal(breakdown.taxableGrossCents, 900000); // $9,000

    // Net pay must equal grossPay - preTaxDeductions - totalWithholding
    assert.equal(
      breakdown.netPayCents,
      breakdown.grossPayCents - breakdown.preTaxDeductionsCents - breakdown.totalWithholdingCents
    );
  });

  test('Total enterprise liability ties out: Gross Pay + Total Employer Taxes', () => {
    const employee: Employee = {
      id: 'emp_6',
      uid: 'u1',
      workspaceId: 'ws_1',
      name: 'Fiona Test',
      email: 'fiona@example.com',
      role: 'Dev',
      salaryCents: 9600000, // $96,000/yr ($8,000/mo)
      payFrequency: 'Monthly',
      status: 'Active',
      createdAt: '2026-01-01'
    };

    const breakdown = computePeriodPayroll(employee, 2026);
    assert.equal(
      breakdown.totalPeriodLiabilityCents,
      breakdown.grossPayCents + breakdown.totalEmployerTaxCents
    );
    assert.equal(breakdown.disclaimer, PAYROLL_DISCLAIMER);
  });
});
