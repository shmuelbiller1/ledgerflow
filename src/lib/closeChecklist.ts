/**
 * Month-end close checklist (R-01, R-08). Pure: computed from the month's data, the same way on
 * every screen. Each item is done, needs attention (someone reviews it and signs it off, R-02),
 * or blocks the close (drafts dated in the month would be stuck once it closes; an unbalanced
 * trial balance means the books are wrong). The server refuses a close with drafts in it too.
 */
import type { Bill, ChartAccount, CreditNote, DimensionDefinition, FixedAsset, Invoice, Transaction, VendorCredit } from '../types';
import { formatMoney } from './moneyFormat';
import { isOpenInvoice, isPostable, lineAmount } from './txFilters';
import { addDaysYMD } from './fiscalCalendar';
import { monthEnd } from './periodLock';
import { depreciationThrough } from '../areas/assets/domain/depreciationEngine';
import { calculateAmountDue } from './documentMath';
import { openDueDay } from '../areas/sales/domain/heldBack';
import { findPostingMismatches } from './postingCheck';
import type { PostingMismatch } from './postingCheck';
import { booksShared } from '../locales/areas/books-shared';
import { companyOutOfBalanceProblems, duplicateEntryProblems, missingCompanyProblems, negativeSavingsProblems, personalCostProblems } from './bookProblems';

export const CLOSE_CHECKLIST_ITEMS = [
  { id: 'drafts', get title() { return booksShared.t('closeChecklist.draftsDatedMonth'); } },
  { id: 'categorize', get title() { return booksShared.t('closeChecklist.everyTransactionHasAccount'); } },
  { id: 'reconcile', get title() { return booksShared.t('closeChecklist.bankLinesMatched'); } },
  { id: 'trial-balance', get title() { return booksShared.t('closeChecklist.trialBalanceBalances'); } },
  { id: 'duplicate-entry', get title() { return booksShared.t('closeChecklist.identicalEntries'); } },
  { id: 'negative-savings', get title() { return booksShared.t('closeChecklist.negativeSavingsAccounts'); } },
  { id: 'personal-cost', get title() { return booksShared.t('closeChecklist.personalCostsPaidCompanyMoney'); } },
  { id: 'missing-company', get title() { return booksShared.t('closeChecklist.everyLineHasCompany'); } },
  { id: 'anomalies', get title() { return booksShared.t('closeChecklist.flaggedTransactionsReviewed'); } },
  { id: 'aging', get title() { return booksShared.t('closeChecklist.oldReceivablesPayablesReviewed'); } },
  { id: 'depreciation', get title() { return booksShared.t('closeChecklist.depreciationPosted'); } },
  { id: 'postings', get title() { return booksShared.t('closeChecklist.invoicesBillsCreditsMatchLedger'); } },
  { id: 'receivables', get title() { return booksShared.t('closeChecklist.receivablesAgree'); } },
  { id: 'payables', get title() { return booksShared.t('closeChecklist.payablesAgree'); } },
  { id: 'stock', get title() { return booksShared.t('closeChecklist.stockAgrees'); } },
  { id: 'rates', get title() { return booksShared.t('closeChecklist.ratesDone'); } },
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

/**
 * What the records add up to on the last day of the month beside what their account holds then: open invoices and
 * credits, open bills and credits, the value of the stock. The server works them out (monthEndAgreements.ts), since
 * what was open on a past day needs every settlement since.
 */
export interface CloseAgreement { id: 'receivables' | 'payables' | 'stock'; recordsCents: number; booksCents: number }

/** How many invoices and bills in another currency, open on the last day of the month, still wait for that day's rates. */
export interface CloseRates { open: number; currencies: string[]; done: boolean }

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
  /** left out where they are not known: those steps are then not in the list */
  agreements?: readonly CloseAgreement[];
  /** worked out by the server, as the agreements are; left out when nothing in another currency was open */
  rates?: CloseRates;
  /** Chart of accounts, for checks that name an account. */
  accounts?: ChartAccount[];
  /** The workspace's labels, for checks that need the company axis. */
  dimensions?: DimensionDefinition[];
}

