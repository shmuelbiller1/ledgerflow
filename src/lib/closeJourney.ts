/**
 * A-151 (P2-2): the month-end close journey — one ordered, read-only path through the work a month
 * needs: reconcile each bank, give every entry an account, look at the open receivables and
 * payables, review accruals, clear the drafts, check the trial balance, lock the month and take the
 * report pack. Each step says whether the recorded data shows it done and opens the screen that
 * does the work.
 *
 * Nothing here is a second set of books. The blocker and attention checks are exactly the ones
 * `buildCloseChecklist` (Month-End Close) makes; this file adds the per-bank detail the task asks
 * for, the open-document counts, the accrual reminder and the lock/pack steps. It never posts,
 * signs off or closes anything: the sign-offs, the close and the close package stay on Month-End
 * Close, and a step here that needs attention is a prompt to look, not a conclusion.
 */
import { monthTitle } from './monthTitle';
import { resolveAccountRole } from './accountUtils';
import { calculateAmountDue } from './documentMath';
import { closeBankLines, needsBankMatch, type CloseItem } from './closeChecklist';
import { isOpenInvoice } from './txFilters';
import { monthEnd, type MonthCloseState } from './periodLock';
import type { BankStatementLine, ChartAccount } from '../model/ledger';
import { booksWords } from '../locales/areas/books-words';

export type CloseJourneyStatus = 'done' | 'attention' | 'blocker' | 'review' | 'not-applicable';
export type CloseJourneyStepId = 'banks' | 'categorize' | 'receivables' | 'payables' | 'accruals' | 'drafts' | 'trial-balance' | 'lock' | 'report-pack';

export interface CloseJourneyFigure {
  label: string;
  /** whole cents of the workspace currency */
  cents?: number;
  count?: number;
  note?: string;
}

export interface CloseJourneyBankRow {
  accountId: string;
  accountName: string;
  lines: number;
  unmatched: number;
  /** lines with no account: listed apart, never assigned to a bank by guess */
  unassigned?: boolean;
}

export interface CloseJourneyStep {
  id: CloseJourneyStepId;
  title: string;
  /** plain words: the work itself */
  what: string;
  /** done / needs attention / blocks the close / review only / does not apply */
  status: CloseJourneyStatus;
  /** what the recorded data shows, in words */
  detail: string;
  figures: CloseJourneyFigure[];
  screen: string;
  tab: string;
  screenLabel: string;
  /** the per-account bank detail (the banks step) */
  banks: CloseJourneyBankRow[];
}

export interface CloseJourney {
  month: string;
  endDate: string;
  state: MonthCloseState;
  steps: CloseJourneyStep[];
  done: number;
  attention: number;
  blockers: number;
  /** no step needs attention and nothing blocks the close; the lock is part of the path */
  readyToClose: boolean;
  nextStep?: CloseJourneyStepId;
  problems: string[];
}

type OpenDocument = {
  id: string;
  number?: string;
  status?: string;
  date?: string;
  dueDate?: string;
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  currency?: string;
  partyName?: string;
};

export interface CloseJourneyInput {
  month: string;
  /** the month's close state, from `monthCloseState(month, workspace)` */
  state: MonthCloseState;
  /** the checklist `buildCloseChecklist` returned for the same month */
  items: Array<Pick<CloseItem, 'id' | 'title' | 'status' | 'detail' | 'count'>>;
  accounts?: ChartAccount[];
  bankLines?: Array<Pick<BankStatementLine, 'accountId' | 'date' | 'status' | 'matchedTransactionId'>>;
  invoices?: OpenDocument[];
  bills?: OpenDocument[];
  journalEntries?: Array<{ id?: string; date?: string; deletedAt?: unknown }>;
  currency: string;
}

const MONTH_TEXT = /^\d{4}-(0[1-9]|1[0-2])$/;
const inMonth = (date: string | undefined, month: string) => String(date || '').slice(0, 7) === month;

const itemOf = (items: CloseJourneyInput['items'], id: string) => items.find(i => i.id === id);

