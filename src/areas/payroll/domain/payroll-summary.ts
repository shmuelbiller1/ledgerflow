import { AlgorithmDefinition, AlgoResult } from '../../../lib/algorithms/types';
import { currencyChartValue, formatCurrency } from '../../../lib/utils';
import { computePeriodPayroll } from './payroll-engine';
import { percentOf } from '../../../lib/percentBar';
import { insightWords } from '../../../locales/areas/insight-words';
import { peopleWords } from '../../../locales/areas/people-words';

export const PAYROLL_SUMMARY_ALGO: AlgorithmDefinition = {
  id: 'payroll-summary',
  get name() { return insightWords.t('payrollSummary.payrollLiabilitySummary'); },
  domain: 'operations',
  tags: ['Reporting', 'HR', 'Payroll'],
  get description() { return insightWords.t('payrollSummary.simulatesPayrollRunAllActive'); },
  requires: ['transactions'],
  inputs: [
    {
      kind: 'select',
      key: 'year',
      get label() { return insightWords.t('compliance1099.taxYear'); },
      options: [
        { value: '2027', label: '2027' },
        { value: '2026', label: '2026' },
        { value: '2025', label: '2025' }
      ],
      defaultValue: '2026'
    }
  ],
  compute: (ctx, inputs: { "year": string; [key: string]: unknown }): AlgoResult => {
    const employees = ctx.entities?.employees || [];
    const year = Number.parseInt(inputs['year'] || '2026', 10);
    
    const activeEmployees = employees.filter((e) => e.status === 'Active');

    if (activeEmployees.length === 0) {
      return {
        metrics: [],
        charts: [],
        insights: [insightWords.t('payrollSummary.noActiveEmployeesFoundWorkspace')],
        rows: []
      };
    }

    const chartData: { employee: string; net: number; taxes: number; burden: number }[] = [];
    const rows: ({ id: string; employee: string; role: string; frequency: string; gross: string; taxes: string; net: string; employerBurden: string })[] = [];
    
    let totalGross = 0;
    let totalNet = 0;
    let totalEmployerBurden = 0;
    let totalLiability = 0;

    activeEmployees.forEach(emp => {
      const breakdown = computePeriodPayroll(emp, year);
      
      totalGross += breakdown.grossPayCents;
      totalNet += breakdown.netPayCents;
      totalEmployerBurden += breakdown.totalEmployerTaxCents;
      totalLiability += breakdown.totalPeriodLiabilityCents;
      
      chartData.push({ employee: emp.name, net: currencyChartValue(breakdown.netPayCents, ctx.reportingCurrency), taxes: currencyChartValue(breakdown.totalWithholdingCents, ctx.reportingCurrency), burden: currencyChartValue(breakdown.totalEmployerTaxCents, ctx.reportingCurrency) });
      rows.push({
        id: emp.id,
        employee: emp.name,
        role: emp.role,
        frequency: emp.payFrequency,
        gross: formatCurrency(breakdown.grossPayCents, ctx.reportingCurrency),
        taxes: formatCurrency(breakdown.totalWithholdingCents, ctx.reportingCurrency),
        net: formatCurrency(breakdown.netPayCents, ctx.reportingCurrency),
        employerBurden: formatCurrency(breakdown.totalEmployerTaxCents, ctx.reportingCurrency)
      });
    });

    return {
      metrics: [
        { label: insightWords.t('payrollSummary.totalGrossPay'), value: formatCurrency(totalGross, ctx.reportingCurrency), color: 'text-[var(--text)]' },
        { label: insightWords.t('payrollSummary.totalNetPay'), value: formatCurrency(totalNet, ctx.reportingCurrency), color: 'text-indigo-400' },
        { label: insightWords.t('payrollSummary.totalEmployerTaxes'), value: formatCurrency(totalEmployerBurden, ctx.reportingCurrency), color: 'text-amber-400' },
        { label: insightWords.t('payrollSummary.totalPeriodLiability'), value: formatCurrency(totalLiability, ctx.reportingCurrency), color: 'text-rose-400' }
      ],
      charts: [
        {
          config: {
            xKey: 'employee',
            yKeys: [
              { key: 'net', name: insightWords.t('payrollSummary.netPay'), color: '#818cf8', type: 'bar' },
              { key: 'taxes', name: insightWords.t('payrollSummary.employeeWithholding'), color: '#f87171', type: 'bar' },
              { key: 'burden', name: insightWords.t('payrollSummary.employerBurden'), color: '#fbbf24', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t(activeEmployees.length === 1 ? 'payrollSummary.cashNeeded1' : 'payrollSummary.cashNeeded', { count: activeEmployees.length, amount: formatCurrency(totalLiability, ctx.reportingCurrency) }),
        insightWords.t('payrollSummary.burdenShare', { percent: percentOf(totalEmployerBurden, totalGross).toFixed(2) }),
        insightWords.t('payrollSummary.notice', { disclaimer: peopleWords.t('payrollEngine.disclaimer') })
      ],
      rows
    };
  }
};