const inMonth = (date: string | undefined, month: string) => !!date && date.slice(0, 7) === month;

/** Ignored duplicates were reviewed and are outside both close reconciliation counts. */
export function closeBankLines<T extends CloseChecklistInput['bankLines'][number]>(lines: T[], month: string): T[] {
  return lines.filter(line => inMonth(line.date, month) && line.status !== 'ignored');
}

export function needsBankMatch(line: CloseChecklistInput['bankLines'][number]): boolean {
  return line.status === 'pending' || !line.matchedTransactionId;
}

/** One record behind an item: enough to find it, and nothing somebody typed into it. */
export interface CloseRecord { collection: string; id: string; number?: string; date?: string }
type Found = { id?: string; number?: string; date?: string };
export const closeRecord = (collection: string, record: unknown): CloseRecord => {
  const { id = '', number, date } = record as Found;
  return { collection, id, ...(number ? { number } : {}), ...(date ? { date: date.slice(0, 10) } : {}) };
};
const MISMATCHED = { invoice: 'invoices', bill: 'bills', 'credit-note': 'creditNotes', 'vendor-credit': 'vendorCredits' } as const;

/** The records that keep each item from being done: the checklist counts these, and an app or Flo is told which they are. */
export function closeChecklistRecords(input: CloseChecklistInput): Record<Exclude<CloseItemId, 'trial-balance' | 'rates' | 'duplicate-entry' | 'negative-savings' | 'personal-cost' | 'missing-company' | CloseAgreement['id']>, CloseRecord[]> {
  const { month } = input;
  const end = monthEnd(month);
  const drafts = ([['transactions', input.transactions], ['invoices', input.invoices], ['bills', input.bills], ['journalEntries', input.journalEntries || []]] as const)
    .flatMap(([collection, rows]) => (rows as DatedDoc[]).filter(d => d.status === 'draft' && !d.deletedAt && inMonth(d.date, month)).map(d => closeRecord(collection, d)));
  const posted = input.transactions.filter(t => isPostable(t) && inMonth(t.date, month));
  const cutoff = addDaysYMD(end, -60);
  const isOld = (d: Invoice | Bill) => isOpenInvoice(d) && calculateAmountDue(d) > 0
    && (!d.date || d.date.slice(0, 10) <= end) && !!d.dueDate && !!openDueDay(d) && openDueDay(d) < cutoff;
  return {
    drafts,
    categorize: posted.filter(t => (t.lines || []).some(l => !l.accountId || l.accountId === 'uncategorized')).map(t => closeRecord('transactions', t)),
    reconcile: closeBankLines(input.bankLines, month).filter(needsBankMatch).map(line => closeRecord('bankLines', line)),
    anomalies: posted.filter(t => t.status === 'flagged').map(t => closeRecord('transactions', t)),
    aging: [...input.invoices.filter(isOld).map(d => closeRecord('invoices', d)), ...input.bills.filter(isOld).map(d => closeRecord('bills', d))],
    depreciation: (input.assets || []).filter(a => a.status !== 'disposed' && depreciationThrough(a, month) > (a.accumulatedDepreciationCents || 0)).map(a => ({ collection: 'assets', id: a.id })),
    postings: postingMismatchesThrough(input, end).map(m => ({ collection: MISMATCHED[m.kind], id: m.id, ...(m.number ? { number: m.number } : {}) })),
  };
}

