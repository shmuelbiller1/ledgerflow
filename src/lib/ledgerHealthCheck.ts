/**
 * The Ledger Health Check figures ("are my books right?"): one place that reads the loaded
 * transactions and bank lines and says, check by check, whether they pass. The modal runs the
 * same function for its first scan and for "Run Again", so the two can never drift apart.
 */
import type { BankStatementLine, Transaction } from '../types';
import { isPostable, isWaitingForReview, lineAmount } from './txFilters';
import { booksWords } from '../locales/areas/books-words';

export type HealthCheckStatus = 'pass' | 'warn' | 'fail';

export interface HealthCheckResult {
  id: string;
  title: string;
  status: HealthCheckStatus;
  message: string;
}

export interface HealthCheckReport {
  results: HealthCheckResult[];
  score: number;
  pending: number;
}

export function buildHealthCheckReport(
  transactions: Transaction[],
  bankLines: BankStatementLine[],
  homeCurrency: string | undefined,
): HealthCheckReport {
  let trialBalanceNet = 0;
  transactions.filter(isPostable).forEach(t => {
    t.lines?.forEach(l => { trialBalanceNet += lineAmount(l, t, homeCurrency); });
  });

  const put = transactions.filter(isPostable);
  const uncategorized = put.filter(t =>
    (t.lines || []).some(l => !l.accountId || l.accountId === 'uncategorized')
  ).length;

  // Drafts waiting for review are waiting, never posted: they do not enter any balance or warning
  // about posted entries. They are counted on their own line below.
  const pending = transactions.filter(isWaitingForReview).length;
  const anomalies = put.filter(t => t.isFlagged).length;
  // BL1d (#1329): a pending line that carries a suggestion (an AI draft as matchedTransactionId, BL1b) is still
  // waiting; the same rule as the close checklist (closeChecklist.ts)
  const unreconciled = bankLines.filter(l => l.status === 'pending' || !l.matchedTransactionId).length;
  const balanced = Math.abs(trialBalanceNet) === 0;

  const results: HealthCheckResult[] = [
    {
      id: 'trial-balance',
      title: booksWords.t('closeJourney.trialBalance'),
      status: balanced ? 'pass' : 'fail',
      message: balanced
        ? booksWords.t('ledgerHealthCheck.yourBooksPerfectlyBalancedDebits')
        : booksWords.t('ledgerHealthCheck.yourBooksOutBalanceJournal')
    },
    {
      id: 'uncategorized',
      title: booksWords.t('ledgerHealthCheck.categorization'),
      status: uncategorized === 0 ? 'pass' : (uncategorized > 10 ? 'fail' : 'warn'),
      message: uncategorized === 0
        ? booksWords.t('ledgerHealthCheck.allTransactionsHaveBeenCategorized')
        : booksWords.t('ledgerHealthCheck.youHaveUncategorizedTransactionsWaiting', { uncategorized })
    },
    {
      id: 'reconciliation',
      title: booksWords.t('ledgerHealthCheck.bankReconciliation'),
      status: unreconciled === 0 ? 'pass' : 'warn',
      message: unreconciled === 0
        ? booksWords.t('ledgerHealthCheck.allBankLinesMatchedLedger')
        : booksWords.t('ledgerHealthCheck.bankLinesStillWaitingBe', { unreconciled })
    },
    {
      id: 'anomalies',
      title: booksWords.t('ledgerHealthCheck.anomalyDetection'),
      status: anomalies === 0 ? 'pass' : 'fail',
      message: anomalies === 0
        ? booksWords.t('ledgerHealthCheck.noSuspiciousPatternsDetected')
        : booksWords.t('ledgerHealthCheck.transactionsWereFlaggedReviewDue', { anomalies })
    },
    {
      id: 'drafts',
      title: booksWords.t('ledgerHealthCheck.draftsWaitingForReview'),
      status: pending === 0 ? 'pass' : 'warn',
      message: pending === 0
        ? booksWords.t('ledgerHealthCheck.noDraftsWaitingForReview')
        : booksWords.t('ledgerHealthCheck.draftsCountedWaitingNotPosted', { pending })
    }
  ];

  const score = Math.round((results.filter(r => r.status === 'pass').length / results.length) * 100);
  return { results, score, pending };
}