/** Current unpaid balances of documents dated through the month, not reconstructed month-end balances. */
function openDocuments(docs: OpenDocument[] | undefined, endDate: string, currency: string) {
  let count = 0, cents = 0, otherCurrency = 0;
  for (const doc of docs || []) {
    if (!isOpenInvoice(doc)) continue;
    const date = String(doc.date || '').slice(0, 10);
    if (date && date > endDate) continue;
    const due = calculateAmountDue(doc);
    if (due <= 0) continue;
    count++;
    const docCurrency = doc.currency || currency;
    if (docCurrency !== currency) { otherCurrency++; continue; }
    cents += due;
  }
  return { count, cents, otherCurrency };
}

function unpaidInvoices({ count, otherCurrency }: { count: number; otherCurrency: number }): string {
  if (!otherCurrency) return count === 1 ? booksWords.t('closeJourney.1InvoiceCurrentlyUnpaid') : booksWords.t('closeJourney.invoicesCurrentlyUnpaid', { count });
  if (count === 1) return booksWords.t('closeJourney.1InvoiceCurrentlyUnpaidIncluding');
  return otherCurrency === 1 ? booksWords.t('closeJourney.invoicesCurrentlyUnpaidIncluding1', { count }) : booksWords.t('closeJourney.invoicesCurrentlyUnpaidIncludingInvoices', { count, otherCurrency });
}

function unpaidBills({ count, otherCurrency }: { count: number; otherCurrency: number }): string {
  if (!otherCurrency) return count === 1 ? booksWords.t('closeJourney.1BillCurrentlyUnpaid') : booksWords.t('closeJourney.billsCurrentlyUnpaid', { count });
  if (count === 1) return booksWords.t('closeJourney.1BillCurrentlyUnpaidIncluding');
  return otherCurrency === 1 ? booksWords.t('closeJourney.billsCurrentlyUnpaidIncluding1', { count }) : booksWords.t('closeJourney.billsCurrentlyUnpaidIncludingBills', { count, otherCurrency });
}

function allMatched(lines: number, banks: number, month: string): string {
  if (lines === 1) return banks === 1 ? booksWords.t('closeJourney.all1BankLineReconcile', { month: monthTitle(month) }) : booksWords.t('closeJourney.all1BankLineReconcile2', { month: monthTitle(month), banks });
  return banks === 1 ? booksWords.t('closeJourney.allBankLinesReconcileMatched', { lines, month: monthTitle(month) }) : booksWords.t('closeJourney.allBankLinesReconcileMatched2', { lines, month: monthTitle(month), banks });
}

