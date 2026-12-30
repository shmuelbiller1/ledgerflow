/**
 * The Ledger Health Check figures ("are my books right?"): one place that reads the loaded
 * transactions and bank lines and says, check by check, whether they pass. The modal runs the
 * same function for its first scan and for "Run Again", so the two can never drift apart.
 */
import type { BankStatementLine, Transaction } from '../types';
import { isPostable, lineAmount } from './txFilters';
import { booksWords } from '../locales/areas/books-words';
import { previousYearEndOn, yearEndCloseStatus } from '../areas/accounting/domain/yearEndClose';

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
  options?: { today?: string; fiscalYearStartMonth?: number },
): HealthCheckReport {
  let trialBalanceNet = 0;
  transactions.filter(isPostable).forEach(t => {
    t.lines?.forEach(l => { trialBalanceNet += lineAmount(l, t, homeCurrency); });
  });

  const uncategorized = transactions.filter(t =>
    t.lines.some(l => !l.accountId || l.accountId === 'uncategorized')
  ).length;

  const pending = transactions.filter(t => t.status === 'draft' || t.status === 'pending').length;
  const anomalies = transactions.filter(t => t.isFlagged).length;
  // BL1d (#1329): a pending line that carries a suggestion (an AI draft as matchedTransactionId, BL1b) is still
  // waiting; the same rule as the close checklist (closeChecklist.ts)
  const unreconciled = bankLines.filter(l => l.status === 'pending' || !l.matchedTransactionId).length;
  const balanced = Math.abs(trialBalanceNet) === 0;

  // F-19: whether the last financial year is closed, read from the posted closing entry itself
  const today = options?.today || new Date().toISOString().slice(0, 10);
  const lastYearEnd = previousYearEndOn(today, options?.fiscalYearStartMonth || 1);
  const lastYearStatus = yearEndCloseStatus(transactions, lastYearEnd);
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
      id: 'year-end-close',
      title: booksWords.t('ledgerHealthCheck.yearEndClose'),
      status: lastYearStatus.closed ? 'pass' : 'warn',
      message: lastYearStatus.closed
        ? booksWords.t('ledgerHealthCheck.lastYearClosed', { year: lastYearEnd.slice(0, 4), yearEnd: lastYearEnd, closedAt: (lastYearStatus.closedAt || lastYearEnd).slice(0, 10) })
        : booksWords.t('ledgerHealthCheck.lastYearNotClosed', { year: lastYearEnd.slice(0, 4), yearEnd: lastYearEnd })
    }
  ];

  const score = Math.round((results.filter(r => r.status === 'pass').length / results.length) * 100);
  return { results, score, pending };
}
