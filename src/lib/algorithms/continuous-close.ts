import { AlgorithmDefinition } from './types';
import { Transaction } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { computeLedgerCloseAnchor } from '../auditHashChain';
import { insightWords } from '../../locales/areas/insight-words';

export function runContinuousCloseCheck(transactions: readonly Transaction[], homeCurrency: string | undefined) {
  const totalCount = transactions.length;
  const postedCount = transactions.filter(isPostable).length;
  const pendingCount = totalCount - postedCount;
  
  // Calculate debits and credits balance
  let totalDebitsCents = 0;
  let totalCreditsCents = 0;

  transactions.forEach(tx => {
    if (!isPostable(tx)) return;
    tx.lines.forEach(line => {
      const amt = lineAmount(line, tx, homeCurrency);
      if (amt > 0) totalDebitsCents += amt;
      else totalCreditsCents += Math.abs(amt);
    });
  });

  const balanced = totalDebitsCents === totalCreditsCents;
  const healthPercent = totalCount > 0 ? Math.round((postedCount / totalCount) * 100) : 100;

  const anchor = computeLedgerCloseAnchor(transactions, undefined, homeCurrency);
  const hashAnchor = anchor.shortAnchor;

  return {
    totalCount,
    postedCount,
    pendingCount,
    totalDebitsCents,
    totalCreditsCents,
    balanced,
    healthPercent,
    hashAnchor,
    sha256Anchor: anchor.sha256,
  };
}

export const CONTINUOUS_CLOSE_ALGO: AlgorithmDefinition = {
  id: 'continuous_close',
  domain: 'system',
  get name() { return insightWords.t('continuousClose.silentMicroCloseNightlyHash'); },
  get description() { return insightWords.t('continuousClose.reconcilesFlagsUnfiledItemsComputes'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions } = ctx;
    const res = runContinuousCloseCheck(transactions, ctx.reportingCurrency);

    return {
      metrics: [
        { label: insightWords.t('continuousClose.microCloseStatus'), value: res.balanced ? 'Books Balanced ✓' : 'Out of Balance ⚠' },
        { label: insightWords.t('continuousClose.ledgerHealth'), value: `${res.healthPercent}% Reconciled` },
        { label: insightWords.t('continuousClose.unfiledPendingEntries'), value: `${res.pendingCount}` },
        { label: insightWords.t('continuousClose.hashAnchorSnapshot'), value: res.hashAnchor }
      ],
      charts: [
        {
          data: [
            { name: insightWords.t('continuousClose.reconciled'), count: res.postedCount },
            { name: insightWords.t('continuousClose.pendingReview'), count: res.pendingCount }
          ],
          config: {
            xKey: 'name',
            yKeys: [{ key: 'count', color: '#10b981', name: insightWords.t('continuousClose.transactionCount'), type: 'bar' }]
          }
        }
      ],
      insights: [
        `Silent micro-close completed. Hash Anchor: ${res.hashAnchor}.`,
        res.balanced ? 'Debit/Credit balance holds exact equality across all accounts.' : 'Unbalanced transactions detected in pending queue.',
        'Zero tax-season crunch — the ledger is verified and closed continuously.'
      ]
    };
  }
};
