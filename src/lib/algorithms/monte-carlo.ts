import { resolveAccountRole } from '../accountUtils';
import { formatCurrency } from '../../lib/moneyFormat';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { AlgorithmDefinition } from './types';
import { standardDeviation, mean } from './math';
import { isPostable, isCashAccount, lineAmount } from '../txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const MONTE_CARLO_ALGO: AlgorithmDefinition = {
  id: 'planning_4',
  get name() { return insightWords.t('monteCarlo.monteCarloCashFlowSimulation'); },
  domain: 'planning',
  tags: ['Forecasting', 'Stochastic', 'Probability', 'Risk'],
  get description() { return insightWords.t('monteCarlo.simulates10000PotentialFinancial'); },
  inputs: [
    {
      key: 'simulationDays',
      get label() { return insightWords.t('monteCarlo.simulationHorizonDays'); },
      min: 30,
      max: 365,
      step: 15,
      defaultValue: 90
    },
    {
      key: 'iterations',
      get label() { return insightWords.t('monteCarlo.simulationsX100'); },
      min: 10,
      max: 100,
      step: 10,
      defaultValue: 50 // 5000 iterations
    }
  ],
  compute: (ctx, inputs: { "simulationDays": number; "iterations": number; [key: string]: unknown }) => {
    const { transactions, accounts } = ctx;
    const horizon = inputs.simulationDays ?? 90;
    const runs = (inputs.iterations ?? 50) * 100;
    
    // Group historical transactions by day
    const dailyNet: Record<string, number> = {};
    let currentCashCents = 0;

    // Isolate authentic Cash and Cash Equivalent accounts
    accounts.forEach(acc => {
      if (resolveAccountRole(acc) === 'cash' || isCashAccount(acc)) {
        currentCashCents += acc.balanceCents || 0;
      }
    });

    transactions.forEach(t => {
      if (!isPostable(t)) return;
      const dateKey = t.date.split('T')[0];
      
      // Net cash flow is strictly the movement in Cash accounts
      let netImpact = 0;
      let hasCashMovement = false;
      t.lines.forEach(l => {
        const acc = accounts.find(a => a.id === l.accountId);
        if (acc && (resolveAccountRole(acc) === 'cash' || isCashAccount(acc))) {
          hasCashMovement = true;
          netImpact += lineAmount(l, t, ctx.reportingCurrency); // Debits increase cash (positive), credits decrease cash (negative)
        }
      });
      
      // Non-cash transactions (e.g. depreciation, equity swaps) have exactly zero cash impact
      if (hasCashMovement) {
        if (dailyNet[dateKey] === undefined) dailyNet[dateKey] = 0;
        dailyNet[dateKey] += netImpact;
      }
    });

    const historicalDailyFlows = Object.values(dailyNet);
    
    if (historicalDailyFlows.length < 5) {
      return {
        metrics: [
          { label: insightWords.t('assetAmortizer.status'), value: insightWords.t('assetAmortizer.insufficientData'), color: 'red' }
        ],
        charts: [],
        insights: [
          insightWords.t('monteCarlo.monteCarloEngineRequiresLeast')
        ]
      };
    }

    const muCents = mean(historicalDailyFlows);
    const sigmaCents = standardDeviation(historicalDailyFlows);

    let exhaustionCount = 0;
    const endBalances: number[] = [];
    const chartPercentiles: { day: number; p10: number; p50: number; p90: number }[] = [];
    // minor -> major in the book's own scale (a fixed /100 drew yen at a hundredth of its size)
    const digits = currencyDigits(ctx.reportingCurrency);
    const majorOf = (minor: number) => Number(((Number(minor) || 0) / 10 ** digits).toFixed(digits));

    // Pre-allocate matrix for charting
    const dayMatrix: number[][] = Array(horizon).fill(0).map(() => []);

    for (let run = 0; run < runs; run++) {
      let runCash = currentCashCents;
      let exhausted = false;
      for (let day = 0; day < horizon; day++) {
        // Box-Muller transform for normal distribution
        let u = 0, v = 0;
        while(u === 0) u = Math.random();
        while(v === 0) v = Math.random();
        const z = Math.sqrt( -2.0 * Math.log( u ) ) * Math.cos( 2.0 * Math.PI * v );
        
        const dailyShock = muCents + (sigmaCents * z);
        runCash += dailyShock;
        
        if (runCash <= 0 && !exhausted) {
          exhausted = true;
          exhaustionCount++;
        }
        dayMatrix[day].push(runCash);
      }
      endBalances.push(runCash);
    }

    const sortFn = (a: number, b: number) => a - b;

    for (let day = 0; day < horizon; day++) {
      const sorted = dayMatrix[day].sort(sortFn);
      chartPercentiles.push({
        day,
        // the chart plots major units of the book's currency — including whole yen and millefils
        p10: majorOf(sorted[Math.floor(runs * 0.1)]),
        p50: majorOf(sorted[Math.floor(runs * 0.5)]),
        p90: majorOf(sorted[Math.floor(runs * 0.9)])
      });
    }

    endBalances.sort(sortFn);
    const medianEndCents = endBalances[Math.floor(runs * 0.5)];
    const p10EndCents = endBalances[Math.floor(runs * 0.1)];
    const probabilityOfRuin = (exhaustionCount / runs) * 100;

    return {
      metrics: [
        { label: insightWords.t('monteCarlo.riskExhaustionRuin'), value: `${probabilityOfRuin.toFixed(2)}%`, trend: probabilityOfRuin < 10 ? 'positive' : 'negative', color: probabilityOfRuin < 10 ? 'green' : 'red' },
        { label: insightWords.t('monteCarlo.medianEndingCash'), value: `${formatCurrency(medianEndCents, ctx.reportingCurrency)}` },
        { label: insightWords.t('monteCarlo.10thPercentileWorstCase'), value: `${formatCurrency(p10EndCents, ctx.reportingCurrency)}` }
      ],
      charts: [
        {
          config: {
            xKey: 'day',
            yKeys: [
              { key: 'p90', color: '#10b981', name: insightWords.t('monteCarlo.optimistic90th') },
              { key: 'p50', color: '#6366f1', name: insightWords.t('monteCarlo.expected50th') },
              { key: 'p10', color: '#ef4444', name: insightWords.t('monteCarlo.pessimistic10th') }
            ]
          },
          data: chartPercentiles
        }
      ],
      insights: [
        insightWords.t('monteCarlo.runningProbabilisticFuturesThereChance', { runs: runs.toLocaleString(), probabilityOfRuin: probabilityOfRuin.toFixed(1), horizon }),
        muCents > 0 ? insightWords.t('monteCarlo.historicalDailyDriftPositiveDay', { amount: formatCurrency(Math.abs(muCents), ctx.reportingCurrency), amount2: formatCurrency(sigmaCents, ctx.reportingCurrency) }) : insightWords.t('monteCarlo.historicalDailyDriftNegativeDay', { amount: formatCurrency(Math.abs(muCents), ctx.reportingCurrency), amount2: formatCurrency(sigmaCents, ctx.reportingCurrency) }),
        probabilityOfRuin > 20 ? insightWords.t('monteCarlo.urgentStructuralCashFlowDeficit') : insightWords.t('monteCarlo.cashReservesAppearResilientAgainst')
      ]
    };
  }
};
