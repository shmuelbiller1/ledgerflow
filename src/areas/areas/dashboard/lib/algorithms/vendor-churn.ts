import { AlgorithmDefinition, AlgoResult } from './types';
import { parseLocalDate } from '../../lib/utils';
import { insightWords } from '../../locales/areas/insight-words';
import { partyOfEntries, isPurchase, takenBackEntries } from '../../areas/reports/domain/partyOfEntry';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightShared } from '../../locales/areas/insight-shared';

export const VENDOR_CHURN_ALGO: AlgorithmDefinition = {
  id: 'ops_vendor_churn',
  get name() { return insightWords.t('vendorChurn.vendorChurnGhosting'); },
  domain: 'operations',
  tags: ['Vendors', 'AP', 'Operations', 'Risk'],
  get description() { return insightWords.t('vendorChurn.identifiesVendorsWerePreviouslyPaid'); },
  inputs: [
    {
      key: 'inactivityDays',
      get label() { return insightWords.t('vendorChurn.inactivityThresholdDays'); },
      min: 30,
      max: 180,
      step: 15,
      defaultValue: 90
    }
  ],
  compute: (ctx, inputs: { "inactivityDays": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const inactivityDays = inputs['inactivityDays'] ?? 90;
    const now = parseLocalDate(ctx.asOfDate).getTime();
    
    // Group transactions by Payee/Description
    const vendorHistory: Record<string, number[]> = {};
    
    const byId = new Map(accounts.map(a => [a.id, a]));
    const partyOf = partyOfEntries('vendor', ctx.entities, transactions);
    const takenBack = takenBackEntries(transactions);
    transactions.forEach(tx => {
      // only what was bought: a sale, a transfer or an entry that was taken back says nothing about a supplier
      if (!isPostable(tx) || takenBack.has(tx.id)) return;
      const bought = tx.lines.reduce((sum, l) => (isPurchase(byId.get(l.accountId)) ? sum + lineAmount(l, tx, ctx.reportingCurrency) : sum), 0);
      if (bought <= 0) return;
      const name = partyOf(tx);
      if (!name || name.toLowerCase() === 'unknown') return;
      
      const txTime = parseLocalDate(tx.date).getTime();
      
      if (!vendorHistory[name]) {
        vendorHistory[name] = [];
      }
      vendorHistory[name].push(txTime);
    });
    
    let activeVendors = 0;
    let churnedVendors = 0;
    let singleUseVendors = 0;
    
    // Determine the status of each vendor
    const churnRiskScores: Array<{name: string, daysSince: number, txCount: number}> = [];
    
    Object.keys(vendorHistory).forEach(name => {
      const history = vendorHistory[name].sort((a, b) => a - b);
      
      if (history.length <= 2) {
        singleUseVendors++;
        return; // Need a history to establish a pattern
      }
      
      const lastTxTime = history[history.length - 1];
      const daysSinceLast = (now - lastTxTime) / (1000 * 60 * 60 * 24);
      
      // Was there a regular cadence?
      // Find average gap
      let totalGap = 0;
      for (let i = 1; i < history.length; i++) {
        totalGap += (history[i] - history[i-1]);
      }
      const avgGapMs = totalGap / (history.length - 1);
      const avgGapDays = avgGapMs / (1000 * 60 * 60 * 24);
      
      // If the vendor usually bills every ~30 days, and it's been > 90 days
      if (daysSinceLast > Math.max(avgGapDays * 2, inactivityDays)) {
        churnedVendors++;
        churnRiskScores.push({
          name,
          daysSince: daysSinceLast,
          txCount: history.length
        });
      } else {
        activeVendors++;
      }
    });
    
    // Sort churned by txCount (highest history first)
    churnRiskScores.sort((a, b) => b.txCount - a.txCount);
    
    const insights = [];
    insights.push(insightWords.t('vendorChurn.analyzedUniquePayeesVendors', { count: Object.keys(vendorHistory).length }));
    
    if (churnedVendors > 0) {
      insights.push(insightWords.t('vendorChurn.detectedVendorsEstablishedRecurringBilling', { churnedVendors, inactivityDays }));
      const topChurn = churnRiskScores.slice(0, 3);
      insights.push(insightWords.t('vendorChurn.topSilentVendors', { topChurn: topChurn.map(v => insightShared.t('vendorChurn.daysAgo', { name: v.name, daysSince: Math.round(v.daysSince) })).join(', ') }));
    } else {
      insights.push(insightWords.t('vendorChurn.noRegularVendorsHaveExceeded', { inactivityDays }));
    }

    const chartData = [
      { Category: insightWords.t('vendorChurn.activeRecurring'), Count: activeVendors },
      { Category: 'Silent / Churned', Count: churnedVendors },
      { Category: 'One-off / Irregular', Count: singleUseVendors }
    ];

    return {
      metrics: [
        { label: insightWords.t('vendorChurn.activeVendors'), value: activeVendors },
        { label: insightWords.t('vendorChurn.silentVendors'), value: churnedVendors, color: churnedVendors > 0 ? 'text-amber-500' : 'text-slate-500' },
        { label: insightWords.t('vendorChurn.topSilentGap'), value: `${Math.round(Math.max(0, ...churnRiskScores.map(v => v.daysSince)))}d` }
      ],
      charts: [
        {
          config: {
            xKey: 'Category',
            yKeys: [
              { key: 'Count', name: insightWords.t('vendorChurn.vendorCount'), color: '#8b5cf6', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights
    };
  }
};
