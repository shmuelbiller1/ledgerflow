/**
 * Audit #1002, PY-01: the payroll engine's worked examples (PAYROLL-AND-CA-REVIEW.md), and the gate in
 * front of posting estimated pay runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computePeriodPayroll } from '../lib/payroll-engine';
import { payRunTotals, ytdFicaWages, type PayRunEmployeeLine } from '../lib/payRunPosting';
import type { Employee } from '../types';

const emp = (over: Partial<Employee> = {}): Employee => ({
  id: 'e1', uid: 'u', workspaceId: 'w', name: 'Pat', role: 'Staff', salaryCents: 24_000_000, payFrequency: 'Monthly',
  status: 'Active', createdAt: '2026-01-01', state: 'TX', filingStatus: 'Single', ...over,
});

test('PY-01 example 1: January OASDI on $20,000 is $1,240 each side, and twelve runs stop at the $184,500 base', () => {
  const jan = computePeriodPayroll(emp(), 2026, 0);
  assert.equal(jan.employeeFicaSocialSecurityCents, 124_000);
  assert.equal(jan.employerFicaSocialSecurityCents, 124_000);
  let ytd = 0;
  let employee = 0;
  for (let month = 0; month < 12; month++) {
    employee += computePeriodPayroll(emp(), 2026, ytd).employeeFicaSocialSecurityCents;
    ytd += 2_000_000;
  }
  assert.equal(employee, 1_143_900, '6.2% × $184,500 = $11,439');
});

test('PY-01 example 2: a 401(k) deferral stays in Social Security and Medicare wages (IRS Topic 424)', () => {
  const p = computePeriodPayroll(emp({ salaryCents: 6_000_000, preTaxDeductionsCents: 50_000 }), 2026);
  assert.equal(p.employeeFicaSocialSecurityCents, 31_000);
  assert.equal(p.employeeFicaMedicareCents, 7_250);
  assert.equal(p.employerFicaSocialSecurityCents, 31_000);
  assert.equal(p.taxableGrossCents, 450_000, 'income-tax wages still exclude it');
  // a section 125 (cafeteria plan) deduction is outside FICA wages
  const health = computePeriodPayroll(emp({ salaryCents: 6_000_000, deductions: [{ id: 'h', name: 'Health', kind: 'pre_tax', amountCents: 50_000, ficaExempt: true }] }), 2026);
  assert.equal(health.employeeFicaSocialSecurityCents, 27_900);
  assert.equal(health.ficaWagesCents, 450_000);
});

test('PY-01 example 3: Additional Medicare is withheld above $200,000 YTD for a married employee too', () => {
  const married = emp({ filingStatus: 'Married' });
  assert.equal(computePeriodPayroll(married, 2026, 18_000_000).employeeAdditionalMedicareCents, 0, 'month 10 reaches $200,000');
  assert.equal(computePeriodPayroll(married, 2026, 20_000_000).employeeAdditionalMedicareCents, 18_000, 'month 11: 0.9% × $20,000');
  assert.equal(computePeriodPayroll(married, 2026, 22_000_000).employeeAdditionalMedicareCents, 18_000);
});

test('PY-01 example 4: NYC and Kings County tax only for an employee whose locality is NYC', () => {
  const buffalo = computePeriodPayroll(emp({ state: 'NY', salaryCents: 6_000_000 }), 2026);
  assert.equal(buffalo.employeeCityTaxCents, 0);
  assert.equal(buffalo.employeeCountyTaxCents, 0);
  const nyc = computePeriodPayroll(emp({ state: 'NY', salaryCents: 6_000_000, localTaxCode: 'NYC' }), 2026);
  assert.ok(nyc.employeeCityTaxCents > 0);
});

test('PY-01: federal income tax follows Pub 15-T, and an unsupported year is not extrapolated', () => {
  // $100,000 a year single: $13,170 a year (PY-02), $1,097.50 a month
  assert.equal(computePeriodPayroll(emp({ salaryCents: 10_000_000 }), 2026).employeeFederalTaxCents, 109_750);
  const y2027 = computePeriodPayroll(emp({ salaryCents: 10_000_000 }), 2027);
  assert.equal(y2027.taxTablesVerified, false);
  assert.equal(y2027.taxYear, 2026);
  assert.equal(y2027.employeeFederalTaxCents, 109_750, '2026 tables, not 3% inflated ones');
});

test('PY-01: the posting path carries each employee year to date from the runs that stand', () => {
  const line = (employeeId: string, grossCents: number, extra: Partial<PayRunEmployeeLine> = {}): PayRunEmployeeLine =>
    ({ employeeId, name: employeeId, grossCents, deductionsCents: 0, withheldCents: 0, employerTaxCents: 0, netCents: grossCents, ...extra });
  const ytd = ytdFicaWages([
    { date: '2026-01-31', status: 'processed', employees: [line('e1', 2_000_000, { ficaWagesCents: 2_000_000 })] },
    { date: '2026-02-28', status: 'processed', employees: [line('e1', 2_000_000)] },
    { date: '2026-03-31', status: 'undone', employees: [line('e1', 2_000_000)] },
    { date: '2025-12-31', status: 'processed', employees: [line('e1', 2_000_000)] },
    { date: '2026-12-31', status: 'processed', employees: [line('e1', 2_000_000)] },
    { date: '2026-02-28', status: 'processed', employees: [line('c1', 500_000, { contractor: true })] },
  ], '2026-04-30');
  assert.equal(ytd.get('e1'), 4_000_000);
  assert.equal(ytd.has('c1'), false);
  const totals = payRunTotals([emp()], 2026, 'all', undefined, new Map([['e1', 17_500_000]]));
  assert.equal(totals.employees[0].taxes?.socialSecurityCents, 58_900, '6.2% × the $9,500 left under the base');
  assert.equal(totals.employees[0].ficaWagesCents, 2_000_000);
});

test('PY-01 (Codex #1062): a 100% deferral keeps the employee\'s FICA back, so net pay is never below zero', () => {
  // $1,000 a month in Texas (no state tax), all of it asked for as a 401(k)-type deferral
  const calc = computePeriodPayroll(emp({ salaryCents: 1_200_000, deductions: [{ id: 'k', name: '401(k)', kind: 'pre_tax', percent: 100 }] }), 2026);
  assert.equal(calc.employeeFicaSocialSecurityCents + calc.employeeFicaMedicareCents, 7_650, 'FICA stays on the whole $1,000');
  assert.equal(calc.preTaxDeductionsCents, 92_350, 'the deferral is capped at what is left after FICA');
  assert.equal(calc.netPayCents, 0);
  const totals = payRunTotals([emp({ salaryCents: 1_200_000, deductions: [{ id: 'k', name: '401(k)', kind: 'pre_tax', percent: 100 }] })], 2026);
  assert.ok(totals.employees.every(l => l.netCents >= 0));
});
