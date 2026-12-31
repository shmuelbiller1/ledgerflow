import { AlgorithmDefinition, AlgoResult } from './types';
import { currencyChartValue, formatCurrency } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { percentOf } from '../percentBar';
import { budgetAccount, budgetForMonths, budgetInForce } from '../budgetActual';
import { budgetLabel } from '../budgetByLabel';
import { isIncomeAccount } from '../accountUtils';
import { insightWords } from '../../locales/areas/insight-words';

export const BUDGET_VS_ACTUAL_ALGO: AlgorithmDefinition = {
  id: 'budget-vs-actual',
  get name() { return insightWords.t('budgetVsActual.budgetVsActualVariance'); },
  domain: 'planning',
  tags: ['Reporting', 'Planning', 'Variance'],
  get description() { return insightWords.t('budgetVsActual.comparesBudgetedAmountsAgainstActual'); },
  requires: ['transactions', 'budgets', 'accounts'],
  inputs: [
    {
      kind: 'select',
      key: 'period',
      get label() { return insightWords.t('budgetVsActual.budgetPeriod'); },
      options: [
        { value: '2027', get label() { return insightWords.t('budgetVsActual.2027Annual'); } },
        { value: '2026', get label() { return insightWords.t('budgetVsActual.2026Annual'); } },
        { value: '2025', get label() { return insightWords.t('budgetVsActual.2025Annual'); } },
        { value: '2026-03', get label() { return insightWords.t('budgetVsActual.march2026'); } }
      ],
      defaultValue: '2026'
    }
  ],
  compute: (ctx, inputs: { "period": string; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts, accounting } = ctx;
    const budgets = ctx.entities?.budgets || [];
    const targetPeriod = inputs['period'] || '2026';
    
    // Filter budgets for the period
    // the months asked for, and the budgets that hold in any of them; one kept for a label is compared in Profit by Label
    const months = targetPeriod.length === 4 ? Array.from({ length: 12 }, (_, i) => `${targetPeriod}-${String(i + 1).padStart(2, '0')}`) : [targetPeriod];
    const activeBudgets = budgets.filter(b => b.targetType === 'account' && !budgetLabel(b) && months.some(month => budgetInForce(b, month)));
    
    if (activeBudgets.length === 0) {
      return {
        metrics: [],
        charts: [],
        insights: [insightWords.t('budgetVsActual.noAccountLevelBudgetsFound', { targetPeriod })],
        rows: []
      };
    }

    const chartData: { account: string; budget: number; actual: number }[] = [];
    const rows: ({ id: string; account: string; budget: string; actual: string; variance: string; variancePct: string })[] = [];
    const sourceTransactionIds = new Set<string>();
    // income and costs are never added together, and an account with two budgets is counted once
    const cost = { budget: 0, actual: 0, count: 0 }, income = { budget: 0, actual: 0, count: 0 };
    const counted = new Set<string>();

    activeBudgets.forEach((budget) => {
      const account = budgetAccount(budget.targetId, accounts);
      const accountId = account?.id ?? budget.targetId;
      
      // Calculate actuals
      let actualCents = 0;
      
      transactions.forEach(tx => {
        if (!isPostable(tx)) return;
        
        if (!tx.date.startsWith(targetPeriod)) return;

        tx.lines.forEach(e => {
          if (e.accountId === accountId) {
            const isDebitNormal = account ? (accounting.isAsset(account.id) || accounting.isExpense(account.id) || accounting.isCOGS(account.id)) : true;
            const amt = lineAmount(e, tx, ctx.reportingCurrency);
            const debit = amt > 0 ? amt : 0;
            const credit = amt < 0 ? Math.abs(amt) : 0;
            
            actualCents += isDebitNormal ? (debit - credit) : (credit - debit);
            sourceTransactionIds.add(tx.id);
          }
        });
      });

      const budgetAmount = budgetForMonths(budget, months);
      const variance = budgetAmount - actualCents;
      const variancePct = budgetAmount !== 0 ? percentOf(variance, budgetAmount) : 0;
      
      const side = isIncomeAccount(account) ? income : cost;
      side.budget += budgetAmount;
      side.count += 1;
      if (!counted.has(accountId)) side.actual += actualCents;
      counted.add(accountId);

      chartData.push({ account: account ? `${account.code} - ${account.name}` : accountId, budget: currencyChartValue(budgetAmount, ctx.reportingCurrency), actual: currencyChartValue(actualCents, ctx.reportingCurrency) });
      rows.push({
        id: budget.id,
        account: account ? `${account.code} - ${account.name}` : accountId,
        budget: formatCurrency(budgetAmount, ctx.reportingCurrency),
        actual: formatCurrency(actualCents, ctx.reportingCurrency),
        variance: formatCurrency(variance, ctx.reportingCurrency),
        variancePct: `${variancePct > 0 ? '+' : ''}${variancePct.toFixed(1)}%`
      });
    });
    
    const { budget: totalBudget, actual: totalActual } = cost.count ? cost : income;
    const totalVariance = totalBudget - totalActual;
    const earned = cost.count && income.count ? [
      { label: insightWords.t('budgetVsActual.incomeBudget'), value: formatCurrency(income.budget, ctx.reportingCurrency) },
      { label: insightWords.t('budgetVsActual.incomeActual'), value: formatCurrency(income.actual, ctx.reportingCurrency) },
    ] : [];

    return {
      metrics: [
        { label: insightWords.t('budgetVsActual.totalBudget'), value: formatCurrency(totalBudget, ctx.reportingCurrency), color: 'text-indigo-400' },
        { label: insightWords.t('budgetVsActual.totalActuals'), value: formatCurrency(totalActual, ctx.reportingCurrency), color: 'text-emerald-400' },
        { label: insightWords.t('budgetVsActual.netVariance'), value: formatCurrency(totalVariance, ctx.reportingCurrency), color: totalVariance >= 0 ? 'text-emerald-500' : 'text-rose-500' },
        ...earned,
      ],
      charts: [
        {
          config: {
            xKey: 'account',
            yKeys: [
              { key: 'budget', name: insightWords.t('budgetVsActual.budget'), color: '#6366f1', type: 'bar' },
              { key: 'actual', name: insightWords.t('budgetVsActual.actual'), color: '#10b981', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('budgetVsActual.overallBudgetCompletion', { percentOf: totalBudget > 0 ? (percentOf(totalActual, totalBudget)).toFixed(1) : 0 }),
        totalVariance >= 0 ? insightWords.t('budgetVsActual.currentlyOperatingWithinBudget') : insightWords.t('budgetVsActual.warningTotalActualsExceedBudget')
      ],
      rows,
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
