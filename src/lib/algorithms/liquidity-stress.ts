import { minorToMajor } from '../currencyMinorUnits';
import { resolveAccountRole } from '../accountUtils';
import { AlgorithmDefinition, AlgoResult } from './types';
import { parseLocalDate } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const LIQUIDITY_STRESS_ALGO: AlgorithmDefinition = {
  id: 'planning_5',
  get name() { return insightWords.t('liquidityStress.baselIiiLiquidityStressTest'); },
  domain: 'planning',
  tags: ['Liquidity', 'Stress Test', 'Treasury', 'Solvency'],
  get description() { return insightWords.t('liquidityStress.simulates30DaySevereMarket'); },
  inputs: [
    { key: 'haircutPct', get label() { return insightWords.t('liquidityStress.receivablesHaircut'); }, min: 0, max: 100, step: 5, defaultValue: 30 },
    { key: 'outflowShockPct', get label() { return insightWords.t('liquidityStress.unplannedOutflowShock'); }, min: 0, max: 50, step: 5, defaultValue: 15 }
  ],
  compute: (ctx, inputs: { "haircutPct": number; "outflowShockPct": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const haircut = (inputs.haircutPct ?? 30) / 100;
    const shock = (inputs.outflowShockPct ?? 15) / 100;

    let cash = 0;
    let receivables = 0;
    let currentLiabilities = 0;

    // Accounts
    accounts.forEach(acc => {
       const role = resolveAccountRole(acc);
       const bal = acc.balanceCents || 0;

       if (role === 'cash') {
          cash += bal;
       } else if (role === 'ar') {
          receivables += bal;
       } else if (role === 'ap' || (acc.type === 'liability' && ((acc.category || '').toLowerCase().includes('current') || (acc.name || '').toLowerCase().includes('current') || (acc.category || '').toLowerCase().includes('short')))) {
          currentLiabilities += Math.abs(bal);
       }
    });

    // Approximate monthly outflow
    let totalOutflow = 0;
    let minDate = new Date();
    let maxDate = new Date(0);

    transactions.forEach(t => {
       if (!isPostable(t)) return;
       const d = parseLocalDate(t.date);
       if (d < minDate) minDate = d;
       if (d > maxDate) maxDate = d;

       t.lines.forEach(l => {
          const acc = accounts.find(a => a.id === l.accountId);
          if (acc) {
             const catLower = (acc.category || '').toLowerCase();
             if (acc.type === 'expense' || acc.type === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense' || catLower === 'direct costs') {
                totalOutflow += Math.abs(lineAmount(l, t, ctx.reportingCurrency));
             }
          }
       });
    });

    const msDiff = maxDate.getTime() - minDate.getTime();
    const months = msDiff > 0 ? (msDiff / (1000 * 60 * 60 * 24 * 30)) : 1;
    const averageMonthlyOutflow = (totalOutflow / Math.max(1, months));

    // Stress Test Math
    const hqla = cash + (receivables * (1 - haircut)); // High Quality Liquid Assets
    const stressedOutflows = currentLiabilities + (averageMonthlyOutflow * shock);
    
    if (stressedOutflows <= 0) { // nothing owed and nothing spent: there is no ratio, and no shortfall to warn about
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('cashRunway.noData') }],
        charts: [],
        insights: [insightWords.t('liquidityStress.nothingOwedYet')],
      };
    }
    const lcr = (hqla / stressedOutflows) * 100;
    const currentRatio = currentLiabilities > 0 ? ((cash + receivables) / currentLiabilities) : 0;

    const chartData = [
       { category: insightWords.t('liquidityStress.availableLiquidityHqla'), Nominal: minorToMajor(cash + receivables, ctx.reportingCurrency), Stressed: minorToMajor(hqla, ctx.reportingCurrency) },
       { category: insightWords.t('liquidityStress.requiredFunding30Day'), Nominal: minorToMajor(currentLiabilities, ctx.reportingCurrency), Stressed: minorToMajor(stressedOutflows, ctx.reportingCurrency) }
    ];

    let lcrStatus = 'Deficient';
    let lcrColor = 'red';
    if (lcr >= 100) {
      lcrStatus = insightWords.t('liquidityStress.fullyFundedSurvives');
      lcrColor = 'green';
    } else if (lcr >= 80) {
      lcrStatus = insightWords.t('benfordsLaw.marginalMonitor');
      lcrColor = 'orange';
    }

    return {
      metrics: [
        { label: insightWords.t('liquidityStress.liquidityCoverageRatio'), value: `${lcr.toFixed(1)}%`, color: lcrColor },
        { label: insightWords.t('liquidityStress.stressTestResult'), value: lcrStatus, color: lcrColor },
        { label: insightWords.t('liquidityStress.currentRatio'), value: currentRatio.toFixed(2) }
      ],
      charts: [
        {
          config: {
            xKey: 'category',
            yKeys: [
              { key: 'Nominal', name: insightWords.t('liquidityStress.standard'), color: '#94a3b8', type: 'bar' },
              { key: 'Stressed', name: insightWords.t('liquidityStress.stressedEnvironment'), color: lcr >= 100 ? '#10b981' : '#ef4444', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('liquidityStress.subjectedBalanceSheetHaircutReceivables', { haircutPct: inputs.haircutPct, outflowShockPct: inputs.outflowShockPct }),
        insightWords.t('liquidityStress.liquidityCoverageRatioLcrUnder', { lcr: lcr.toFixed(1) }),
        lcr >= 100 ? insightWords.t('liquidityStress.treasuryReservesStructurallySoundCapable') : insightWords.t('liquidityStress.criticalEntityWouldDefaultShort')
      ]
    };
  }
};
