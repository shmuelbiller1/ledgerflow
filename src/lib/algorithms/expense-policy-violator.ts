import { minorToMajor } from '../currencyMinorUnits';
import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency, getCurrencyDivisor } from '../../lib/moneyFormat';
import { parseLocalDate } from '../../lib/utils';
import { isOutflow, baseAbsoluteTotal } from '../txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const EXPENSE_POLICY_ALGO: AlgorithmDefinition = {
  id: 'forensics_policy',
  get name() { return insightWords.t('expensePolicyViolator.policyViolatorWeekendRoundNumbers'); },
  domain: 'forensics',
  tags: ['Audit', 'Compliance', 'Risk', 'T&E'],
  get description() { return insightWords.t('expensePolicyViolator.flagsSuspiciousExpensesOccurWeekends'); },
  inputs: [
    {
      key: 'minRoundAmount',
      get label() { return insightWords.t('expensePolicyViolator.minRoundAmount'); },
      min: 10,
      max: 1000,
      step: 10,
      defaultValue: 100
    }
  ],
  compute: (ctx, inputs: { "minRoundAmount": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    // whole units of the books' currency, held in its minor units (100 yen is 100, 100 dinars is 100,000)
    const unit = getCurrencyDivisor(ctx.reportingCurrency);
    const minRoundAmount = (inputs['minRoundAmount'] ?? 100) * unit;
    
    let weekendCount = 0;
    let roundNumberCount = 0;
    let totalRiskAmount = 0;
    
    const riskByDay: Record<string, number> = {
      'Monday': 0, 'Tuesday': 0, 'Wednesday': 0, 'Thursday': 0, 'Friday': 0, 'Saturday': 0, 'Sunday': 0
    };
    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    
    transactions.forEach(tx => {
      // Look at expense/liability accounts or general spending
      if (!isOutflow(tx, accounts as unknown as import("../../types").ChartAccount[] | Map<string, import("../../types").ChartAccount> | undefined)) return;
      
      const absAmount = baseAbsoluteTotal(tx, ctx.reportingCurrency);
      if (absAmount < 5 * unit) return; // Skip tiny transactions
      
      let isRisk = false;
      const dateObj = parseLocalDate(tx.date);
      const dayName = daysOfWeek[dateObj.getDay()];
      
      // Check Weekend
      if (dayName === 'Saturday' || dayName === 'Sunday') {
        weekendCount++;
        isRisk = true;
      }
      
      // Check Round Number (e.g., $100.00, $500.00)
      if (absAmount >= minRoundAmount && absAmount % (100 * unit) === 0) { // a whole hundred
        roundNumberCount++;
        isRisk = true;
      }
      
      if (isRisk) {
        totalRiskAmount += absAmount;
        riskByDay[dayName] += minorToMajor(absAmount, ctx.reportingCurrency);
      }
    });
    
    const chartData = Object.keys(riskByDay).map(day => ({
      Day: day.substring(0, 3), // Mon, Tue
      'Risk Volume': Number.parseFloat(riskByDay[day].toFixed(2))
    }));
    
    const insights = [];
    if (weekendCount === 0 && roundNumberCount === 0) {
      insights.push(insightWords.t('expensePolicyViolator.noSignificantPolicyViolationsDetected'));
    } else {
      insights.push(insightWords.t('expensePolicyViolator.detectedTransactionsOccurringWeekends', { weekendCount }));
      insights.push(insightWords.t('expensePolicyViolator.detectedRoundNumberTransactionsMultiples', { roundNumberCount, amount: formatCurrency(100 * unit, ctx.reportingCurrency) }));
      insights.push(insightWords.t('expensePolicyViolator.totalPotentialOutPolicySpending', { amount: formatCurrency(totalRiskAmount, ctx.reportingCurrency) }));
    }

    return {
      metrics: [
        { label: insightWords.t('expensePolicyViolator.weekendTx'), value: weekendCount, color: weekendCount > 0 ? 'text-amber-500' : 'text-slate-500' },
        { label: insightWords.t('expensePolicyViolator.roundNumberTx'), value: roundNumberCount, color: roundNumberCount > 0 ? 'text-amber-500' : 'text-slate-500' },
        { label: insightWords.t('expensePolicyViolator.riskVolume'), value: `${formatCurrency(totalRiskAmount, ctx.reportingCurrency)}`, color: totalRiskAmount > 0 ? 'text-rose-500' : 'text-slate-500' }
      ],
      charts: [
        {
          config: {
            xKey: 'Day',
            yKeys: [
              { key: 'Risk Volume', name: insightWords.t('expensePolicyViolator.anomalousVolume'), color: '#f59e0b', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights
    };
  }
};
