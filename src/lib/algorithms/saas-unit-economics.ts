import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { byCodeUnit } from '../codeUnitOrder';
import { insightWords } from '../../locales/areas/insight-words';

export const SAAS_UNIT_ECONOMICS_ALGO: AlgorithmDefinition = {
  id: 'planning_6',
  get name() { return insightWords.t('saasUnitEconomics.saasUnitEconomicsLtvCac'); },
  domain: 'planning',
  tags: ['SaaS', 'LTV', 'CAC', 'Churn', 'Gross Margin'],
  get description() { return insightWords.t('saasUnitEconomics.evaluatesSaasBusinessModelViability'); },
  inputs: [
    { key: 'assumedChurnPct', get label() { return insightWords.t('saasUnitEconomics.assumedMonthlyChurn'); }, min: 1, max: 20, step: 1, defaultValue: 3 },
    { key: 'newCustomers', get label() { return insightWords.t('saasUnitEconomics.newCustomersAcquiredCount'); }, min: 1, max: 1000, step: 10, defaultValue: 50 }
  ],
  compute: (ctx, inputs: { "assumedChurnPct": number; "newCustomers": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const churnRate = (inputs.assumedChurnPct ?? 3) / 100;
    const newCustomers = inputs.newCustomers ?? 50;

    const monthlyRevenue: Record<string, number> = {};
    const monthlyMarketing: Record<string, number> = {};
    const monthlyCogs: Record<string, number> = {};
    const sourceTransactionIds = new Set<string>();

    transactions.forEach(tx => {
       if (!isPostable(tx)) return;
       const monthKey = (tx.date || '').substring(0, 7);
       if (!monthKey) return;

       let hasRelevantLine = false;
       tx.lines.forEach(l => {
          const acc = accounts.find(a => a.id === l.accountId);
          if (acc) {
             const name = (acc.name || '').toLowerCase();
             const type = (acc.type || '').toLowerCase();
             const cat = (acc.category || '').toLowerCase();
             // PR-054: signed amounts. Revenue/income lines are credits (negative); expenses/COGS are debits.
            const amt = lineAmount(l, tx, ctx.reportingCurrency);
             
             // Require expense type or marketing category to count as marketing spend
             const isExpense = type === 'expense' || cat === 'expense' || cat === 'marketing';
             const isMarketingName = name.includes('marketing') || name.includes('advertising') || name.includes('adwords') || name.includes('promotion') || name.includes('acquisition') || name.includes('sales commission');
             
             if (isExpense && isMarketingName) {
                monthlyMarketing[monthKey] = (monthlyMarketing[monthKey] || 0) + amt;
                hasRelevantLine = true;
             }
             if (type === 'income' || type === 'revenue' || cat === 'revenue' || cat === 'income' || cat === 'sales') {
                monthlyRevenue[monthKey] = (monthlyRevenue[monthKey] || 0) + -amt;
                hasRelevantLine = true;
             }
             if (type === 'cost_of_goods' || cat === 'cogs' || (isExpense && (name.includes('hosting') || name.includes('cloud') || name.includes('infrastructure')))) {
                monthlyCogs[monthKey] = (monthlyCogs[monthKey] || 0) + amt;
                hasRelevantLine = true;
             }
          }
       });
       if (hasRelevantLine) sourceTransactionIds.add(tx.id);
    });

    const activeMonths = Array.from(new Set([...Object.keys(monthlyRevenue), ...Object.keys(monthlyMarketing)])).sort(byCodeUnit);
    const recentMonths = activeMonths.slice(-3);
    const monthsCount = recentMonths.length || 1;

    let totalRecentRev = 0;
    let totalRecentMktg = 0;
    let totalRecentCogs = 0;

    recentMonths.forEach(m => {
      totalRecentRev += (monthlyRevenue[m] || 0);
      totalRecentMktg += (monthlyMarketing[m] || 0);
      totalRecentCogs += (monthlyCogs[m] || 0);
    });

    const mrr = Math.round(totalRecentRev / monthsCount);
    const avgMarketingSpend = Math.round(totalRecentMktg / monthsCount);
    const avgCogs = Math.round(totalRecentCogs / monthsCount);

    if (avgMarketingSpend === 0 || mrr === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: 'Insufficient SaaS Data' }],
        charts: [],
        insights: ['Unit economics calculation requires Sales & Marketing expenses and recorded Revenue in the evaluation window to compute CAC and LTV.'],
        sourceTransactionIds: Array.from(sourceTransactionIds)
      };
    }

    // Assumptions for the period based on normalized monthly ledger data
    const grossMarginPct = mrr > 0 ? (mrr - avgCogs) / mrr : 0;
    const arpu = newCustomers > 0 ? (mrr / newCustomers) : 0; // Normalized Monthly ARPU
    
    // CAC = Monthly Marketing Spend / Monthly New Customers
    const cac = newCustomers > 0 ? (avgMarketingSpend / newCustomers) : 0;

    // LTV = (Monthly ARPU * Gross Margin) / Churn Rate
    const ltv = churnRate > 0 ? ((arpu * grossMarginPct) / churnRate) : 0;

    const ltvCacRatio = cac > 0 ? (ltv / cac) : 0;
    const paybackMonths = (arpu * grossMarginPct) > 0 ? (cac / (arpu * grossMarginPct)) : 0;

    const chartData = [
       { Metric: 'LTV', Value: minorToMajor(ltv, ctx.reportingCurrency) },
       { Metric: 'CAC', Value: minorToMajor(cac, ctx.reportingCurrency) }
    ];

    let ratioColor: string;
    if (ltvCacRatio >= 3) ratioColor = 'green';
    else if (ltvCacRatio >= 1) ratioColor = 'orange';
    else ratioColor = 'red';

    return {
      metrics: [
        { label: insightWords.t('saasUnitEconomics.ltvCacRatio'), value: `${ltvCacRatio.toFixed(1)}x`, color: ratioColor },
        { label: insightWords.t('saasUnitEconomics.customerLifetimeValue'), value: `${formatCurrency(ltv, ctx.reportingCurrency)}` },
        { label: insightWords.t('saasUnitEconomics.customerAcquisitionCost'), value: `${formatCurrency(cac, ctx.reportingCurrency)}` },
        { label: insightWords.t('saasUnitEconomics.paybackPeriod'), value: `${paybackMonths.toFixed(1)} Mos` }
      ],
      charts: [
        {
          config: {
            xKey: 'Metric',
            yKeys: [{ key: 'Value', name: insightWords.t('saasUnitEconomics.perCustomer'), color: '#14b8a6', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        `For every 1 spent on acquisition (CAC: ${formatCurrency(cac, ctx.reportingCurrency)}), the entity expects to generate ${formatCurrency(ltv, ctx.reportingCurrency)} in lifetime value.`,
        `The LTV:CAC ratio is ${ltvCacRatio.toFixed(1)}x. A ratio > 3.0x is considered healthy for a SaaS business.`,
        `It takes approximately ${paybackMonths.toFixed(1)} months to recover the CAC based on current gross margins (${(grossMarginPct*100).toFixed(1)}%).`
      ],
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
