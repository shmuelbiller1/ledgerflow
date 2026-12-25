/**
 * Month-end close checklist (R-01, R-08). Pure: computed from the month's data, the same way on
 * every screen. Each item is done, needs attention (someone reviews it and signs it off, R-02),
 * or blocks the close (drafts dated in the month would be stuck once it closes; an unbalanced
 * trial balance means the books are wrong). The server refuses a close with drafts in it too.
 */
import type { Bill, CreditNote, FixedAsset, Invoice, Transaction, VendorCredit } from '../types';
import { formatMoney } from './moneyFormat';
import { isOpenInvoice, isPostable, lineAmount } from './txFilters';
import { addDaysYMD } from './fiscalCalendar';
import { monthEnd } from './periodLock';
import { depreciationThrough } from './depreciationEngine';
import { calculateAmountDue } from './documentMath';
import { findPostingMismatches } from './postingCheck';
import type { PostingMismatch } from './postingCheck';
import { booksWords } from '../locales/areas/books-words';
import { booksShared } from '../locales/areas/books-shared';

export const CLOSE_CHECKLIST_ITEMS = [
  { id: 'drafts', get title() { return booksShared.t('closeChecklist.draftsDatedMonth'); } },
  { id: 'categorize', get title() { return booksShared.t('closeChecklist.everyTransactionHasAccount'); } },
  { id: 'reconcile', get title() { return booksShared.t('closeChecklist.bankLinesMatched'); } },
  { id: 'trial-balance', get title() { return booksShared.t('closeChecklist.trialBalanceBalances'); } },
  { id: 'anomalies', get title() { return booksShared.t('closeChecklist.flaggedTransactionsReviewed'); } },
  { id: 'aging', get title() { return booksShared.t('closeChecklist.oldReceivablesPayablesReviewed'); } },
  { id: 'depreciation', get title() { return booksShared.t('closeChecklist.depreciationPosted'); } },
  { id: 'postings', get title() { return booksShared.t('closeChecklist.invoicesBillsCreditsMatchLedger'); } },
] as const;

export type CloseItemId = typeof CLOSE_CHECKLIST_ITEMS[number]['id'];
export const CLOSE_ITEM_IDS: readonly string[] = CLOSE_CHECKLIST_ITEMS.map(i => i.id);

export type CloseItemStatus = 'done' | 'attention' | 'blocker';

export interface CloseItem {
  id: CloseItemId;
  title: string;
  status: CloseItemStatus;
  detail: string;
  count: number;
}

interface DatedDoc { date?: string; status?: string; deletedAt?: unknown }

export interface CloseChecklistInput {
  month: string;
  /** Workspace home currency, used to compare foreign-currency documents with their postings. */
  baseCurrency: string;
  transactions: Transaction[];
  bankLines: Array<{ date?: string; status?: string; matchedTransactionId?: string | null }>;
  invoices: Invoice[];
  bills: Bill[];
  /** #643: checked against the ledger like invoices and bills */
  creditNotes?: CreditNote[];
  vendorCredits?: VendorCredit[];
  journalEntries?: DatedDoc[];
  assets?: FixedAsset[];
}

const inMonth = (date: string | undefined, month: string) => !!date && date.slice(0, 7) === month;

/** Ignored duplicates were reviewed and are outside both close reconciliation counts. */
export function closeBankLines<T extends CloseChecklistInput['bankLines'][number]>(lines: T[], month: string): T[] {
  return lines.filter(line => inMonth(line.date, month) && line.status !== 'ignored');
}

export function needsBankMatch(line: CloseChecklistInput['bankLines'][number]): boolean {
  return line.status === 'pending' || !line.matchedTransactionId;
}

