import { AlgorithmDefinition, AlgoResult } from './types';
import { isPostable, isOutflow, lineAmount } from '../../lib/txFilters';
import { convertMinorUnits, currencyDigits } from '../../lib/currencyMinorUnits';
import { insightWords } from '../../locales/areas/insight-words';

export const VENDOR_CONCENTRATION_ALGO: AlgorithmDefinition = {
  id: 'intelligence_4',
  get name() { return insightWords.t('vendorConcentration.vendorConcentrationRisk'); },
  domain: 'operations',
  tags: ['Risk', 'Supply Chain', 'Vendor', 'Concentration'],
  get description() { return insightWords.t('vendorConcentration.calculatesHerfindahlHirschmanIndexHhi'); },
  inputs: [
    { key: 'topN', get label() { return insightWords.t('vendorConcentration.topNVendorsAnalyze'); }, min: 3, max: 20, step: 1, defaultValue: 5 }
  ],
  compute: (ctx, inputs: { "topN": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const topN = inputs.topN ?? 5;
    const vendorSpend: Record<string, number> = {};
    let totalSpend = 0;

    transactions.forEach(tx => {
      if (!isPostable(tx)) return;

      // Look at expenses
      const isExpense = tx.lines.some(l => {
         const acc = accounts.find(a => a.id === l.accountId);
         if (!acc) return false;
         const catLower = (acc.category || '').toLowerCase();
         return acc.type === 'expense' || acc.type === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense' || catLower === 'direct costs';
      });

      if (isExpense || isOutflow(tx, accounts as unknown as import("../../types").ChartAccount[] | Map<string, import("../../types").ChartAccount> | undefined)) {
         const payee = (tx.payee || tx.description || 'Unknown Vendor').toUpperCase().trim();
         if (!vendorSpend[payee]) vendorSpend[payee] = 0;
         
         const expCents = tx.lines
           .filter(l => {
             const acc = accounts.find(a => a.id === l.accountId);
             if (!acc) return false;
             const catLower = (acc.category || '').toLowerCase();
             return acc.type === 'expense' || acc.type === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense';
           })
           .reduce((s, l) => s + Math.abs(lineAmount(l, tx, ctx.reportingCurrency)), 0) || Math.abs(convertMinorUnits(tx.totalAmountCents || 0, tx.exchangeRate || 1, tx.currency, ctx.reportingCurrency));

         const convertedAmt = expCents;
         vendorSpend[payee] += convertedAmt;
         totalSpend += convertedAmt;
      }
    });

    if (totalSpend === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('vendorConcentration.insufficientExpenseData') }],
        charts: [],
        insights: [insightWords.t('vendorConcentration.notEnoughOutgoingTransactionsCalculate')]
      };
    }

    const sortedVendors = Object.entries(vendorSpend).sort((a, b) => b[1] - a[1]);
    const digits = currencyDigits(ctx.reportingCurrency);
    // the chart plots the book's own major units (¥1,000 draws as 1000, not 10)
    const majorOf = (minor: number) => Number(((Number(minor) || 0) / 10 ** digits).toFixed(digits));
    const topVendors = sortedVendors.slice(0, topN);
    
    // Calculate HHI
    let hhi = 0;
    const chartData = [];
    let topNSpend = 0;

    sortedVendors.forEach(([vendor, spend], index) => {
      const marketShare = (spend / totalSpend) * 100; // currency-fixed: ratio (share of spend, a percent)
      hhi += (marketShare * marketShare);
      
      if (index < topN) {
        chartData.push({
          Vendor: vendor,
          'Share %': Number.parseFloat(marketShare.toFixed(1)),
          Spend: majorOf(spend)
        });
        topNSpend += spend;
      }
    });

    // Remainder
    if (sortedVendors.length > topN) {
      chartData.push({
        Vendor: insightWords.t('vendorConcentration.allOthers'),
        // currency-fixed: ratio (share of spend, a percent)
        'Share %': Number.parseFloat(((totalSpend - topNSpend) / totalSpend * 100).toFixed(1)),
        Spend: majorOf(totalSpend - topNSpend)
      });
    }

    // currency-fixed: ratio (share of spend, a percent)
    const topVendorReliance = topVendors.length > 0 ? (topVendors[0][1] / totalSpend) * 100 : 0;
    
    let hhiStatus = insightWords.t('vendorConcentration.lowRisk');
    let hhiColor = 'green';
    if (hhi > 2500) {
      hhiStatus = insightWords.t('vendorConcentration.highConcentrationRisk');
      hhiColor = 'red';
    } else if (hhi > 1500) {
      hhiStatus = insightWords.t('vendorConcentration.moderateConcentration');
      hhiColor = 'orange';
    }

    return {
      metrics: [
        { label: insightWords.t('vendorConcentration.hhiScoreOut10000'), value: Math.round(hhi).toString(), color: hhiColor },
        { label: insightWords.t('vendorConcentration.riskLevel'), value: hhiStatus, color: hhiColor },
        { label: insightWords.t('vendorConcentration.topVendorReliance'), value: `${topVendorReliance.toFixed(1)}%`, color: topVendorReliance > 30 ? 'red' : 'green' }
      ],
      charts: [
        {
          config: {
            xKey: 'Vendor',
            yKeys: [{ key: 'Share %', name: insightWords.t('vendorConcentration.walletShare'), color: '#8b5cf6', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('vendorConcentration.herfindahlHirschmanIndexHhiOperating', { hhi: Math.round(hhi) }),
        hhi > 2500 ? insightWords.t('vendorConcentration.criticalIndexExceeds2500') : insightWords.t('vendorConcentration.supplyChainShowsHealthyDistribution'),
        insightWords.t('vendorConcentration.largestSingleVendorAccountsAll', { topVendors: topVendors[0]?.[0] || 'N/A', topVendorReliance: topVendorReliance.toFixed(1) })
      ]
    };
  }
};
