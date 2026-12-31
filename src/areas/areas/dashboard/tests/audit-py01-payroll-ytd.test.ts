/**
 * Audit #1002, PY-01: the payroll engine's worked examples (PAYROLL-AND-CA-REVIEW.md), and the gate in
 * front of posting estimated pay runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computePeriodPayroll } from '../areas/payroll/domain/payroll-engine';
import { payRunTotals, ytdFicaWages, type PayRunEmployeeLine } from '../areas/payroll/domain/payRunPosting';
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

test('PY-01 example 4: NYC tax only for an employee whose locality is NYC; the city never brings a county with it', () => {
  const buffalo = computePeriodPayroll(emp({ state: 'NY', salaryCents: 6_000_000 }), 2026);
  assert.equal(buffalo.employeeCityTaxCents, 0);
  assert.equal(buffalo.employeeCountyTaxCents, 0);
  assert.deepEqual(buffalo.localTaxNotCalculated, []);
  const nyc = computePeriodPayroll(emp({ state: 'NY', salaryCents: 6_000_000, localTaxCode: 'NYC' }), 2026);
  assert.equal(nyc.employeeCityTaxCents, Math.round(nyc.taxableGrossCents * 0.03876));
  // review #1062: one locality flag used to switch on Kings County's 1% as well
  assert.equal(nyc.employeeCountyTaxCents, 0, 'a city fact is not a county fact');
  assert.equal(nyc.localTaxNotCalculated.length, 1);
  assert.match(nyc.localTaxNotCalculated[0], /Kings County.*not recorded/);
  const line = payRunTotals([emp({ state: 'NY', salaryCents: 6_000_000, localTaxCode: 'NYC' })], '2026-03-31').employees[0];
  assert.equal(line.taxes?.localCents, nyc.employeeCityTaxCents, 'the run posts the city tax only');
  assert.deepEqual(line.localTaxNotCalculated, nyc.localTaxNotCalculated, 'and keeps what was left out with the run');
});

test('review #1062: the rates are read on the pay date, so a rate that changes on 1 July applies from that pay date', async () => {
  const { REGIONAL_TAX_LOOKUPS, payrollRateDate } = await import('../areas/payroll/domain/payroll-engine');
  REGIONAL_TAX_LOOKUPS.ZZ = { stateCode: 'ZZ', stateName: 'Testland', sutaRate: 0.02, sutaWageBaseCents: 1_000_000, stateRateSeries: [
    { validFrom: '0000-01-01', validTo: '2026-06-30', value: 0.05 }, { validFrom: '2026-07-01', validTo: '9999-12-31', value: 0.04 },
  ] };
  try {
    const zz = emp({ state: 'ZZ', salaryCents: 6_000_000 });
    const june = computePeriodPayroll(zz, '2026-06-30');
    const july = computePeriodPayroll(zz, '2026-07-01');
    assert.equal(june.employeeStateTaxCents, Math.round(june.taxableGrossCents * 0.05), 'June pay at the old rate (it used to read 1 July for every pay date)');
    assert.equal(july.employeeStateTaxCents, Math.round(july.taxableGrossCents * 0.04));
    assert.deepEqual([june.rateDate, july.rateDate], ['2026-06-30', '2026-07-01']);
    // the posting path passes the pay date through
    assert.equal(payRunTotals([zz], '2026-03-31').employees[0].taxes?.stateCents, june.employeeStateTaxCents);
    assert.equal(payRunTotals([zz], '2026-10-31').employees[0].taxes?.stateCents, july.employeeStateTaxCents);
    // a bare year is a forecast and still reads 1 July; a year without tables reads the same day of the nearest one
    assert.equal(computePeriodPayroll(zz, 2026).rateDate, '2026-07-01');
    assert.deepEqual(payrollRateDate('2027-03-15'), { year: 2027, taxYear: 2027, date: '2027-03-15' });
    assert.deepEqual(payrollRateDate('2028-02-29'), { year: 2028, taxYear: 2027, date: '2027-02-28' });
  } finally {
    delete REGIONAL_TAX_LOOKUPS.ZZ;
  }
});

test('PY-01: federal income tax follows Pub 15-T, and an unsupported year is not extrapolated', () => {
  // $100,000 a year single: $13,170 a year (PY-02), $1,097.50 a month
  assert.equal(computePeriodPayroll(emp({ salaryCents: 10_000_000 }), 2026).employeeFederalTaxCents, 109_750);
  const y2028 = computePeriodPayroll(emp({ salaryCents: 10_000_000 }), 2028);
  assert.equal(y2028.taxTablesVerified, false);
  assert.equal(y2028.taxYear, 2027);
  assert.equal(y2028.employeeFederalTaxCents, 107_412, '2027 tables, not 3% inflated ones');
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

test('PY-01 (Codex #1062): a section 125 deduction is not cut to make room for FICA it removes itself', () => {
  // $1,000 a month in Texas, $950 health (section 125): FICA wages $50, FICA $3.83 ($3.10 + $0.73), net $46.17
  const health = (amountCents: number) => [{ id: 'h', name: 'Health', kind: 'pre_tax' as const, amountCents, ficaExempt: true }];
  const calc = computePeriodPayroll(emp({ salaryCents: 1_200_000, deductions: health(95_000) }), 2026);
  assert.equal(calc.preTaxDeductionsCents, 95_000, 'the whole requested deduction fits');
  assert.equal(calc.ficaWagesCents, 5_000);
  assert.equal(calc.employeeFicaSocialSecurityCents + calc.employeeFicaMedicareCents, 383);
  assert.equal(calc.netPayCents, 4_617);
  // asked for the whole $1,000: no FICA wages remain, so no FICA, and net pay is exactly zero
  const all = computePeriodPayroll(emp({ salaryCents: 1_200_000, deductions: health(100_000) }), 2026);
  assert.equal(all.preTaxDeductionsCents, 100_000);
  assert.equal(all.employeeFicaSocialSecurityCents + all.employeeFicaMedicareCents, 0);
  assert.equal(all.netPayCents, 0);
});

test('PY-01 (Codex #1062): health first, then a 100% deferral: the deferral keeps back FICA on the wages left', () => {
  const deductions = [
    { id: 'h', name: 'Health', kind: 'pre_tax' as const, amountCents: 20_000, ficaExempt: true },
    { id: 'k', name: '401(k)', kind: 'pre_tax' as const, percent: 100 },
  ];
  const calc = computePeriodPayroll(emp({ salaryCents: 1_200_000, deductions }), 2026);
  // FICA wages $800: $49.60 + $11.60 = $61.20 kept back; the deferral gets $1,000 - $200 - $61.20 = $738.80
  assert.equal(calc.ficaWagesCents, 80_000);
  assert.equal(calc.employeeFicaSocialSecurityCents + calc.employeeFicaMedicareCents, 6_120);
  assert.equal(calc.preTaxDeductionsCents, 20_000 + 73_880);
  assert.equal(calc.netPayCents, 0);
  const totals = payRunTotals([emp({ salaryCents: 1_200_000, deductions })], '2026-03-31');
  assert.ok(totals.employees.every(l => l.netCents >= 0));
});
