import type { Transaction } from '../../types';
import { saysWhatFor } from '../../areas/reports/domain/partyOfEntry';
import { baseAbsoluteTotal } from '../txFilters';
import type { AlgoResultRow } from './types';
import { AlgorithmDefinition } from './types';
import { IsolationForest } from '../algorithms';
import { formatCurrency } from '../utils';
import { insightWords } from '../../locales/areas/insight-words';

function hashCategory(cat: string): number {
  let hash = 0;
  for (let i = 0; i < cat.length; i++) {
    hash = (hash << 5) - hash + cat.charCodeAt(i);
    hash |= 0; // NOSONAR: S7767 — intentional 32-bit wrap for hash/PRNG state; Math.trunc would break modular arithmetic
  }
  return Math.abs(hash % 1000) / 1000;
}

export const ISOLATION_FOREST_ALGO: AlgorithmDefinition = {
  id: 'forensics_isolation_forest',
  get name() { return insightWords.t('isolationForestAlgo.isolationForestAnomalyIsolation'); },
  domain: 'forensics',
  tags: ['isolation-forest', 'anomaly', 'unsupervised', 'fraud', 'outliers'],
  get description() { return insightWords.t('isolationForestAlgo.unsupervisedMultiDimensionalIsolationForest'); },
  inputs: [
    { key: 'trees', get label() { return insightWords.t('isolationForestAlgo.numberDecisionTrees'); }, min: 10, max: 200, step: 10, defaultValue: 100 },
    { key: 'threshold', get label() { return insightWords.t('isolationForestAlgo.anomalyContaminationThreshold'); }, min: 0.5, max: 0.95, step: 0.05, defaultValue: 0.65 }
  ],
  compute: (ctx, inputs: { "trees": number; "threshold": number; [key: string]: unknown }) => {
    const { transactions, accounts } = ctx;
    const numTrees = inputs['trees'] ?? 100;
    const threshold = inputs['threshold'] ?? 0.65;

    if (!transactions || transactions.length === 0) {
      return {
        metrics: [
          { label: insightWords.t('isolationForestAlgo.anomaliesIdentified'), value: 0, color: 'text-emerald-500' },
          { label: insightWords.t('isolationForestAlgo.isolationScoreAvg'), value: '0.00', color: 'text-slate-500' }
        ],
        charts: [],
        insights: [insightWords.t('isolationForestAlgo.noTransactionsPresentCurrentPeriod')],
        rows: []
      };
    }

    // an entry stands for the account it was for, not for whichever line happens to come first (often the bank)
    const chart = new Map(accounts.map(account => [account.id, account]));
    const mainAccount = (tx: Transaction) => {
      const lines = [...(tx.lines || [])].sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents));
      return chart.get((lines.find(l => chart.has(l.accountId) && saysWhatFor(chart.get(l.accountId))) ?? lines[0])?.accountId ?? '');
    };

    // Convert transactions to feature vectors: [amountCents, categoryHash, lineCount]
    const points: number[][] = transactions.map(tx => {
      const amount = baseAbsoluteTotal(tx, ctx.reportingCurrency);
      const acc = mainAccount(tx);
      const catHash = hashCategory(acc?.category || acc?.type || 'Uncategorized');
      const lineCount = tx.lines?.length || 1;
      return [amount, catHash * 100000, lineCount * 10000];
    });

    const scores = IsolationForest.score(points, numTrees);

    const flagged: AlgoResultRow[] = [];
    const sourceTransactionIds: string[] = [];
    let totalScore = 0;

    transactions.forEach((tx, i) => {
      const score = scores[i] ?? 0;
      totalScore += score;
      if (score >= threshold) {
        sourceTransactionIds.push(tx.id);
        const acc = mainAccount(tx);
        flagged.push({
          id: tx.id,
          date: tx.date,
          description: tx.description || insightWords.t('isolationForestAlgo.transaction'),
          account: acc?.name || insightWords.t('isolationForestAlgo.generalLedger'),
          amount: formatCurrency(baseAbsoluteTotal(tx, ctx.reportingCurrency), ctx.reportingCurrency),
          isolationScore: score.toFixed(3),
          reason: score >= 0.8 ? insightWords.t('isolationForestAlgo.severeStructuralAnomaly') : insightWords.t('isolationForestAlgo.moderateDimensionDeviation')
        });
      }
    });

    const avgScore = points.length > 0 ? (totalScore / points.length) : 0;

    // Distribution chart
    const scoreBins: Record<string, number> = {
      '0.0 - 0.4': 0,
      '0.4 - 0.6': 0,
      '0.6 - 0.8': 0,
      '0.8 - 1.0': 0
    };

    scores.forEach(s => {
      if (s < 0.4) scoreBins['0.0 - 0.4']++;
      else if (s < 0.6) scoreBins['0.4 - 0.6']++;
      else if (s < 0.8) scoreBins['0.6 - 0.8']++;
      else scoreBins['0.8 - 1.0']++;
    });

    const chartData = Object.entries(scoreBins).map(([range, count]) => ({ range, count }));

    return {
      metrics: [
        { label: insightWords.t('isolationForestAlgo.anomaliesIdentified'), value: flagged.length, color: flagged.length > 0 ? 'text-amber-500' : 'text-emerald-500' },
        { label: insightWords.t('isolationForestAlgo.avgIsolationPathScore'), value: Number(avgScore.toFixed(3)), color: 'text-indigo-500' }
      ],
      charts: [
        {
          data: chartData,
          config: {
            xKey: 'range',
            yKeys: [{ key: 'count', color: '#6366f1', name: insightWords.t('isolationForestAlgo.transactionsCount'), type: 'bar' }]
          }
        }
      ],
      insights: [
        flagged.length > 0
          ? insightWords.t('isolationForestAlgo.isolationForestFlaggedTransactionS', { count: flagged.length, threshold })
          : insightWords.t('isolationForestAlgo.noStructuralAnomaliesDetectedAcross', { count: transactions.length })
      ],
      rows: flagged,
      sourceTransactionIds
    };
  }
};