export function buildCloseChecklist(input: CloseChecklistInput, records = closeChecklistRecords(input)): CloseItem[] {
  const { month } = input;
  const end = monthEnd(month);
  const title = (id: CloseItemId) => CLOSE_CHECKLIST_ITEMS.find(i => i.id === id)!.title;
  const drafts = records.drafts.length, uncategorized = records.categorize.length, unmatched = records.reconcile.length;
  const flagged = records.anomalies.length, old = records.aging.length, undepreciated = records.depreciation.length, mismatches = records.postings;
  const countedBankLines = closeBankLines(input.bankLines, month).length;

  let balance = 0;
  for (const t of input.transactions) {
    if (!isPostable(t) || !t.date || t.date.slice(0, 10) > end) continue;
    for (const l of t.lines || []) balance += lineAmount(l, t, input.baseCurrency);
  }
  const companyProblems = companyOutOfBalanceProblems(input.transactions, input.dimensions, input.baseCurrency, end);
  const duplicateProblems = duplicateEntryProblems(input.transactions, input.accounts, input.baseCurrency, end);
  const savingsProblems = negativeSavingsProblems(input.accounts, input.transactions, input.baseCurrency, end);
  const personalProblems = personalCostProblems(input.transactions, input.accounts, input.baseCurrency, end);
  const missingCompany = missingCompanyProblems(input.transactions, input.dimensions, input.accounts, input.baseCurrency, end);
  const trialCount = (balance === 0 ? 0 : 1) + companyProblems.length;
  const trialDetail = [
    ...(balance === 0 ? [] : [booksShared.t('closeChecklist.outBalanceCentsThroughEnd', { balance: formatMoney(balance, input.baseCurrency) })]),
    ...companyProblems.map(problem => booksShared.t('closeChecklist.companyOutOfBalanceThrough', {
      company: problem.company, amount: formatMoney(Math.abs(problem.cents), input.baseCurrency), end,
    })),
  ].join(' ');

  return [
    { id: 'drafts', title: title('drafts'), count: drafts,
      status: drafts ? 'blocker' : 'done',
      detail: drafts ? (drafts === 1 ? booksShared.t('closeChecklist.1DraftDatedMonthPost') : booksShared.t('closeChecklist.draftsDatedMonthPostRe', { drafts })) : booksShared.t('closeChecklist.noDraftsDatedMonth') },
    { id: 'categorize', title: title('categorize'), count: uncategorized,
      status: uncategorized ? 'attention' : 'done',
      detail: uncategorized ? (uncategorized === 1 ? booksShared.t('closeChecklist.1TransactionWithoutAccount') : booksShared.t('closeChecklist.transactionsWithoutAccount', { uncategorized })) : booksShared.t('closeChecklist.allTransactionsHaveAccount') },
    { id: 'reconcile', title: title('reconcile'), count: unmatched,
      status: unmatched ? 'attention' : 'done',
      detail: countedBankLines === 0 ? (input.bankLines.some(l => inMonth(l.date, month)) ? booksShared.t('closeChecklist.noBankLinesLeftMatch') : booksShared.t('closeChecklist.noBankLinesMonth')) : unmatched ? (unmatched === 1 ? booksShared.t('closeChecklist.1BankLineNotMatched') : booksShared.t('closeChecklist.bankLinesNotMatchedYet', { unmatched })) : (countedBankLines === 1 ? booksShared.t('closeChecklist.all1BankLineMatched') : booksShared.t('closeChecklist.allBankLinesMatched', { countedBankLines })) },
    { id: 'trial-balance', title: title('trial-balance'), count: trialCount,
      status: trialCount ? 'blocker' : 'done',
      detail: trialCount ? trialDetail : booksShared.t('closeChecklist.debitsEqualCreditsThroughEnd') },
    { id: 'duplicate-entry', title: title('duplicate-entry'), count: duplicateProblems.length,
      status: duplicateProblems.length ? 'blocker' : 'done',
      detail: duplicateProblems.length ? duplicateProblems.map(problem => booksShared.t('closeChecklist.identicalEntriesBlockClose', {
        detail: booksShared.t('dataChecks.identicalEntriesSameDateAmountAccounts', {
          date: problem.date, amount: formatMoney(problem.amountCents, input.baseCurrency), accounts: problem.accountNames.join(', '),
        }),
      })).join(' ') : booksShared.t('closeChecklist.noIdenticalEntriesFound') },
    { id: 'negative-savings', title: title('negative-savings'), count: savingsProblems.length,
      status: savingsProblems.length ? 'blocker' : 'done',
      detail: savingsProblems.length ? savingsProblems.map(problem => booksShared.t('closeChecklist.negativeSavingsThrough', {
        account: problem.accountName, amount: formatMoney(Math.abs(problem.cents), input.baseCurrency), end,
      })).join(' ') : booksShared.t('closeChecklist.noNegativeSavings') },
    { id: 'personal-cost', title: title('personal-cost'), count: personalProblems.length,
      status: personalProblems.length ? 'blocker' : 'done',
      detail: personalProblems.length ? personalProblems.map(problem => booksShared.t('closeChecklist.personalCostThrough', {
        account: problem.accountName, amount: formatMoney(problem.amountCents, input.baseCurrency), source: problem.sourceAccountName, end,
      })).join(' ') : booksShared.t('closeChecklist.noPersonalCostsFound') },
    { id: 'missing-company', title: title('missing-company'), count: missingCompany.length,
      status: missingCompany.length ? 'blocker' : 'done',
      detail: missingCompany.length ? missingCompany.map(problem => booksShared.t('closeChecklist.missingCompanyLineThrough', {
        description: problem.description, axis: problem.axisName, account: problem.accountName,
        amount: formatMoney(problem.amountCents, input.baseCurrency), date: problem.date,
      })).join(' ') : booksShared.t('closeChecklist.allLinesHaveCompany') },
    { id: 'anomalies', title: title('anomalies'), count: flagged,
      status: flagged ? 'attention' : 'done',
      detail: flagged ? (flagged === 1 ? booksShared.t('closeChecklist.1FlaggedTransactionReview') : booksShared.t('closeChecklist.flaggedTransactionsReview', { flagged })) : booksShared.t('closeChecklist.noFlaggedTransactions') },
    { id: 'aging', title: title('aging'), count: old,
      status: old ? 'attention' : 'done',
      detail: old ? (old === 1 ? booksShared.t('closeChecklist.1InvoiceBillMoreThan', { end }) : booksShared.t('closeChecklist.invoicesBillsMoreThan60', { old, end })) : booksShared.t('closeChecklist.noCurrentlyUnpaidDocumentMore', { end }) },
    { id: 'depreciation', title: title('depreciation'), count: undepreciated,
      status: undepreciated ? 'attention' : 'done',
      detail: undepreciated ? (undepreciated === 1 ? booksShared.t('closeChecklist.1FixedAssetNotDepreciated') : booksShared.t('closeChecklist.fixedAssetsNotDepreciatedThrough', { undepreciated })) : booksShared.t('closeChecklist.fixedAssetsDepreciatedThroughMonth') },
    { id: 'postings', title: title('postings'), count: mismatches.length,
      status: mismatches.length ? 'attention' : 'done',
      detail: mismatches.length ? (mismatches.length === 1 ? booksShared.t('closeChecklist.1DocumentWhoseLedgerEntry') : booksShared.t('closeChecklist.documentsWhoseLedgerEntryMissing', { count: mismatches.length })) : booksShared.t('closeChecklist.everyInvoiceBillCreditNote') },
    ...(input.agreements ?? []).map(({ id, recordsCents, booksCents }): CloseItem => {
      const agrees = recordsCents === booksCents, money = (cents: number) => formatMoney(cents, input.baseCurrency);
      return {
        id, title: title(id), count: agrees ? 0 : 1, status: agrees ? 'done' : 'attention',
        detail: agrees ? booksShared.t('closeChecklist.bothSay', { amount: money(booksCents), end })
          : booksShared.t(`closeChecklist.${id}Differ`, { records: money(recordsCents), books: money(booksCents), difference: money(booksCents - recordsCents), end }),
      };
    }),
    ...(input.rates ? [input.rates].map(({ open, currencies, done }): CloseItem => ({
      id: 'rates', title: title('rates'), count: done ? 0 : open, status: done ? 'done' : 'attention',
      detail: done ? booksShared.t('closeChecklist.ratesPosted', { end }) : booksShared.t('closeChecklist.ratesMissing', { count: open, currencies: currencies.join(', '), end }),
    })) : []),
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
  if (unsigned.length) return { ready: false, reason: booksShared.t('closeChecklist.reviewSignOff', { unsigned: unsigned.map(i => i.title).join(', ') }) };
  return { ready: true };
}
