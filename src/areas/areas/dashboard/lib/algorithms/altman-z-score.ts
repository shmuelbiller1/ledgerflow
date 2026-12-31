import { AlgorithmDefinition } from './types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightWords } from '../../locales/areas/insight-words';
import { entriesOfLastDays, profitInAccounts } from '../../areas/reports/domain/bookRatios';

export const ALTMAN_Z_SCORE_ALGO: AlgorithmDefinition = {
  id: 'valuation_2',
  get name() { return insightWords.t('altmanZScore.altmanZScoreSolvencyRisk'); },
  domain: 'finance',
  tags: ['Solvency', 'Risk', 'Bankruptcy', 'Z-Score'],
  get description() { return insightWords.t('altmanZScore.calculatesAltmanZScorePredict'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions, accounts, accounting } = ctx;
    
    let totalAssets = 0;
    let totalLiabilities = 0;
    let currentAssets = 0;
    let currentLiabilities = 0;
    let retainedEarnings = 0;
    let equity = 0;

    accounts.forEach(acc => {
      const cat = acc.category?.toLowerCase() || '';
      const name = acc.name?.toLowerCase() || '';
      const bal = acc.balanceCents || 0;

      if (accounting.isAsset(acc.id)) {
        totalAssets += bal;
        if (accounting.isCash(acc.id) || accounting.isAR(acc.id) || cat.includes('current') || name.includes('current')) {
          currentAssets += bal;
        }
      } else if (accounting.isLiability(acc.id)) {
        totalLiabilities += bal;
        if (accounting.isAP(acc.id) || cat.includes('current') || name.includes('current') || cat.includes('short') || name.includes('short')) {
          currentLiabilities += bal;
        }
      } else if (accounting.isEquity(acc.id)) {
        equity += bal; // a balance is kept in the account's own direction
        if (cat.includes('retained') || name.includes('retained')) {
          retainedEarnings += bal;
        }
      }
    });
    const profit = profitInAccounts(accounts); // earned and not yet closed to retained earnings
    equity += profit;
    retainedEarnings += profit;

    // EBIT from the posted lines, each with its own sign (AUD-19): revenue is a credit (negative), so a sale adds
    // and its reversal (a debit) takes it away again; costs are debits, so a cost subtracts and its reversal adds
    // back. Interest and income tax are left out (earnings before interest and taxes), found by the account's name
    // or category — an expense account's type is only ever "expense".
    const beforeInterestAndTax = (accountId: string) => {
      const acc = accounts.find(a => a.id === accountId);
      const words = `${acc?.name || ''} ${acc?.category || ''}`.toLowerCase();
      return !/\binterest\b|income tax|tax expense|corporate tax/.test(words);
    };
    let ebit = 0; // of a year, as the formula has it
    entriesOfLastDays(transactions, ctx.asOfDate, 365).forEach(t => {
      if (!isPostable(t)) return;
      t.lines.forEach(l => {
        const amt = lineAmount(l, t, ctx.reportingCurrency);
        if (accounting.isRevenue(l.accountId)) {
          ebit -= amt;
        } else if ((accounting.isExpense(l.accountId) || accounting.isCOGS(l.accountId)) && beforeInterestAndTax(l.accountId)) {
          ebit -= amt;
        }
      });
    });

    if (totalAssets <= 0) {
      return {
        metrics: [
          { label: 'Z-Score', value: 'N/A' }
        ],
        charts: [],
        insights: [insightWords.t('altmanZScore.totalAssetsZeroNegativeAltman')]
      };
    }

    const safeTotalAssets = Math.max(totalAssets, 1);
    const workingCapital = currentAssets - currentLiabilities;
    const t1 = workingCapital / safeTotalAssets;
    const t2 = retainedEarnings / safeTotalAssets;
    const t3 = ebit / safeTotalAssets;
    // For T4 we need Market Value of Equity / Total Liabilities. 
    // We'll use Book Value of Equity for private companies formula: Z' = 0.717T1 + 0.847T2 + 3.107T3 + 0.420T4 + 0.998T5 (where T5 is Sales / Total Assets)
    // Actually the standard private model: Z' = 6.56(T1) + 3.26(T2) + 6.72(T3) + 1.05(T4)
    const t4 = totalLiabilities === 0 ? 1 : equity / totalLiabilities;
    
    const zScore = (6.56 * t1) + (3.26 * t2) + (6.72 * t3) + (1.05 * t4);

    let zone: string;
    let color: string;
    let trend: string;
    
    if (zScore > 2.9) {
      zone = insightWords.t('altmanZScore.safeZone');
      color = 'green';
      trend = 'positive';
    } else if (zScore > 1.23 && zScore <= 2.9) {
      zone = insightWords.t('altmanZScore.greyZone');
      color = 'orange';
      trend = 'neutral';
    } else {
      zone = insightWords.t('altmanZScore.distressZone');
      color = 'red';
      trend = 'negative';
    }

    return {
      metrics: [
        { label: insightWords.t('altmanZScore.altmanZScore'), value: zScore.toFixed(2), trend, color },
        { label: insightWords.t('altmanZScore.riskZone'), value: zone, color },
        { label: insightWords.t('altmanZScore.workingCapitalAssets'), value: (t1 * 100).toFixed(1) + '%' },
        { label: insightWords.t('altmanZScore.ebitAssets'), value: (t3 * 100).toFixed(1) + '%' }
      ],
      charts: [],
      insights: [
        insightWords.t('altmanZScore.entityScoredPlacing', { zScore: zScore.toFixed(2), zone }),
        zScore <= 1.23 ? insightWords.t('altmanZScore.criticalZScoreIndicatesHigh') : 
        zScore > 2.9 ? insightWords.t('altmanZScore.balanceSheetShowsStrongSolvency') :
        insightWords.t('altmanZScore.entityGreyZoneIndicatingMixed'),
        insightWords.t('altmanZScore.workingCapitalConstitutesTotalAssets', { t1: (t1 * 100).toFixed(1) })
      ]
    };
  }
};
