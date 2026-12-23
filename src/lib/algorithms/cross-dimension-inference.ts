import { AlgorithmDefinition } from './types';
import { Transaction } from '../../types';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';
import { insightShared } from '../../locales/areas/insight-shared';

export function learnCrossDimensionRules(transactions: readonly Transaction[]) {
  // Vendor -> Category/Account mapping frequency
  const vendorToAccountFreq: Record<string, Record<string, number>> = {};
  const vendorToProjectFreq: Record<string, Record<string, number>> = {};

  transactions.forEach(tx => {
    const vendor = (tx.payee || 'generic').toLowerCase();
    const proj = tx.projectId || 'general';

    if (!vendorToAccountFreq[vendor]) vendorToAccountFreq[vendor] = {};
    if (!vendorToProjectFreq[vendor]) vendorToProjectFreq[vendor] = {};

    tx.lines.forEach(line => {
      const acc = line.accountName || 'unknown';
      vendorToAccountFreq[vendor][acc] = (vendorToAccountFreq[vendor][acc] || 0) + 1;
    });

    vendorToProjectFreq[vendor][proj] = (vendorToProjectFreq[vendor][proj] || 0) + 1;
  });

  const inferredRules: { vendor: string; likelyAccount: string; likelyProject: string; confidence: number }[] = [];

  Object.keys(vendorToAccountFreq).forEach(vendor => {
    const accEntries = Object.entries(vendorToAccountFreq[vendor]).sort((a, b) => b[1] - a[1]);
    const projEntries = Object.entries(vendorToProjectFreq[vendor]).sort((a, b) => b[1] - a[1]);

    if (accEntries.length > 0) {
      const topAcc = accEntries[0][0];
      const accTotal = Object.values(vendorToAccountFreq[vendor]).reduce((a, b) => a + b, 0);
      const confidence = Math.round(percentOf(accEntries[0][1], accTotal));
      const topProj = projEntries[0] ? projEntries[0][0] : 'general';

      if (confidence >= 60 && vendor !== 'generic') {
        inferredRules.push({
          vendor,
          likelyAccount: topAcc,
          likelyProject: topProj,
          confidence
        });
      }
    }
  });

  return inferredRules;
}

export const CROSS_DIMENSION_INFERENCE_ALGO: AlgorithmDefinition = {
  id: 'cross_dimension_inference',
  domain: 'operations',
  get name() { return insightWords.t('crossDimensionInference.crossDimensionCoOccurrenceAuto'); },
  get description() { return insightShared.t('crossDimensionInference.learnsCoOccurrencePatternsAcross'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions } = ctx;
    const rules = learnCrossDimensionRules(transactions);

    return {
      metrics: [
        { label: insightWords.t('crossDimensionInference.learnedCoOccurrenceRules'), value: `${rules.length}` },
        // measured from the books only: no accuracy is shown until an evaluation measures it (strategic review, 11 Oct)
        { label: insightWords.t('crossDimensionInference.avgRuleShare'), value: rules.length ? `${Math.round(rules.reduce((a, b) => a + b.confidence, 0) / rules.length)}%` : '—' }
      ],
      charts: [
        {
          data: rules.slice(0, 5).map(r => ({
            name: r.vendor,
            confidence: r.confidence
          })),
          config: {
            xKey: 'name',
            yKeys: [{ key: 'confidence', color: '#8b5cf6', name: insightWords.t('crossDimensionInference.confidence'), type: 'bar' }]
          }
        }
      ],
      insights: rules.length > 0
        ? rules.slice(0, 4).map(r => insightShared.t('crossDimensionInference.vendorAutoInfersCategoryProject', { vendor: r.vendor, likelyAccount: r.likelyAccount, likelyProject: r.likelyProject, confidence: r.confidence }))
        : ['Tagging any vendor auto-infers its full coordinate tree based on past transactions.']
    };
  }
};
