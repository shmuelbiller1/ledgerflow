import { AlgorithmDefinition, AlgoResult } from './types';
import { openingDebitCents } from '../accountUtils';
import { chosenKind } from '../../areas/accounting/domain/accountKind';
import type { ChartAccount } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightWords } from '../../locales/areas/insight-words';
import { entriesOfLastDays } from '../../areas/reports/domain/bookRatios';

const isStock = (acc: ChartAccount) => (chosenKind(acc) ? chosenKind(acc) === 'inventory' : `${acc.category || ''} ${acc.name || ''}`.toLowerCase().includes('inventory'));

export const CASH_CONVERSION_CYCLE_ALGO: AlgorithmDefinition = {
  id: 'ops_1',
  get name() { return insightWords.t('cashConversionCycle.cashConversionCycleCcc'); },
  domain: 'operations',
  tags: ['Working Capital', 'Efficiency', 'Inventory', 'Receivables', 'Payables'],
  get description() { return insightWords.t('cashConversionCycle.calculatesDaysTakesConvertResource'); },
  inputs: [
    { key: 'annualizationDays', get label() { return insightWords.t('cashConversionCycle.annualizationFactorDays'); }, min: 30, max: 365, step: 1, defaultValue: 365 }
  ],
  compute: (ctx, inputs: { "annualizationDays": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts, accounting } = ctx;
    const periodDays = inputs.annualizationDays ?? 365;

    const accountBalances: Record<string, number> = {};
    const hasTransactions = transactions.some(tx => isPostable(tx));
    accounts.forEach(acc => {
      // N-13: the opening balance is in the account's own direction; the sums below are debit-positive
      accountBalances[acc.id] = hasTransactions ? openingDebitCents(acc) : (acc.balanceCents ?? acc.openingBalanceCents ?? 0);
    });

    const sourceTransactionIds = new Set<string>();

    // Cost of Goods Sold and Revenue
    let cogs = 0;
    let revenue = 0;

    // the balances come from every entry; sales and costs only from the days they are compared with
    const inPeriod = new Set(entriesOfLastDays(transactions, ctx.asOfDate, periodDays));
    transactions.forEach(tx => {
       if (!isPostable(tx)) return;
       let hasRelevantLine = false;
       tx.lines.forEach(l => {
          const amt = lineAmount(l, tx, ctx.reportingCurrency);
          accountBalances[l.accountId] = (accountBalances[l.accountId] || 0) + amt;
          
          if (inPeriod.has(tx) && accounting.isCOGS(l.accountId)) {
            // PR-054: COGS is a debit (positive); a reversal credit reduces it.
            cogs += amt;
            hasRelevantLine = true;
          }
          if (inPeriod.has(tx) && accounting.isRevenue(l.accountId)) {
            // PR-054: revenue is a credit (negative); negate so credit notes reduce revenue.
            revenue += -amt;
            hasRelevantLine = true;
          }
          const acc = accounts.find(a => a.id === l.accountId);
          const isInventory = acc && accounting.isAsset(acc.id) && isStock(acc);
          if (isInventory || accounting.isAR(l.accountId) || accounting.isAP(l.accountId)) {
            hasRelevantLine = true;
          }
       });
       if (hasRelevantLine) sourceTransactionIds.add(tx.id);
    });

    // Derive ending balances
    let inventory = 0;
    let ar = 0;
    let ap = 0;

    accounts.forEach(acc => {
      const bal = accountBalances[acc.id] || 0;
      const isInventory = accounting.isAsset(acc.id) && isStock(acc);

      if (isInventory) inventory += bal;
      else if (accounting.isAR(acc.id)) ar += bal;
      else if (accounting.isAP(acc.id)) ap += -bal; // Liability balance is credit-normal
    });

    if (cogs === 0 || revenue === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('cashConversionCycle.missingPLData') }],
        charts: [],
        insights: [insightWords.t('cashConversionCycle.cccCalculationRequiresNonZero')]
      };
    }

    const avgInventory = inventory; // Assuming ending = average for this point-in-time calculation
    const avgAR = ar;
    const avgAP = ap;

    // Days Inventory Outstanding (DIO) = (Avg Inventory / COGS) * 365
    const dio = cogs > 0 ? (avgInventory / cogs) * periodDays : 0;
    
    // Days Sales Outstanding (DSO) = (Avg AR / Revenue) * 365
    const dso = revenue > 0 ? (avgAR / revenue) * periodDays : 0;
    
    // Days Payable Outstanding (DPO) = (Avg AP / COGS) * 365
    const dpo = cogs > 0 ? (avgAP / cogs) * periodDays : 0;

    const ccc = dio + dso - dpo;

    const chartData = [
       { Metric: insightWords.t('cashConversionCycle.daysInventoryDio'), Days: Number.parseFloat(dio.toFixed(1)) },
       { Metric: insightWords.t('cashConversionCycle.daysSalesDso'), Days: Number.parseFloat(dso.toFixed(1)) },
       { Metric: insightWords.t('cashConversionCycle.daysPayableDpo'), Days: -Number.parseFloat(dpo.toFixed(1)) } // Negative as it offsets
    ];

    let cccColor = 'green';
    let cccTrend = 'positive';
    if (ccc > 90) { cccColor = 'red'; cccTrend = 'negative'; }
    else if (ccc > 45) { cccColor = 'orange'; cccTrend = 'neutral'; }

    return {
      metrics: [
        { label: insightWords.t('cashConversionCycle.cashConversionCycle'), value: `${Math.round(ccc)} Days`, color: cccColor, trend: cccTrend },
        { label: insightWords.t('cashConversionCycle.dioInventory'), value: `${Math.round(dio)} Days` },
        { label: insightWords.t('cashConversionCycle.dsoReceivables'), value: `${Math.round(dso)} Days` },
        { label: insightWords.t('cashConversionCycle.dpoPayables'), value: `${Math.round(dpo)} Days` }
      ],
      charts: [
        {
          config: {
            xKey: 'Metric',
            yKeys: [{ key: 'Days', name: insightWords.t('cashConversionCycle.daysImpact'), color: '#3b82f6', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('cashConversionCycle.entityTakesApproximatelyDaysConvert', { ccc: Math.round(ccc) }),
        insightWords.t('cashConversionCycle.capitalTiedUpInventoryDays', { dio: Math.round(dio), dso: Math.round(dso) }),
        insightWords.t('cashConversionCycle.entityDefersItsOwnPayments', { dpo: Math.round(dpo) }),
        ccc < 0 ? insightWords.t('cashConversionCycle.excellentNegativeCccMeansSuppliers') : insightWords.t('cashConversionCycle.monitorReceivablesCollectionInventoryTurnover')
      ],
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
