import { AlgorithmDefinition, AlgoResult } from './types';
import { insightWords } from '../../locales/areas/insight-words';

export const heuristicPipeline: AlgorithmDefinition = {
  id: '2',
  get name() { return insightWords.t('heuristicPipeline.multiFactorHeuristicAutomationEngine'); },
  domain: 'operations',
  tags: ['Automation', 'Machine Learning', 'Categorization'],
  get description() { return insightWords.t('heuristicPipeline.simulatesProbabilisticModelAnalyzingTransaction'); },
  inputs: [
    { key: 'automation', get label() { return insightWords.t('heuristicPipeline.confidenceThreshold'); }, min: 10, max: 100, step: 5, defaultValue: 85 }
  ],
  compute: (ctx, inputs: { "automation": number; [key: string]: unknown }): AlgoResult => {
    const { transactions: txs } = ctx;
    const threshold = inputs.automation ?? 85;

    let highConfidenceMatches = 0;
    let roundNumberAnomalies = 0;
    let recurringSignatures = 0;

    const payeeFreq: Record<string, number> = {};

    txs.forEach(t => {
      const payee = (t.payee || t.description || '').toLowerCase();
      
      // Calculate token entropy
      if (payee) {
        payeeFreq[payee] = (payeeFreq[payee] || 0) + 1;
      }

      // Check for exact dollar amounts which are often transfers or retainers rather than general operational expenses
      if (t.totalAmountCents % 10000 === 0 && Math.abs(t.totalAmountCents) > 10000) {
        roundNumberAnomalies++;
      }
    });

    Object.values(payeeFreq).forEach(count => {
      if (count > 2) {
        recurringSignatures++;
        // If a vendor repeats, we assign a high probability to being able to auto-categorize it.
        highConfidenceMatches += count; 
      }
    });

    const matchRate = txs.length > 0 ? (highConfidenceMatches / txs.length) * 100 : 0;
    const canAutomate = matchRate >= threshold;

    return {
      metrics: [
        { label: insightWords.t('heuristicPipeline.autoCategorizationYield'), value: `${matchRate.toFixed(1)}%`, trend: canAutomate ? 'positive' : 'negative', color: canAutomate ? 'green' : 'orange' },
        { label: insightWords.t('heuristicPipeline.recurringPayeeSignatures'), value: recurringSignatures },
        { label: insightWords.t('heuristicPipeline.integerTransactionsTransfers'), value: roundNumberAnomalies }
      ],
      charts: [],
      insights: [
        insightWords.t('heuristicPipeline.heuristicEngineProcessedTransactionsSuccessfully', { count: txs.length, recurringSignatures }),
        canAutomate 
          ? insightWords.t('heuristicPipeline.yieldExceedingYourThresholdPipeline', { matchRate: matchRate.toFixed(1), threshold })
          : insightWords.t('heuristicPipeline.matchYieldBelowRequiredConfidence', { matchRate: matchRate.toFixed(1), threshold }),
        roundNumberAnomalies > 5 ? insightWords.t('heuristicPipeline.detectedRoundNumberTransactionsTypical', { roundNumberAnomalies }) : insightWords.t('heuristicPipeline.transactionAmountsDisplayStandardFractal')
      ]
    };
  }
};