export function closeJourney(input: CloseJourneyInput): CloseJourney {
  const currency = input.currency;
  const problems: string[] = [];
  if (!MONTH_TEXT.test(String(input.month || ''))) problems.push(booksWords.t('closeJourney.monthWrittenAs202609'));
  const month = String(input.month || '');
  const endDate = MONTH_TEXT.test(month) ? monthEnd(month) : '';
  const items = input.items || [];

  // 1. each bank, apart: a line is unmatched when it is pending or has no matched transaction
  const bankAccounts = (input.accounts || []).filter(a => resolveAccountRole(a) === 'cash');
  const lines = closeBankLines(input.bankLines || [], month);
  const banks: CloseJourneyBankRow[] = bankAccounts.map(account => {
    const mine = lines.filter(l => l.accountId === account.id);
    return {
      accountId: account.id,
      accountName: account.name || account.code || account.id,
      lines: mine.length,
      unmatched: mine.filter(needsBankMatch).length,
    };
  });
  const unassigned = lines.filter(l => !l.accountId || !bankAccounts.some(a => a.id === l.accountId));
  if (unassigned.length) banks.push({
    accountId: '', accountName: booksWords.t('closeJourney.linesNoBankAccount'), lines: unassigned.length,
    unmatched: unassigned.filter(needsBankMatch).length, unassigned: true,
  });
  const unmatched = banks.reduce((sum, b) => sum + b.unmatched, 0);
  const lineCount = banks.reduce((sum, b) => sum + b.lines, 0);

  // 2. today’s balances, limited to documents dated through the month (no payment replay)
  const receivables = openDocuments(input.invoices, endDate, currency);
  const payables = openDocuments(input.bills, endDate, currency);

  // 3. journal entries dated in the month: the accrual reminder, never a conclusion
  const journals = (input.journalEntries || []).filter(j => !j.deletedAt && inMonth(j.date, month)).length;

  const drafts = itemOf(items, 'drafts');
  const categorize = itemOf(items, 'categorize');
  const trialBalance = itemOf(items, 'trial-balance');
  const closed = input.state === 'soft' || input.state === 'hard' || input.state === 'partly-open';
  const stateText = input.state === 'hard' ? 'closed' : input.state === 'soft'
    ? booksWords.t('closeJourney.softClosedOwnersAccountantsCan') : input.state === 'partly-open'
      ? booksWords.t('closeJourney.closedDateRangeUnlocked') : 'open';

  const steps: CloseJourneyStep[] = [
    {
      id: 'banks',
      title: booksWords.t('closeJourney.reconcileEachBank'),
      what: booksWords.t('closeJourney.matchEveryBankLineMonth'),
      status: !banks.length ? 'not-applicable' : unmatched ? 'attention' : 'done',
      detail: !banks.length
        ? booksWords.t('closeJourney.noBankCashAccountChart')
        : unmatched
          ? (unmatched === 1 ? booksWords.t('closeJourney.1BankLineNotMatched', { lineCount, month: monthTitle(month), filter: banks.filter(b => b.unmatched).map(b => `${b.accountName} (${b.unmatched})`).join(', ') }) : booksWords.t('closeJourney.bankLinesNotMatched', { unmatched, lineCount, month: monthTitle(month), filter: banks.filter(b => b.unmatched).map(b => `${b.accountName} (${b.unmatched})`).join(', ') }))
          : lineCount
            ? allMatched(lineCount, banks.length, month)
            : booksWords.t('closeJourney.noBankLinesReconcileIgnored', { month: monthTitle(month) }),
      figures: [
        { label: booksWords.t('closeJourney.bankLinesReconcileMonth'), count: lineCount },
        { label: booksWords.t('closeJourney.notMatched'), count: unmatched },
      ],
      screen: 'reconciliation', tab: 'reconciliation', screenLabel: booksWords.t('closeJourney.reconcile'), banks,
    },
    {
      id: 'categorize',
      title: booksWords.t('closeJourney.giveEveryEntryAccount'),
      ...checklistStep(categorize, 'categorize'),
      screen: 'ledger', tab: 'ledger', screenLabel: booksWords.t('closeJourney.ledgerJournal'),
      banks: [],
    },
    {
      id: 'receivables',
      title: booksWords.t('closeJourney.reviewReceivablesAging'),
      what: booksWords.t('closeJourney.theseTodaysUnpaidAmountsInvoices', { endDate }),
      status: 'review',
      detail: receivables.count
        ? unpaidInvoices(receivables)
        : booksWords.t('closeJourney.noCurrentlyUnpaidInvoicesChecked'),
      figures: [
        { label: booksWords.t('closeJourney.invoicesOpen'), count: receivables.count },
        { label: booksWords.t('closeJourney.dueWorkspaceCurrency'), cents: receivables.cents },
      ],
      screen: 'ar-aging', tab: 'reports', screenLabel: booksWords.t('closeJourney.currentRAging'), banks: [],
    },
    {
      id: 'payables',
      title: booksWords.t('closeJourney.reviewPayablesAging'),
      what: booksWords.t('closeJourney.theseTodaysUnpaidAmountsBills', { endDate }),
      status: 'review',
      detail: payables.count
        ? unpaidBills(payables)
        : booksWords.t('closeJourney.noCurrentlyUnpaidBillsChecked'),
      figures: [
        { label: booksWords.t('closeJourney.billsOpen'), count: payables.count },
        { label: booksWords.t('closeJourney.dueWorkspaceCurrency'), cents: payables.cents },
      ],
      screen: 'ap-aging', tab: 'reports', screenLabel: booksWords.t('closeJourney.currentPAging'), banks: [],
    },
    {
      id: 'accruals',
      title: booksWords.t('closeJourney.reviewAccrualsPrepayments'),
      what: booksWords.t('closeJourney.checkCostsBelongMonthBut'),
      status: 'review',
      detail: (journals === 1 ? booksWords.t('closeJourney.1JournalEntryDatedScreen', { month: monthTitle(month) }) : booksWords.t('closeJourney.journalEntriesDatedScreenCannot', { journals, month: monthTitle(month) })),
      figures: [{ label: booksWords.t('closeJourney.journalEntriesMonth'), count: journals }],
      screen: 'ledger', tab: 'ledger', screenLabel: booksWords.t('closeJourney.ledgerJournal'), banks: [],
    },
    {
      id: 'drafts',
      title: booksWords.t('closeJourney.clearDraftsDatedMonth'),
      ...checklistStep(drafts, 'drafts'),
      screen: 'ledger', tab: 'ledger', screenLabel: booksWords.t('closeJourney.ledgerJournal'),
      banks: [],
    },
    {
      id: 'trial-balance',
      title: booksWords.t('closeJourney.checkTrialBalance'),
      ...checklistStep(trialBalance, 'trial-balance'),
      screen: 'trial-balance', tab: 'reports', screenLabel: booksWords.t('closeJourney.trialBalance'),
      banks: [],
    },
    {
      id: 'lock',
      title: booksWords.t('closeJourney.lockMonth'),
      what: booksWords.t('closeJourney.closeMonthAfterWorkAbove'),
      status: closed ? 'done' : 'attention',
      detail: closed
        ? booksWords.t('closeJourney.is', { month: monthTitle(month), stateText })
        : booksWords.t('closeJourney.signOffItemsNeedThen', { month: monthTitle(month), stateText }),
      figures: [{ label: booksWords.t('closeJourney.monthsStillOpen'), count: closed ? 0 : 1 }],
      screen: 'month-end-close', tab: 'month-end-close', screenLabel: booksWords.t('closeJourney.monthEndClose'),
      banks: [],
    },
    {
      id: 'report-pack',
      title: booksWords.t('closeJourney.takeReportPack'),
      what: booksWords.t('closeJourney.downloadClosePackageFileClose'),
      status: 'review',
      detail: booksWords.t('closeJourney.closePackageXlsxButtonMonth'),
      figures: [],
      screen: 'month-end-close', tab: 'month-end-close', screenLabel: booksWords.t('closeJourney.monthEndClose'),
      banks: [],
    },
  ];

  const attention = steps.filter(s => s.status === 'attention').length;
  const blockers = steps.filter(s => s.status === 'blocker').length;
  const next = steps.find(s => s.status === 'blocker' || s.status === 'attention');
  return {
    month,
    endDate,
    state: input.state,
    steps,
    done: steps.filter(s => s.status === 'done').length,
    attention,
    blockers,
    readyToClose: attention === 0 && blockers === 0 && problems.length === 0,
    ...(next ? { nextStep: next.id } : {}),
    problems,
  };
}

/** Carry a checklist item's own status and words, so the journey cannot invent a softer answer. */
function checklistStep(item: CloseJourneyInput['items'][number] | undefined, id: string): Pick<CloseJourneyStep, 'what' | 'status' | 'detail' | 'figures'> {
  if (!item) return {
    what: booksWords.t('closeJourney.checkNotReportedFromScreen'),
    status: 'review',
    detail: booksWords.t('closeJourney.checklistDidNotReturnItem'),
    figures: [],
  };
  return {
    what: id === 'drafts'
      ? booksWords.t('closeJourney.postReDateDeleteDrafts')
      : id === 'categorize'
        ? booksWords.t('closeJourney.everyPostedEntryNeedsAccount')
        : booksWords.t('closeJourney.debitsMustEqualCreditsThrough'),
    status: item.status === 'blocker' ? 'blocker' : item.status === 'attention' ? 'attention' : 'done',
    detail: item.detail,
    figures: [{ label: booksWords.t('closeJourney.foundCheck'), count: item.count }],
  };
}
