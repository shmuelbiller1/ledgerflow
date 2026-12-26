import { AlgorithmDefinition, AlgoResult } from './types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightWords } from '../../locales/areas/insight-words';
import { entriesOfLastDays, profitInAccounts } from '../../areas/reports/domain/bookRatios';

export const DUPONT_ANALYSIS_ALGO: AlgorithmDefinition = {
  id: 'valuation_3',
  get name() { return insightWords.t('dupontAnalysis.dupontRoeDecomposition'); },
  domain: 'valuation',
  tags: ['DuPont', 'ROE', 'Profitability', 'Efficiency', 'Leverage'],
  get description() { return insightWords.t('dupontAnalysis.deconstructsReturnEquityRoeInto'); },
  inputs: [],
  compute: (ctx, _inputs): AlgoResult => {
    const { transactions, accounts, accounting } = ctx;
    let revenue = 0;
    let netIncome = 0;
    let totalAssets = 0;
    let equity = 0;

    // Use accounts for assets and equity
    accounts.forEach(acc => {
      const bal = acc.balanceCents || 0;

      if (accounting.isAsset(acc.id)) {
        totalAssets += bal;
      } else if (accounting.isEquity(acc.id)) {
        equity += bal; // a balance is kept in the account's own direction
      }
    });

    equity += profitInAccounts(accounts); // as on the balance sheet: the owners' share includes the profit so far

    // a year's revenue and net income: every one of these ratios is a yearly one
    entriesOfLastDays(transactions, ctx.asOfDate, 365).forEach(tx => {
       if (!isPostable(tx)) return;
       tx.lines.forEach(l => {
          const amt = lineAmount(l, tx, ctx.reportingCurrency);
          if (accounting.isRevenue(l.accountId)) {
             // PR-054: revenue lines are credits (negative); negate so sales add and credit notes/reversals subtract.
             revenue += -amt;
             netIncome += -amt;
          } else if (accounting.isExpense(l.accountId) || accounting.isCOGS(l.accountId)) {
             // Expenses/COGS are debits (positive); a reversal credit reduces them.
             netIncome -= amt;
          }
       });
    });

    if (equity === 0 || totalAssets === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('dupontAnalysis.insufficientBalanceSheet') }],
        charts: [],
        insights: [insightWords.t('dupontAnalysis.dupontAnalysisRequiresNonZero')]
      };
    }

    // DuPont Factors
    const profitMargin = revenue > 0 ? (netIncome / revenue) : 0;
    const assetTurnover = totalAssets > 0 ? (revenue / totalAssets) : 0;
    const equityMultiplier = equity > 0 ? (totalAssets / equity) : 0;
    
    // ROE = Profit Margin * Asset Turnover * Equity Multiplier
    const roe = profitMargin * assetTurnover * equityMultiplier;

    const chartData = [
       { Component: insightWords.t('dupontAnalysis.profitMargin'), Value: Number.parseFloat((profitMargin * 100).toFixed(2)) },
       { Component: insightWords.t('dupontAnalysis.assetTurnover'), Value: Number.parseFloat((assetTurnover * 100).toFixed(2)) },
       { Component: insightWords.t('dupontAnalysis.equityMultiplier'), Value: Number.parseFloat((equityMultiplier * 100).toFixed(2)) }
    ];

    let roeColor: string;
    let roeTrend = 'neutral';
    if (roe > 0.15) { roeColor = 'text-green-500'; roeTrend = 'positive'; }
    else if (roe < 0.05) { roeColor = 'text-red-500'; roeTrend = 'negative'; }
    else { roeColor = 'text-blue-500'; }

    return {
      metrics: [
        { label: insightWords.t('dupontAnalysis.returnEquityRoe'), value: `${(roe * 100).toFixed(2)}%`, color: roeColor, trend: roeTrend },
        { label: insightWords.t('dupontAnalysis.netProfitMargin'), value: `${(profitMargin * 100).toFixed(2)}%` },
        { label: insightWords.t('dupontAnalysis.assetTurnover'), value: `${assetTurnover.toFixed(2)}x` },
        { label: insightWords.t('dupontAnalysis.equityMultiplierLeverage'), value: `${equityMultiplier.toFixed(2)}x` }
      ],
      charts: [
        {
          config: {
            xKey: 'Component',
            yKeys: [{ key: 'Value', name: insightWords.t('dupontAnalysis.driverMagnitude'), color: '#10b981', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('dupontAnalysis.returnEquityRoeStands', { roe: (roe * 100).toFixed(2) }),
        insightWords.t('dupontAnalysis.decompositionShowsProfitMarginAsset', { profitMargin: (profitMargin * 100).toFixed(2), assetTurnover: assetTurnover.toFixed(2), equityMultiplier: equityMultiplier.toFixed(2) }),
        equityMultiplier > 2 ? insightWords.t('dupontAnalysis.noteHighEquityMultiplier2') : insightWords.t('dupontAnalysis.leverageConservativeSuggestingRoeDriven')
      ]
    };
  }
};
