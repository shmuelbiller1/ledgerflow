/**
 * Posting a pay run (U-02). Per active employee, one pay period by src/lib/payroll-engine.ts; the
 * run adds them up and posts one balanced entry on the pay date:
 *   DR wages expense            gross pay
 *   DR payroll tax expense      the employer's taxes
 *   CR the bank account         net pay (what reaches the employees)
 *   CR payroll liabilities      employee withholding + employer taxes + pre-tax deductions (401k, health)
 * gross + employer taxes = net + withholding + deductions + employer taxes, so it always balances.
 * Deductions are all of the employee's (U-05, U-06): pre-tax, garnishments and after-tax ones.
 * Before, deductions were left out of the entry and it did not balance when an employee had any.
 */
import { labelKey } from '../../../kernel/templates/TransactionTemplates';
import { threshold1099CentsFor } from '../../../lib/tax/us1099Thresholds';
import type { Employee } from '../../../types';
import { asPaidFor, isHourly } from './hourlyPay';
import { paidOn } from './payFrequency';
import { computePeriodPayroll } from './payroll-engine';
import type { DeductionKind } from './payrollDeductions';

export interface PayRunEmployeeLine {
  employeeId: string;
  name: string;
  grossCents: number;
  /** every deduction taken from the employee's pay: pre-tax, garnishments and after-tax (U-05, U-06) */
  deductionsCents: number;
  withheldCents: number;
  employerTaxCents: number;
  netCents: number;
  /** U-08: paid as a contractor (nothing withheld; 1099-NEC) */
  contractor?: boolean;
  /** U-11: an hourly employee's minutes paid, and which time entries */
  minutes?: number;
  timeEntryIds?: string[];
  /** U-01: what was withheld, by kind, for the payslip (runs posted before 7 Oct have none) */
  taxes?: { federalCents: number; stateCents: number; localCents: number; socialSecurityCents: number; medicareCents: number };
  /** U-05, U-06: each deduction by name, for the payslip (runs before 7 Oct have none) */
  deductions?: Array<{ name: string; kind: DeductionKind; cents: number }>;
  /** PY-01: wages subject to Social Security, Medicare and FUTA, the next run's year-to-date (older runs: gross) */
  ficaWagesCents?: number;
  /** review #1062: local taxes not in the figures because the employee's records cannot place them */
  localTaxNotCalculated?: string[];
  /** the labels (branch, project…) this person's pay is posted under, as they were when the run was made */
  dimensions?: Record<string, string>;
}

export interface PayRunTotals {
  employees: PayRunEmployeeLine[];
  grossCents: number;
  deductionsCents: number;
  withheldCents: number;
  employerTaxCents: number;
  netCents: number;
  /** what the run costs the business: gross pay plus the employer's taxes */
  costCents: number;
}

export type PaySchedule = Employee['payFrequency'] | 'all';

/**
 * PY-01: each employee's wages subject to FICA already paid this calendar year, from the runs that stand
 * (processed, not undone) dated in `year` on or before the pay date. A run kept before 22 Nov 2026 has
 * no `ficaWagesCents`, so its gross pay is used.
 */
export function ytdFicaWages(runs: Array<{ date?: string; status?: string; employees?: PayRunEmployeeLine[] }>, payDate: string): Map<string, number> {
  const ytd = new Map<string, number>();
  for (const run of runs) {
    if (run.status !== 'processed' || !run.date || run.date.slice(0, 4) !== payDate.slice(0, 4) || run.date > payDate) continue;
    for (const line of run.employees || []) {
      if (line.contractor) continue;
      ytd.set(line.employeeId, (ytd.get(line.employeeId) || 0) + (line.ficaWagesCents ?? line.grossCents));
    }
  }
  return ytd;
}

export function payRunTotals(employees: Employee[], payDate: string | number, schedule: PaySchedule = 'all', hours?: Map<string, { minutes: number; entryIds: string[] }>, ytd?: Map<string, number>): PayRunTotals {
  // U-07: a run pays one schedule (weekly, every two weeks, monthly) or everyone
  // U-11: hourly employees are paid for their approved time, and only when they have some
  const lines = employees.filter(e => e.status !== 'Terminated' && paidOn(e, schedule) && (!isHourly(e) || (hours?.get(e.id)?.minutes || 0) > 0)).map(e => {
    const worked = isHourly(e) ? hours?.get(e.id) : undefined;
    const calc = computePeriodPayroll(worked ? asPaidFor(e, worked.minutes) : e, payDate, ytd?.get(e.id) || 0);
    return {
      employeeId: e.id, name: e.name, ...(e.workerType === 'contractor' ? { contractor: true } : {}), grossCents: calc.grossPayCents,
      ...(worked ? { minutes: worked.minutes, timeEntryIds: worked.entryIds } : {}),
      deductionsCents: calc.preTaxDeductionsCents + calc.garnishmentsCents + calc.postTaxDeductionsCents,
      ...(calc.deductionLines.some(l => l.cents) ? { deductions: calc.deductionLines.filter(l => l.cents).map(l => ({ name: l.name, kind: l.kind, cents: l.cents })) } : {}),
      withheldCents: calc.totalWithholdingCents, employerTaxCents: calc.totalEmployerTaxCents, netCents: calc.netPayCents,
      ...(e.workerType === 'contractor' ? {} : { ficaWagesCents: calc.ficaWagesCents }),
      ...(calc.localTaxNotCalculated.length ? { localTaxNotCalculated: calc.localTaxNotCalculated } : {}),
      ...(labelKey(e.dimensions) ? { dimensions: { ...e.dimensions } } : {}),
      taxes: {
        federalCents: calc.employeeFederalTaxCents, stateCents: calc.employeeStateTaxCents,
        localCents: calc.employeeCityTaxCents + calc.employeeCountyTaxCents,
        socialSecurityCents: calc.employeeFicaSocialSecurityCents, medicareCents: calc.employeeFicaMedicareCents,
      },
    };
  });
  return totalsOfLines(lines);
}

