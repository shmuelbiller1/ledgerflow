import { minorToMajor } from '../currencyMinorUnits';
import { formatCurrency } from '../moneyFormat';
import { AlgorithmDefinition } from './types';
import { Transaction } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { computeLedgerCloseAnchor } from '../auditHashChain';
import { shellWords } from '../../locales/areas/shell-words';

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
  get name() { return shellWords.t('continuousClose.silentMicroCloseNightlyHash'); },
  get description() { return shellWords.t('continuousClose.reconcilesFlagsUnfiledItemsComputes'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    // ctx holds posted entries only: what is waiting for review is not seen here, so nothing is said about it
    const res = runContinuousCloseCheck(ctx.transactions, ctx.reportingCurrency);
    const difference = Math.abs(res.totalDebitsCents - res.totalCreditsCents);

    return {
      metrics: [
        { label: shellWords.t('continuousClose.debitsEqualCredits'), value: res.balanced ? shellWords.t('continuousClose.yes') : shellWords.t('continuousClose.offBy', { amount: formatCurrency(difference, ctx.reportingCurrency) }), color: res.balanced ? 'green' : 'red' },
        { label: shellWords.t('continuousClose.entriesChecked'), value: res.postedCount },
        { label: shellWords.t('continuousClose.fingerprint'), value: res.hashAnchor }
      ],
      charts: [
        {
          data: [
            { name: shellWords.t('continuousClose.debits'), amount: minorToMajor(res.totalDebitsCents, ctx.reportingCurrency) },
            { name: shellWords.t('continuousClose.credits'), amount: minorToMajor(res.totalCreditsCents, ctx.reportingCurrency) }
          ],
          config: {
            xKey: 'name',
            yKeys: [{ key: 'amount', color: '#10b981', name: shellWords.t('continuousClose.total', { currency: ctx.reportingCurrency }), type: 'bar' }]
          }
        }
      ],
      insights: [shellWords.t('continuousClose.whatFingerprintIs'), shellWords.t('continuousClose.closesNothing')]
    };
  }
};
