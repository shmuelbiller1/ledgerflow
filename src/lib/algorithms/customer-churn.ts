import { formatCurrency } from '../../lib/moneyFormat';
import { AlgorithmDefinition, AlgoResult } from './types';
import { parseLocalDate } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';
import { partyOfEntries, takenBackEntries } from '../../areas/reports/domain/partyOfEntry';

export const CUSTOMER_CHURN_ALGO: AlgorithmDefinition = {
  id: 'intelligence_6',
  get name() { return insightWords.t('customerChurn.customerChurnAttritionAnalysis'); },
  domain: 'operations',
  tags: ['Sales', 'Customers', 'Churn', 'Retention'],
  get description() { return insightWords.t('customerChurn.identifiesPreviouslyActiveRevenueGenerating'); },
  inputs: [
    { key: 'churnThresholdDays', get label() { return insightWords.t('customerChurn.churnThresholdDays'); }, min: 30, max: 365, step: 30, defaultValue: 90 }
  ],
  compute: (ctx, inputs: { "churnThresholdDays": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounting } = ctx;
    const thresholdDays = inputs.churnThresholdDays ?? 90;
    
    // Identification of customers from transaction data based on income/revenue
    const customerLastSeen: Record<string, number> = {};
    const customerValue: Record<string, number> = {};
    
    let maxTxDate = 0;

    const partyOf = partyOfEntries('customer', ctx.entities, transactions);
    const takenBack = takenBackEntries(transactions);
    transactions.forEach(tx => {
       if (!isPostable(tx)) return;
       if (tx.date) {
          const d = parseLocalDate(tx.date).getTime();
          if (d > maxTxDate) maxTxDate = d;
       }
       
       let isRevenue = false;
       let txAmount = 0;
       tx.lines.forEach(l => {
          if (accounting.isRevenue(l.accountId)) {
             isRevenue = true;
             // PR-054: revenue is a credit (negative); negate so a credit note reduces the customer's value.
             txAmount += -lineAmount(l, tx, ctx.reportingCurrency);
          }
       });

       const payee = (partyOf(tx) || 'Unknown Customer').toUpperCase();
       if (isRevenue && txAmount < 0 && !takenBack.has(tx.id)) customerValue[payee] = (customerValue[payee] || 0) + txAmount; // a credit note
       // a sale that was taken back is no visit, and neither is the entry that takes it back
       if (isRevenue && txAmount > 0 && !takenBack.has(tx.id)) {
          const txDate = parseLocalDate(tx.date).getTime();
          
          if (!customerLastSeen[payee] || txDate > customerLastSeen[payee]) {
             customerLastSeen[payee] = txDate;
          }
          if (!customerValue[payee]) customerValue[payee] = 0;
          customerValue[payee] += txAmount;
       }
    });

    const now = maxTxDate > 0 ? maxTxDate : new Date().getTime();
    let totalCustomers = 0;
    let churnedCustomers = 0;
    let atRiskCustomers = 0;
    let activeCustomers = 0;
    
    let lostRevenue = 0;
    const chartData: ({ Customer: string; Status: string; DaysSinceActive: number })[] = [];

    Object.entries(customerLastSeen).forEach(([customer, lastSeen]) => {
       totalCustomers++;
       const daysSinceLastTx = (now - lastSeen) / (1000 * 60 * 60 * 24);
       
       if (daysSinceLastTx > thresholdDays) {
          churnedCustomers++;
          lostRevenue += customerValue[customer];
          chartData.push({
             Customer: customer,
             Status: 'Churned',
             DaysSinceActive: Math.round(daysSinceLastTx)
          });
       } else if (daysSinceLastTx > thresholdDays * 0.7) {
          atRiskCustomers++;
          chartData.push({
             Customer: customer,
             Status: insightWords.t('customerChurn.risk'),
             DaysSinceActive: Math.round(daysSinceLastTx)
          });
       } else {
          activeCustomers++;
       }
    });

    if (totalCustomers === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('customerChurn.noCustomerData') }],
        charts: [],
        insights: [insightWords.t('customerChurn.noRecognizableRevenueCustomerTransactions')]
      };
    }

    const churnRate = totalCustomers === 0 ? 0 : percentOf(churnedCustomers, totalCustomers);
    
    // Sort chart data
    chartData.sort((a, b) => b.DaysSinceActive - a.DaysSinceActive);
    const topChartData = chartData.slice(0, 15);

    let churnColor = 'green';
    let churnTrend = 'positive';
    if (churnRate > 15) { churnColor = 'red'; churnTrend = 'negative'; }
    else if (churnRate > 5) { churnColor = 'orange'; churnTrend = 'neutral'; }

    return {
      metrics: [
        { label: insightWords.t('customerChurn.overallChurnRate'), value: `${churnRate.toFixed(1)}%`, color: churnColor, trend: churnTrend },
        { label: insightWords.t('customerChurn.totalCustomers'), value: totalCustomers.toString() },
        { label: insightWords.t('customerChurn.active'), value: activeCustomers.toString(), color: 'green' },
        { label: insightWords.t('customerChurn.risk'), value: atRiskCustomers.toString(), color: 'orange' },
        { label: insightWords.t('customerChurn.churned'), value: churnedCustomers.toString(), color: 'red' }
      ],
      charts: [
        {
          config: {
            xKey: 'Customer',
            yKeys: [{ key: 'DaysSinceActive', name: insightWords.t('customerChurn.daysInactive'), color: '#f43f5e', type: 'bar' }]
          },
          data: topChartData
        }
      ],
      insights: [
        insightWords.t('customerChurn.historicallyActiveCustomersHaveNot', { totalCustomers, churnedCustomers, churnThresholdDays: inputs.churnThresholdDays, churnRate: churnRate.toFixed(1) }),
        insightWords.t('customerChurn.thereCustomersCurrentlyRiskApproaching', { atRiskCustomers }),
        lostRevenue > 0 ? insightWords.t('customerChurn.historicalLifetimeValueAssociatedCurrently', { amount: formatCurrency(lostRevenue, ctx.reportingCurrency) }) : ''
      ]
    };
  }
};
