import { AlgorithmDefinition } from './types';
import { ChartAccount, Transaction } from '../../types';
import { entryFacts, type EntryFacts } from '../../areas/reports/domain/entryFacts';
import { isPurchase, takenBackEntries } from '../../areas/reports/domain/partyOfEntry';
import { isRevenueAccount } from '../txFilters';
import { percentOf } from '../percentBar';
import { shellWords } from '../../locales/areas/shell-words';
import { insightShared } from '../../locales/areas/insight-shared';

/**
 * Which account and project each customer or supplier usually goes with. With the chart of accounts only the accounts an
 * entry is about count (income, costs, stock and other assets bought): the bank is on one side of almost every entry, so counted along with
 * them it kept every simple entry at 50%, under the share a rule needs.
 */
export function learnCrossDimensionRules(transactions: readonly Transaction[], accounts: readonly ChartAccount[] = [], facts: EntryFacts = entryFacts(undefined, transactions)) {
  const chart = new Map(accounts.map(account => [account.id, account]));
  // keyed by typed names: no prototype, so "constructor" is an ordinary supplier
  const table = (): Record<string, Record<string, number>> => Object.create(null);
  const vendorToAccountFreq = table(), vendorToProjectFreq = table();
  const takenBack = takenBackEntries(transactions);

  for (const tx of transactions) {
    const vendor = facts.who(tx);
    if (!vendor || takenBack.has(tx.id)) continue;
    const byAccount = (vendorToAccountFreq[vendor] ??= Object.create(null)), byProject = (vendorToProjectFreq[vendor] ??= Object.create(null));
    for (const line of tx.lines) {
      const account = chart.get(line.accountId);
      if (account && !isPurchase(account) && !isRevenueAccount(account)) continue;
      const name = account?.name || line.accountName || 'unknown';
      byAccount[name] = (byAccount[name] || 0) + 1;
    }
    const projects = facts.projects(tx);
    for (const project of projects.length ? projects : ['general']) byProject[project] = (byProject[project] || 0) + 1;
  }

  const inferredRules: { vendor: string; likelyAccount: string; likelyProject: string; confidence: number }[] = [];

  Object.keys(vendorToAccountFreq).forEach(vendor => {
    const accEntries = Object.entries(vendorToAccountFreq[vendor]).sort((a, b) => b[1] - a[1]);
    const projEntries = Object.entries(vendorToProjectFreq[vendor]).sort((a, b) => b[1] - a[1]);

    if (accEntries.length > 0) {
      const topAcc = accEntries[0][0];
      const accTotal = Object.values(vendorToAccountFreq[vendor]).reduce((a, b) => a + b, 0);
      const confidence = Math.round(percentOf(accEntries[0][1], accTotal));
      const topProj = projEntries[0] ? projEntries[0][0] : 'general';

      if (confidence >= 60) {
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
  get name() { return shellWords.t('crossDimensionInference.crossDimensionCoOccurrenceAuto'); },
  get description() { return insightShared.t('crossDimensionInference.learnsCoOccurrencePatternsAcross'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions } = ctx;
    const rules = learnCrossDimensionRules(transactions, ctx.accounts, entryFacts(ctx.entities, transactions));

    return {
      metrics: [
        { label: shellWords.t('crossDimensionInference.learnedCoOccurrenceRules'), value: `${rules.length}` },
        // measured from the books only: no accuracy is shown until an evaluation measures it (strategic review, 11 Oct)
        { label: shellWords.t('crossDimensionInference.avgRuleShare'), value: rules.length ? `${Math.round(rules.reduce((a, b) => a + b.confidence, 0) / rules.length)}%` : '—' }
      ],
      charts: [
        {
          data: rules.slice(0, 5).map(r => ({
            name: r.vendor,
            confidence: r.confidence
          })),
          config: {
            xKey: 'name',
            yKeys: [{ key: 'confidence', color: '#8b5cf6', name: shellWords.t('crossDimensionInference.confidence'), type: 'bar' }]
          }
        }
      ],
      insights: rules.length > 0
        ? rules.slice(0, 4).map(r => insightShared.t('crossDimensionInference.vendorAutoInfersCategoryProject', { vendor: r.vendor, likelyAccount: r.likelyAccount, likelyProject: r.likelyProject, confidence: r.confidence }))
        : ['Tagging any vendor auto-infers its full coordinate tree based on past transactions.']
    };
  }
};
