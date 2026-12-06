/**
 * A-293 (US state payroll withholding: 10 largest income-tax states + 9 no-income-tax states) and
 * A-294 (US state unemployment SUTA wage bases, general new-employer rates, and employer-assigned rate override).
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  calculateUsStateWithholding,
  getStateWithholdingTableOn,
  US_STATE_WITHHOLDING_TABLES,
  US_WITHHOLDING_NO_TAX_STATES,
  US_WITHHOLDING_SUPPORTED_STATES,
} from '../lib/tax/usStatePayrollWithholding';
import {
  calculateUsStateSuta,
  getUsSutaRowOn,
  US_SUTA_RATES,
  US_SUTA_STATES,
} from '../lib/tax/usStateUnemployment';
import { computePeriodPayroll } from '../lib/payroll-engine';
import { payRunTotals } from '../lib/payRunPosting';
import PayrollView from '../components/hr/PayrollView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount } from './fixtures';
import type { Employee } from '../types';

const DATE = '2026-07-01';

const makeEmp = (over: Partial<Employee> = {}): Employee => ({
  id: 'e1',
  uid: 'u1',
  workspaceId: 'component-workspace',
  name: 'Jordan',
  role: 'Engineer',
  salaryCents: 7_200_000, // $72,000/yr ($6,000/mo)
  payFrequency: 'Monthly',
  filingStatus: 'Single',
  state: 'TX',
  status: 'Active',
  createdAt: '2026-01-01',
  ...over,
});

describe('A-293: US state payroll income-tax withholding tables', () => {
  test('covers all 10 required income-tax states and all 9 no-income-tax states with dated https sources', () => {
    const expectedNoTax = ['AK', 'FL', 'NV', 'NH', 'SD', 'TN', 'TX', 'WA', 'WY'];
    const expectedTax = ['CA', 'NY', 'IL', 'PA', 'NJ', 'GA', 'OH', 'MI', 'NC', 'VA'];
    assert.deepEqual([...US_WITHHOLDING_NO_TAX_STATES].sort(), [...expectedNoTax].sort());
    assert.deepEqual([...US_WITHHOLDING_SUPPORTED_STATES].sort(), [...expectedNoTax, ...expectedTax].sort());
    for (const row of US_STATE_WITHHOLDING_TABLES) {
      assert.match(row.source.url, /^https:\/\//, row.state);
      assert.equal(row.validFrom, '2025-01-01');
      assert.equal(row.validTo, '2026-12-31');
    }
  });

  test('all 9 no-income-tax states return 0 cents and explain why (never falling back to 4.5%)', () => {
    for (const state of US_WITHHOLDING_NO_TAX_STATES) {
      const res = calculateUsStateWithholding(800_000, state, 'single', 'monthly', DATE);
      assert.equal(res.supported, true, state);
      assert.equal(res.hasIncomeTax, false, state);
      assert.equal(res.taxCents, 0, state);
      assert.ok(res.reason && res.reason.length > 15, `${state} explains why zero is withheld`);

      const period = computePeriodPayroll(makeEmp({ state, salaryCents: 9_600_000 }), DATE);
      assert.equal(period.employeeStateTaxCents, 0, `${state} computePeriodPayroll withholds $0`);
      assert.equal(period.stateWithholdingNote, res.reason);
    }
  });

  test('hand-worked examples across all 10 income-tax states (CA, NY, IL, PA, NJ, GA, OH, MI, NC, VA)', () => {
    // 1. CA: low-income exemption ($18,000/yr Single <= $18,416) → $0; $120,000/yr ($10,000/mo) Single:
    //    12,000,000 - 570,600 = 11,429,400 → 352,217 + (4,157,000 × 10.23%) - 16,830 = 760,648.1 / 12 = 63,387 cents
    const caLow = calculateUsStateWithholding(150_000, 'CA', 'single', 'monthly', DATE);
    assert.equal(caLow.taxCents, 0);
    assert.match(caLow.reason || '', /low-income withholding exemption/);
    assert.equal(calculateUsStateWithholding(1_000_000, 'CA', 'single', 'monthly', DATE).taxCents, 63_387);
    assert.ok(calculateUsStateWithholding(1_000_000, 'CA', 'married_filing_jointly', 'monthly', DATE).taxCents < 63_387);

    // 2. NY: Single $84,000/yr ($7,000/mo): 8,400,000 - 745,000 = 7,655,000 → 59,950 + (6,265,000 × 5.5%) = 404,525 / 12 = 33,710 cents
    assert.equal(calculateUsStateWithholding(700_000, 'NY', 'single', 'monthly', DATE).taxCents, 33_710);
    assert.ok(calculateUsStateWithholding(700_000, 'NY', 'head_of_household', 'monthly', DATE).taxCents < 33_710);

    // 3. PA: flat 3.07% on $5,000/mo (500,000 cents) → 15,350 cents ($153.50)
    assert.equal(calculateUsStateWithholding(500_000, 'PA', 'single', 'monthly', DATE).taxCents, 15_350);

    // 4. IL: flat 4.95% after $2,850 allowance: $62,850/yr (523,750/mo) → (6,285,000 - 285,000) × 4.95% / 12 = 24,750 cents
    assert.equal(calculateUsStateWithholding(523_750, 'IL', 'single', 'monthly', DATE, 1).taxCents, 24_750);

    // 5. NJ: Single $61,000/yr annual: 6,100,000 - 100,000 = 6,000,000 → 79,500 + (2,000,000 × 6.1%) = 201,500 cents
    assert.equal(calculateUsStateWithholding(6_100_000, 'NJ', 'single', 'annually', DATE, 1).taxCents, 201_500);
    // NJ Married Rate B on $61,000/yr: 6,000,000 in [5,000,000, 90,000, 2.7] → 90,000 + 27,000 = 117,000 cents
    assert.equal(calculateUsStateWithholding(6_100_000, 'NJ', 'married_filing_jointly', 'annually', DATE, 1).taxCents, 117_000);

    // 6. GA: Single $72,000/yr ($6,000/mo): (7,200,000 - 1,200,000) × 5.19% / 12 = 25,950 cents ($259.50/mo)
    assert.equal(calculateUsStateWithholding(600_000, 'GA', 'single', 'monthly', DATE).taxCents, 25_950);

    // 7. OH: $36,700/yr annual: 3,670,000 - 65,000 = 3,605,000 → 45,125 + (1,000,000 × 2.75%) = 72,625 cents
    assert.equal(calculateUsStateWithholding(3_670_000, 'OH', 'single', 'annually', DATE, 1).taxCents, 72_625);

    // 8. MI: $65,800/yr annual: (6,580,000 - 580,000) × 4.25% = 255,000 cents
    assert.equal(calculateUsStateWithholding(6_580_000, 'MI', 'single', 'annually', DATE, 1).taxCents, 255_000);

    // 9. NC: Single $72,750/yr annual: (7,275,000 - 1,275,000) × 4.09% = 245,400 cents ($204.50/mo)
    assert.equal(calculateUsStateWithholding(7_275_000, 'NC', 'single', 'annually', DATE).taxCents, 245_400);

    // 10. VA: Single $39,430/yr annual: 3,943,000 - 850,000 - 93,000 = 3,000,000 → 72,000 + (1,300,000 × 5.75%) = 146,750 cents
    assert.equal(calculateUsStateWithholding(3_943_000, 'VA', 'single', 'annually', DATE, 1).taxCents, 146_750);

    // Edge cases: zero wages, wages below standard deduction, unsupported state, out-of-range date
    assert.equal(calculateUsStateWithholding(0, 'NY', 'single', 'monthly', DATE).taxCents, 0);
    assert.equal(calculateUsStateWithholding(50_000, 'GA', 'single', 'monthly', DATE).taxCents, 0);
    assert.equal(calculateUsStateWithholding(500_000, 'OR', 'single', 'monthly', DATE).supported, false);
    assert.equal(getStateWithholdingTableOn('CA', 'single', '2027-01-01'), undefined);
  });
});

describe('A-294: US state unemployment (SUTA) wage bases, new-employer rates, and assigned-rate override', () => {
  test('covers all 50 states and DC with dated https sources and caps YTD subject wages cleanly', () => {
    assert.equal(US_SUTA_STATES.length, 51);
    assert.equal(new Set(US_SUTA_STATES).size, 51);
    for (const row of US_SUTA_RATES) {
      assert.match(row.source.url, /^https:\/\//, row.state);
      assert.ok(row.wageBaseCents >= 700_000, `${row.state} wage base >= $7,000`);
      assert.ok(row.newEmployerRatePercent > 0 && row.newEmployerRatePercent < 10, row.state);
    }
    assert.equal(getUsSutaRowOn('TX', '2027-01-01'), undefined);
    assert.equal(calculateUsStateSuta(500_000, 0, 'ZZ', DATE), undefined);

    // TX ($9,000 base @ 2.7%): $6,000 Jan → $162.00; $6,000 Feb ($3,000 remaining) → $81.00; Mar → $0
    assert.equal(calculateUsStateSuta(600_000, 0, 'TX', DATE)?.sutaTaxCents, 16_200);
    assert.equal(calculateUsStateSuta(600_000, 600_000, 'TX', DATE)?.sutaTaxCents, 8_100);
    assert.equal(calculateUsStateSuta(600_000, 1_200_000, 'TX', DATE)?.sutaTaxCents, 0);

    // WA ($72,800 base): $10,000 period wages with $68,000 prior YTD → $4,800 (480,000 cents) subject:
    // Default new-employer 1.2% → 5,760 cents ($57.60); employer-assigned 1.15% → 5,520 cents ($55.20); 0% assigned → 0
    const waDefault = calculateUsStateSuta(1_000_000, 6_800_000, 'WA', DATE)!;
    assert.deepEqual([waDefault.subjectWagesCents, waDefault.ratePercent, waDefault.usedAssignedRate, waDefault.sutaTaxCents], [480_000, 1.2, false, 5_760]);
    const waAssigned = calculateUsStateSuta(1_000_000, 6_800_000, 'WA', DATE, 1.15)!;
    assert.deepEqual([waAssigned.subjectWagesCents, waAssigned.ratePercent, waAssigned.usedAssignedRate, waAssigned.sutaTaxCents], [480_000, 1.15, true, 5_520]);
    assert.equal(calculateUsStateSuta(1_000_000, 0, 'WA', DATE, 0)?.sutaTaxCents, 0);

    // Pay run totals forward assigned SUTA rate and stay balanced
    const waEmp = makeEmp({ state: 'WA', salaryCents: 12_000_000 });
    const defaultTotals = payRunTotals([waEmp], '2026-11-30', 'all', undefined, new Map([['e1', 6_800_000]]));
    const customTotals = payRunTotals([waEmp], '2026-11-30', 'all', undefined, new Map([['e1', 6_800_000]]), 1.15);
    assert.equal(defaultTotals.employerTaxCents - customTotals.employerTaxCents, 5_760 - 5_520);
  });

  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('PayrollView previews and posts the employer’s typed assigned SUTA rate (%)', async () => {
    const accounts = [
      makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'wages', code: '6000', name: 'Wages and salaries', type: 'expense', category: 'Payroll' }),
      makeChartAccount({ id: 'ptax', code: '6010', name: 'Payroll tax expense', type: 'expense', category: 'Payroll' }),
      makeChartAccount({ id: 'liab', code: '2100', name: 'Payroll liabilities', type: 'liability', category: 'Current liabilities' }),
    ];
    const waEmp = makeEmp({ state: 'WA', salaryCents: 7_200_000 }); // $6,000/mo, $0 WA state withholding, all $6,000 under $72,800 SUTA base
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, payrollPosting: true }] });
    useLedgerStore.setState({ employees: [waEmp], payRuns: [], accounts } as never);
    markComponentCollectionsLoaded('employees', 'payRuns');

    const calls: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? JSON.parse(init.body) : {});
      return new Response(JSON.stringify({ status: 'success', payRunId: 'pr-wa', transactionId: 'tx-wa', costCents: 650_000, netCents: 490_000, employees: [{}] }), { status: 200 });
    }) as typeof fetch;

    render(<PayrollView />);
    fireEvent.click(screen.getByRole('button', { name: /Generate First Pay Run/ }));
    fireEvent.change(screen.getByLabelText('Disbursement Date'), { target: { value: '2026-11-30' } });

    // Default WA new-employer SUTA = 1.2% of $6,000 = $72.00; typing 2.0% raises Employer Taxes by $48.00 (4,800 cents)
    const defaultEmployerTax = computePeriodPayroll(waEmp, '2026-11-30', 0).totalEmployerTaxCents;
    const assignedEmployerTax = computePeriodPayroll(waEmp, '2026-11-30', 0, 2.0).totalEmployerTaxCents;
    assert.equal(assignedEmployerTax - defaultEmployerTax, 4_800);

    fireEvent.change(screen.getByLabelText('Assigned SUTA rate (%) — optional'), { target: { value: '2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Post the pay run to the ledger' }));
    });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].sutaRatePercent, 2);
  });
});