export function buildCloseChecklist(input: CloseChecklistInput): CloseItem[] {
  const { month } = input;
  const end = monthEnd(month);
  const title = (id: CloseItemId) => CLOSE_CHECKLIST_ITEMS.find(i => i.id === id)!.title;
  const isDraft = (d: DatedDoc) => d.status === 'draft' && !d.deletedAt && inMonth(d.date, month);

  const drafts = [...input.transactions, ...input.invoices, ...input.bills, ...(input.journalEntries || [])].filter(d => isDraft(d as DatedDoc)).length;

  const posted = input.transactions.filter(t => isPostable(t) && inMonth(t.date, month));
  const uncategorized = posted.filter(t => (t.lines || []).some(l => !l.accountId || l.accountId === 'uncategorized')).length;

  const bankInMonth = closeBankLines(input.bankLines, month);
  const unmatched = bankInMonth.filter(needsBankMatch).length;
  const countedBankLines = bankInMonth.length;

  let balance = 0;
  for (const t of input.transactions) {
    if (!isPostable(t) || !t.date || t.date.slice(0, 10) > end) continue;
    for (const l of t.lines || []) balance += lineAmount(l, t, input.baseCurrency);
  }

  const flagged = posted.filter(t => t.status === 'flagged').length;

  const cutoff = addDaysYMD(end, -60);
  const isOld = (d: Invoice | Bill) => isOpenInvoice(d) && calculateAmountDue(d) > 0
    && (!d.date || d.date.slice(0, 10) <= end) && !!d.dueDate && d.dueDate.slice(0, 10) < cutoff;
  const old = input.invoices.filter(isOld).length + input.bills.filter(isOld).length;

  const mismatches = postingMismatchesThrough(input, end);

  const undepreciated = (input.assets || []).filter(a => a.status !== 'disposed' && depreciationThrough(a, month) > (a.accumulatedDepreciationCents || 0)).length;

  return [
    { id: 'drafts', title: title('drafts'), count: drafts,
      status: drafts ? 'blocker' : 'done',
      detail: drafts ? (drafts === 1 ? booksWords.t('closeChecklist.1DraftDatedMonthPost') : booksWords.t('closeChecklist.draftsDatedMonthPostRe', { drafts })) : booksWords.t('closeChecklist.noDraftsDatedMonth') },
    { id: 'categorize', title: title('categorize'), count: uncategorized,
      status: uncategorized ? 'attention' : 'done',
      detail: uncategorized ? (uncategorized === 1 ? booksWords.t('closeChecklist.1TransactionWithoutAccount') : booksWords.t('closeChecklist.transactionsWithoutAccount', { uncategorized })) : booksWords.t('closeChecklist.allTransactionsHaveAccount') },
    { id: 'reconcile', title: title('reconcile'), count: unmatched,
      status: unmatched ? 'attention' : 'done',
      detail: countedBankLines === 0 ? (input.bankLines.some(l => inMonth(l.date, month)) ? booksWords.t('closeChecklist.noBankLinesLeftMatch') : booksWords.t('closeChecklist.noBankLinesMonth')) : unmatched ? (unmatched === 1 ? booksWords.t('closeChecklist.1BankLineNotMatched') : booksWords.t('closeChecklist.bankLinesNotMatchedYet', { unmatched })) : (countedBankLines === 1 ? booksWords.t('closeChecklist.all1BankLineMatched') : booksWords.t('closeChecklist.allBankLinesMatched', { countedBankLines })) },
    { id: 'trial-balance', title: title('trial-balance'), count: balance === 0 ? 0 : 1,
      status: balance === 0 ? 'done' : 'blocker',
      detail: balance === 0 ? booksWords.t('closeChecklist.debitsEqualCreditsThroughEnd') : booksWords.t('closeChecklist.outBalanceCentsThroughEnd', { balance: formatMoney(balance, input.baseCurrency) }) },
    { id: 'anomalies', title: title('anomalies'), count: flagged,
      status: flagged ? 'attention' : 'done',
      detail: flagged ? (flagged === 1 ? booksWords.t('closeChecklist.1FlaggedTransactionReview') : booksWords.t('closeChecklist.flaggedTransactionsReview', { flagged })) : booksWords.t('closeChecklist.noFlaggedTransactions') },
    { id: 'aging', title: title('aging'), count: old,
      status: old ? 'attention' : 'done',
      detail: old ? (old === 1 ? booksWords.t('closeChecklist.1InvoiceBillMoreThan', { end }) : booksWords.t('closeChecklist.invoicesBillsMoreThan60', { old, end })) : booksWords.t('closeChecklist.noCurrentlyUnpaidDocumentMore', { end }) },
    { id: 'depreciation', title: title('depreciation'), count: undepreciated,
      status: undepreciated ? 'attention' : 'done',
      detail: undepreciated ? (undepreciated === 1 ? booksWords.t('closeChecklist.1FixedAssetNotDepreciated') : booksWords.t('closeChecklist.fixedAssetsNotDepreciatedThrough', { undepreciated })) : booksWords.t('closeChecklist.fixedAssetsDepreciatedThroughMonth') },
    { id: 'postings', title: title('postings'), count: mismatches.length,
      status: mismatches.length ? 'attention' : 'done',
      detail: mismatches.length ? (mismatches.length === 1 ? booksWords.t('closeChecklist.1DocumentWhoseLedgerEntry') : booksWords.t('closeChecklist.documentsWhoseLedgerEntryMissing', { count: mismatches.length })) : booksWords.t('closeChecklist.everyInvoiceBillCreditNote') },
  ];
}

/** Invoices, bills, credit notes and vendor credits dated through `end` whose ledger entry doesn't match (src/lib/postingCheck.ts). */
export function postingMismatchesThrough(input: Pick<CloseChecklistInput, 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits' | 'transactions' | 'baseCurrency'>, end: string): PostingMismatch[] {
  const through = <T extends { date?: string }>(docs: T[]) => docs.filter(d => !d.date || d.date.slice(0, 10) <= end);
  return findPostingMismatches({
    invoices: through(input.invoices),
    bills: through(input.bills),
    creditNotes: through(input.creditNotes || []),
    vendorCredits: through(input.vendorCredits || []),
    transactions: input.transactions,
    baseCurrency: input.baseCurrency,
  });
}

export interface SignOff { by: string; at: string; note?: string }

/** Ready to close: nothing blocks, and every item that needs attention has been signed off. */
export function readyToClose(items: Array<Pick<CloseItem, 'status' | 'title' | 'detail'> & { id: string }>, signOffs: Record<string, SignOff | undefined> = {}): { ready: boolean; reason?: string } {
  const blocker = items.find(i => i.status === 'blocker');
  if (blocker) return { ready: false, reason: blocker.detail };
  const unsigned = items.filter(i => i.status === 'attention' && !signOffs[i.id]);
  if (unsigned.length) return { ready: false, reason: booksWords.t('closeChecklist.reviewSignOff', { unsigned: unsigned.map(i => i.title).join(', ') }) };
  return { ready: true };
}
