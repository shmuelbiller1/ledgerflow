import { resolveAccountRole } from '../accountUtils';
import { formatCurrency } from '../../lib/moneyFormat';
import { AlgorithmDefinition, AlgoResult } from './types';
import { insightWords } from '../../locales/areas/insight-words';

export const INTEREST_RATE_SENSITIVITY_ALGO: AlgorithmDefinition = {
  id: 'treasury_2',
  get name() { return insightWords.t('interestRateSensitivity.interestRateSensitivityGapAnalysis'); },
  domain: 'treasury',
  tags: ['Interest', 'Rates', 'Treasury', 'Risk', 'Debt'],
  get description() { return insightWords.t('interestRateSensitivity.evaluatesImpactSuddenChangeInterest'); },
  inputs: [
    { key: 'rateShockBps', get label() { return insightWords.t('interestRateSensitivity.rateShockBasisPoints'); }, min: -500, max: 500, step: 25, defaultValue: 100 }
  ],
  compute: (ctx, inputs: { "rateShockBps": number; [key: string]: unknown }): AlgoResult => {
    const { accounts } = ctx;
    const rateShock = (inputs.rateShockBps ?? 100) / 10000;

    // For this simple simulation, we look for accounts that might be rate-sensitive
    let rsa = 0; // Rate Sensitive Assets
    let rsl = 0; // Rate Sensitive Liabilities

    accounts.forEach(acc => {
      const type = (acc.type || '').toLowerCase();
      const name = (acc.name || '').toLowerCase();
      const bal = acc.balanceCents || 0;

      // Simplistic identification of variable rate items
      const role = resolveAccountRole(acc);
      if (type === 'asset' && (role === 'cash' || name.includes('market') || name.includes('variable'))) {
         rsa += bal;
      } else if (type === 'liability' && (name.includes('variable') || name.includes('line of credit') || name.includes('revolver'))) {
         rsl += Math.abs(bal);
      }
    });

    if (rsa === 0 && rsl === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('interestRateSensitivity.noRateSensitiveItemsFound') }],
        charts: [],
        insights: [insightWords.t('interestRateSensitivity.noVariableRateAssetsE')]
      };
    }

    const gap = rsa - rsl;
    const nmiImpact = gap * rateShock;

    const chartData = [
       { Category: insightWords.t('interestRateSensitivity.rateSensitiveAssets'), Balance: rsa / 100 },
       { Category: insightWords.t('interestRateSensitivity.rateSensitiveLiab'), Balance: -rsl / 100 },
       { Category: insightWords.t('interestRateSensitivity.netGap'), Balance: gap / 100 }
    ];

    let impactColor = 'gray';
    let impactTrend = 'neutral';
    if (nmiImpact > 0) { impactColor = 'green'; impactTrend = 'positive'; }
    else if (nmiImpact < 0) { impactColor = 'red'; impactTrend = 'negative'; }

    return {
      metrics: [
        { label: insightWords.t('interestRateSensitivity.netInterestGap'), value: `${formatCurrency(gap, ctx.reportingCurrency)}` },
        { label: insightWords.t('interestRateSensitivity.netIncomeImpactAnnualized'), value: `${formatCurrency(nmiImpact, ctx.reportingCurrency)}`, color: impactColor, trend: impactTrend }
      ],
      charts: [
        {
          config: {
            xKey: 'Category',
            yKeys: [{ key: 'Balance', name: insightWords.t('interestRateSensitivity.balance'), color: '#6366f1', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        gap > 0 ? insightWords.t('interestRateSensitivity.entityHasNetInterestGap', { amount: formatCurrency(gap, ctx.reportingCurrency) }) : insightWords.t('interestRateSensitivity.entityHasNetInterestGap2', { amount: formatCurrency(gap, ctx.reportingCurrency) }),
        insightWords.t('interestRateSensitivity.bpsParallelShiftInterestRates', { rateShockBps: inputs.rateShockBps, rateShock: rateShock * 100, amount: formatCurrency(nmiImpact, ctx.reportingCurrency) }),
        nmiImpact < 0 ? insightWords.t('interestRateSensitivity.considerEnteringInterestRateSwaps') : insightWords.t('interestRateSensitivity.entityPositionedBenefitFromRate')
      ]
    };
  }
};