/** A run's totals from its per-employee lines (U-10: an approved run posts the lines that were approved). */
export function totalsOfLines(lines: PayRunEmployeeLine[]): PayRunTotals {
  const sum = (key: 'grossCents' | 'deductionsCents' | 'withheldCents' | 'employerTaxCents' | 'netCents') => lines.reduce((s, l) => s + l[key], 0);
  const grossCents = sum('grossCents');
  const employerTaxCents = sum('employerTaxCents');
  return {
    employees: lines, grossCents, deductionsCents: sum('deductionsCents'), withheldCents: sum('withheldCents'),
    employerTaxCents, netCents: sum('netCents'), costCents: grossCents + employerTaxCents,
  };
}

export interface PayRunAccounts {
  bank: { id: string; name: string };
  wages: { id: string; name: string };
  taxExpense: { id: string; name: string };
  liabilities: { id: string; name: string };
}

export interface PayRunLine { accountId: string; accountName: string; amountCents: number; description: string; dimensions?: Record<string, string> }

/**
 * The entry's lines (debits positive); lines on the same account and labels are added together. People with labels
 * (branch, project…) each have their whole pay under them, so what one branch's people cost balances by itself.
 */
export function payRunLines(t: PayRunTotals, a: PayRunAccounts): PayRunLine[] {
  const rows = new Map<string, PayRunLine>();
  const groups = new Map<string, PayRunEmployeeLine[]>();
  for (const e of t.employees) groups.set(labelKey(e.dimensions), [...(groups.get(labelKey(e.dimensions)) || []), e]);
  const add = (acc: { id: string; name: string }, cents: number, description: string, labels: string, dimensions: PayRunLine['dimensions']) => {
    if (!cents) return;
    const key = `${acc.id}|${labels}`;
    const row = rows.get(key) || { accountId: acc.id, accountName: acc.name, amountCents: 0, description, ...(labels ? { dimensions: { ...dimensions } } : {}) };
    row.amountCents += cents;
    rows.set(key, row);
  };
  for (const [labels, people] of groups) {
    const g = groups.size === 1 ? t : totalsOfLines(people);
    const { dimensions } = people[0];
    add(a.wages, g.grossCents, `Gross wages (${people.length} employee${people.length === 1 ? '' : 's'})`, labels, dimensions);
    add(a.taxExpense, g.employerTaxCents, "Employer's payroll taxes", labels, dimensions);
    add(a.bank, -g.netCents, 'Net pay to employees', labels, dimensions);
    add(a.liabilities, -(g.withheldCents + g.employerTaxCents + g.deductionsCents), 'Taxes withheld, employer taxes and deductions to pay over', labels, dimensions);
  }
  return [...rows.values()].filter(r => r.amountCents !== 0);
}

export interface YearToDate { grossCents: number; deductionsCents: number; withheldCents: number; employerTaxCents: number; netCents: number; runs: number }

/**
 * U-03: per employee, what the posted pay runs of a calendar year paid (undone runs left out).
 * Runs posted before U-02 have no per-employee amounts and are not counted.
 */
export function yearToDate(runs: Array<{ date: string; status: string; employees?: PayRunEmployeeLine[] }>, year: string): Map<string, YearToDate> {
  const out = new Map<string, YearToDate>();
  for (const run of runs) {
    if (run.status !== 'processed' || !String(run.date).startsWith(`${year}-`)) continue;
    for (const e of run.employees || []) {
      const row = out.get(e.employeeId) || { grossCents: 0, deductionsCents: 0, withheldCents: 0, employerTaxCents: 0, netCents: 0, runs: 0 };
      row.grossCents += e.grossCents;
      row.deductionsCents += e.deductionsCents;
      row.withheldCents += e.withheldCents;
      row.employerTaxCents += e.employerTaxCents;
      row.netCents += e.netCents;
      row.runs++;
      out.set(e.employeeId, row);
    }
  }
  return out;
}

/**
 * PY-03 (audit #1002): the 1099-NEC threshold for a calendar year, from the dated IRS table ($600
 * through 2025, $2,000 for 2026). A year with no published threshold gives undefined: the list then
 * shows every contractor paid, for review, rather than guessing a floor.
 */
export function necThresholdCents(year: string): number | undefined {
  try {
    return threshold1099CentsFor('1099-NEC', Number(year));
  } catch {
    return undefined;
  }
}

/** U-08: contractors paid at least the year's threshold by posted pay runs, most paid first. */
export function contractorsToReport(runs: Array<{ date: string; status: string; employees?: PayRunEmployeeLine[] }>, year: string): Array<{ employeeId: string; name: string; paidCents: number }> {
  const floor = necThresholdCents(year) ?? 1;
  const names = new Map<string, string>();
  const contractors = new Set<string>();
  for (const run of runs) for (const e of run.employees || []) if (e.contractor) { contractors.add(e.employeeId); names.set(e.employeeId, e.name); }
  const totals = yearToDate(runs.map(r => ({ ...r, employees: (r.employees || []).filter(e => e.contractor) })), year);
  return [...totals].filter(([id, t]) => contractors.has(id) && t.grossCents >= floor)
    .map(([employeeId, t]) => ({ employeeId, name: names.get(employeeId) || employeeId, paidCents: t.grossCents }))
    .sort((a, b) => b.paidCents - a.paidCents || a.name.localeCompare(b.name));
}
