/**
 * The Ledger Health Check figures ("are my books right?"): one place that reads the loaded
 * transactions and bank lines and says, check by check, whether they pass. The modal runs the
 * same function for its first scan and for "Run Again", so the two can never drift apart.
 */
import type { BankStatementLine, DimensionDefinition, DimensionNode, Transaction } from '../types';
import { isPostable, lineAmount } from './txFilters';
import { booksWords } from '../locales/areas/books-words';
import { checkCompanyBalances, type CompanyBalanceIssue } from '../kernel/validation/companyBalance';
import { formatMoneyCode } from './moneyFormat';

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

export interface HealthCheckOptions {
  dimensions?: readonly DimensionDefinition[] | null;
  nodes?: readonly DimensionNode[];
}

function companyIssueWords(issue: CompanyBalanceIssue): string {
  if (issue.kind === 'mixed-company') {
    return booksWords.t('ledgerHealthCheck.companyEntryMixes', {
      description: issue.description || issue.transactionId || '',
      names: (issue.companies || []).join(', '),
    });
  }
  const company = issue.companyName || issue.company || '';
  if (issue.kind === 'missing-company') {
    return booksWords.t('ledgerHealthCheck.companyLineMissing', {
      description: issue.description || issue.transactionId || '',
      lineCount: issue.missingLines || 0,
      company,
    });
  }
  const entryCurrency = issue.entryCurrency || '';
  const homeCurrency = issue.homeCurrency || '';
  const entryDifference = issue.entryDifferenceCents || 0;
  const homeDifference = issue.homeDifferenceCents || 0;
  if (entryCurrency && homeCurrency && entryCurrency !== homeCurrency && entryDifference !== 0 && homeDifference !== 0) {
    return booksWords.t('ledgerHealthCheck.companyDoesNotBalanceInBooks', {
      company,
      entryAmount: formatMoneyCode(Math.abs(entryDifference), entryCurrency),
      homeAmount: formatMoneyCode(Math.abs(homeDifference), homeCurrency),
    });
  }
  return booksWords.t('ledgerHealthCheck.companyDoesNotBalanceBy', {
    company,
    amount: formatMoneyCode(Math.abs(issue.differenceCents || 0), issue.currency || homeCurrency || entryCurrency),
  });
}

export function buildHealthCheckReport(
  transactions: Transaction[],
  bankLines: BankStatementLine[],
  homeCurrency: string | undefined,
  options: HealthCheckOptions = {},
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
  // F-16: each company's own lines must balance, on the same rule the save and the checklist use.
  const companyCheck = checkCompanyBalances(transactions.filter(isPostable), {
    homeCurrency,
    dimensions: options.dimensions,
    nodes: options.nodes,
  });
  const companyMessage = companyCheck.issues.length
    ? companyCheck.issues.map(companyIssueWords).join(' ')
    : booksWords.t('ledgerHealthCheck.everyCompanyBalancesOnItsOwn');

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
      id: 'company-balance',
      title: booksWords.t('ledgerHealthCheck.companyBalance'),
      status: companyCheck.issues.length ? 'fail' : 'pass',
      message: companyMessage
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
    }
  ];

  const score = Math.round((results.filter(r => r.status === 'pass').length / results.length) * 100);
  return { results, score, pending };
}
