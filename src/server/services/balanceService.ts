/**
 * Balances on the server (L-123 step 1, docs/design/L-123-server-balances.md).
 *
 * A snapshot per closed year end (`periodBalances`, supabase/migrations/20261023000000_period_balances.sql) holds,
 * over every postable entry dated on or before `asOf`:
 * - `accounts`: base-currency cents per account id, debit positive (the accounts' own opening balances are not in
 *   it: the reports add them, as today);
 * - `byLabel`: label kind → value → account → cents, for every kind present at build time ("Unassigned" included,
 *   so each kind adds back to `accounts`);
 * - `retainedEarnings`: the cumulative profit (income − cost of goods − expenses, profit positive, the balance
 *   sheet's `netIncome`);
 * - `entryCount` and `checksum` (sha256 over the ids and update times of the entries it sums);
 * - (step 2, for reports that show more than a net balance) `debits` and `credits` per account (each positive),
 *   `lines` (how many lines each account has) and `labelLines` (kind → value → number of lines). A snapshot built
 *   before step 2 has none of them: `balancesAsOf` then leaves them out, and the reports that need them read every
 *   entry as before until the snapshot is rebuilt.
 *
 * The rule: balance at D = the newest fresh snapshot with `asOf` ≤ D, plus the postable entries dated after `asOf`
 * and on or before D. (The design says `asOf` < D; at D = `asOf` both give the same figures, and ≤ spares the
 * year-end balance sheet from reading the whole year.) A snapshot the database trigger marked stale is never read.
 * Dates are book dates: an entry stored with a clock time counts on its calendar day (`transactionDate`).
 */
import type { Bill, ChartAccount, CreditNote, Customer, InventoryItem, Invoice, Transaction, Vendor, DimensionNode } from '../../types';
import type { Firestore } from '../db/firestore';
import { BookCurrencyMissingError, bookCurrencyFrom, booksCurrency } from '../../lib/bookCurrency';
import { customerGrossProfit } from '../../lib/customerGrossProfit';
import { customerLifetimeValue, type CustomerLifetimeValueReport } from '../../lib/customerLifetimeValue';
import { grossMarginByItemGroup, monthsBetween } from '../../lib/grossMarginByGroup';
import { expenseChartLeaves, invoicePaymentPoints, type ExpenseChartLeaf } from '../../lib/chartExploration';
import { spreadWaterfall, type SpreadSide, type Waterfall } from '../../lib/spreadWaterfall';
import { registrationThresholdWatch, type RegistrationThresholdWatch } from '../../lib/registrationThresholdWatch';
import type { TaxProfiles } from '../../areas/tax/domain/tax/profile';
import type { FactSources } from '../../lib/rules/facts';
import { purchaseTrendsByVendor, salesTrends, type TrendRow } from '../../lib/documentTrends';
import { profitabilityLines, type ProfitabilityBy, type ProfitabilityInput, type ProfitabilityLine } from '../../lib/profitabilityLines';
import { calculateFilteredTotals, isPostable, type JournalTotalsView } from '../../lib/txFilters';
import { activityByMonth, type ActivityByMonth, type PendingReversals, PENDING_REVERSAL, type PreviewLock, withoutReplacedPostings } from '../../lib/periodActivity';
import { effectiveLockDate, type LockException, type PeriodLockSettings } from '../../lib/periodLock';
import { todayIn } from './postingContextLoader';
import { namedParty } from '../../areas/reports/domain/partyOfEntry';
import { customersOfEntries, partiesOfEntries } from '../../areas/reports/server/customersOfEntries';
import { computeExpenseByCategory, computeIncomeBySource, computeMonthlyAverages, computeTagReport, computeTopExpensesAndIncome, type CategoryExpenseBreakdown, type IncomeBySourceBreakdown, type MonthlyAverageSummary, type TagBreakdown, type TopLineItem } from '../../lib/reportGenerators';
import { computeSalesByItem, type SalesByItemReport } from '../reports/itemReports';
import { computeTransactionsByReference, type TransactionsByReference } from '../reports/referenceReport';
import { computeGeneralLedger } from '../reports/computeReports';
import { entryMatcher, ENTRY_QUERY_LIMIT, type EntryQuery } from '../../lib/entryQuery';
import { searchLabelsOf } from '../../lib/labelSearch';
import { loadLabelCatalog } from '../reports/labelledReports';
import { balancesAsOf, DATE, entryOf, nextDay, type Entry } from './balanceSnapshots';

export {
  UNASSIGNED,
  snapshotId,
  periodBalancesReady,
  resetPeriodBalancesReadyForTests,
  labelKinds,
  sumEntries,
  snapshotFromEntries,
  bookCurrencyOf,
  readSnapshotInputs,
  writeSnapshot,
  buildSnapshot,
  snapshotsOf,
  freshSnapshot,
  balancesAsOf,
  snapshotRebuildDates,
  snapshotRebuildPlan,
  rebuildSnapshotsInTransaction,
  rebuildSnapshots,
} from './balanceSnapshots';
export type { Cents, LabelCents, PeriodBalances, BalancesAsOf, Sums } from './balanceSnapshots';

/** The workspace's lock, for a preview of what saving a document would post (#444). */
async function previewLock(db: Firestore, workspaceId: string, uid: string): Promise<PreviewLock | undefined> {
  // the lock that applies to this user (a soft close counts for a bookkeeper), and today in the workspace's time
  // zone: the same rules the save follows (postingContextLoader), so the preview and the books agree (Codex on #447)
  const ws = (await db.collection('workspaces').doc(workspaceId).get()).data() as (PeriodLockSettings & { lockException?: LockException | null; timezone?: string }) | undefined;
  const lockDate = ws ? effectiveLockDate(ws, uid) : null;
  if (!ws || !lockDate) return undefined;
  return { lockDate, lockException: ws.lockException ?? null, today: todayIn(ws.timezone) };
}

/** The books' currency, for entries that carry no stored home amount. */
async function homeCurrencyOf(db: Firestore, workspaceId: string): Promise<string> {
  return booksCurrency((await db.collection('workspaces').doc(workspaceId).get()).data());
}

/** Every entry of document `id` at any date: its own posting and the ones made for it as a bill or an invoice. */
async function documentHistory(db: Firestore, workspaceId: string, id: string): Promise<Entry[]> {
  const tx = db.collection('transactions').where('workspaceId', '==', workspaceId);
  const [bills, invoices, own] = await Promise.all([
    tx.where('metadata.billId', '==', id).get(), tx.where('metadata.invoiceId', '==', id).get(), db.collection('transactions').doc(id).get(),
  ]);
  const seen = new Map<string, Entry>();
  for (const d of [...bills.docs, ...invoices.docs]) seen.set(d.id, entryOf(d));
  const ownData = own.exists ? own.data() as Transaction : null;
  if (ownData && ownData.workspaceId === workspaceId) seen.set(own.id, { ...ownData, id: own.id });
  return [...seen.values()];
}

/**
 * L-123 step 3e: activity per account per month (net, gross debits, gross credits) and entry counts over every
 * postable entry dated `from`…`to` (src/lib/periodActivity.ts). Reads the entries of the range only, no snapshot.
 */
/** `excludeDocumentId`: the document being edited; the postings its save would replace are left out (BudgetLeft counts its new amount). */
export async function activityOver(db: Firestore, workspaceId: string, from: string, to: string, excludeDocumentId?: string, uid = ''): Promise<{ months: ActivityByMonth; entriesRead: number; pendingReversal?: PendingReversals }> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error(`An activity range is two YYYY-MM-DD dates, from ≤ to (got "${from}", "${to}")`);
  const homeCurrency = await homeCurrencyOf(db, workspaceId);
  const snap = await db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to)).get();
  const entries = snap.docs.map(entryOf);
  const counted = excludeDocumentId
    // which postings a save replaces depends on reversals at any date, not only those inside the range
    ? withoutReplacedPostings(entries, excludeDocumentId, await documentHistory(db, workspaceId, excludeDocumentId), await previewLock(db, workspaceId, uid), homeCurrency) : entries;
  // the reversals a save would post (#444), on their own too: the browser adds them to the months it supplies
  // itself when it does not hold the locked posting (Codex on #447)
  const pending = counted.filter(t => t.id.endsWith(PENDING_REVERSAL));
  return { months: activityByMonth(counted, from, to, homeCurrency), entriesRead: entries.length, ...(pending.length ? { pendingReversal: Object.fromEntries(pending.map(t => [t.id, activityByMonth([t], from, to, homeCurrency)])) } : {}) };
}

/**
 * L-123 step 4a: the largest single expense and income lines dated `from`…`to` over every postable entry (what
 * `computeTopExpensesAndIncome` gives over the full history). Entries dated from `from` on are read, not only to `to`:
 * a reversal dated after the range still takes the entry it reverses (dated inside it) out of the list, as it does in
 * the browser. Only a reversal dated before `from` that reverses an entry inside the range is not seen.
 */
/**
 * The chart and every entry dated `from` on (postable or not, as the browser passes its loaded list), for the range
 * reports below: entries after the range are read too, so a reversal dated after it still cancels the entry it reverses.
 */
async function accountsAndEntriesFrom(db: Firestore, workspaceId: string, from: string, to: string, throughTo = false): Promise<{ accounts: ChartAccount[]; entries: ReturnType<typeof entryOf>[] }> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error(`A report range is two YYYY-MM-DD dates, from ≤ to (got "${from}", "${to}")`);
  const [accountsSnap, entriesSnap] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    (throughTo
      ? db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to))
      : db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '>=', from)).get(),
  ]);
  return { accounts: accountsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount), entries: entriesSnap.docs.map(entryOf) };
}

/** The base currency for legacy transaction-line conversion in report aggregations. */
async function reportBookCurrency(db: Firestore, workspaceId: string): Promise<string> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  return bookCurrency(snap.data() as { currency?: unknown } | undefined);
}

/**
 * L-123 step 4a: the largest single expense and income lines dated `from`…`to` over every postable entry (what
 * `computeTopExpensesAndIncome` gives over the full history). Only a reversal dated before `from` that reverses an
 * entry inside the range is not seen.
 */
export async function topLinesOver(db: Firestore, workspaceId: string, from: string, to: string, limit: number): Promise<{ topExpenses: TopLineItem[]; topIncome: TopLineItem[]; entriesRead: number }> {
  const [{ accounts, entries }, currency] = await Promise.all([accountsAndEntriesFrom(db, workspaceId, from, to), reportBookCurrency(db, workspaceId)]);
  return { ...computeTopExpensesAndIncome(accounts, entries, limit, from, to, currency), entriesRead: entries.length };
}

/**
 * L-123 step 4b: the sales-by-item report (`computeSalesByItem`) over every invoice dated `from`…`to`, with the cost
 * of goods sold posted for those invoices and the reversals of those postings (at any date), so a capped browser
 * list of invoices or entries does not leave sales out or show an estimated cost where one was posted.
 */
/**
 * Every invoice dated `from`…`to`, the items and accounts, the cost of goods sold posted for those invoices and the
 * reversals of those postings (at any date): what the sales-by-item and profitability reports read.
 */
async function invoiceSalesInputs(db: Firestore, workspaceId: string, from: string, to: string) {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error(`A sales range is two YYYY-MM-DD dates, from ≤ to (got "${from}", "${to}")`);
  const [accountsSnap, itemsSnap, invoicesSnap, creditNotesSnap, workspaceSnap] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    db.collection('inventory').where('workspaceId', '==', workspaceId).get(),
    db.collection('invoices').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to)).get(),
    db.collection('creditNotes').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to)).get(),
    db.collection('workspaces').doc(workspaceId).get(),
  ]);
  const accounts = accountsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  const items = itemsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as InventoryItem);
  const invoices = invoicesSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Invoice);
  const creditNotes = creditNotesSnap.docs.map(d => ({ ...d.data(), id: d.id }) as CreditNote);
  const chunks = <T>(list: T[], size = 100) => { const out: T[][] = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
  const tx = () => db.collection('transactions').where('workspaceId', '==', workspaceId);
  const cogs: Transaction[] = [];
  for (const ids of chunks(invoices.map(i => i.id))) {
    cogs.push(...(await tx().where('metadata.cogsForInvoiceId', 'in', ids).get()).docs.map(entryOf));
  }
  for (const ids of chunks(creditNotes.map(c => c.id))) {
    cogs.push(...(await tx().where('metadata.creditNoteId', 'in', ids).get()).docs.map(entryOf));
  }
  const reversals: Transaction[] = [];
  for (const ids of chunks(cogs.map(t => t.id))) {
    reversals.push(...(await tx().where('metadata.reversesTxId', 'in', ids).get()).docs.map(entryOf));
  }
  // the reversal of a voided credit note names both the note and the entry it reverses, so it is found twice
  const related = [...new Map([...cogs, ...reversals].map(t => [t.id, t])).values()];
  // Fetch invoices referenced by in-period credit notes even when dated outside [from, to], so credit
  // attribution and return weights see the original lines while date filters keep out-of-period sales out.
  const loadedInvoiceIds = new Set(invoices.map(i => i.id));
  const missingCreditedInvoiceIds = [...new Set(
    creditNotes
      .map(c => c.invoiceId)
      .filter((id): id is string => typeof id === 'string' && id !== '' && !loadedInvoiceIds.has(id)),
  )];
  const contextInvoices: Invoice[] = [];
  for (const ids of chunks(missingCreditedInvoiceIds)) {
    contextInvoices.push(
      ...(await db.collection('invoices').where('workspaceId', '==', workspaceId).where('__name__', 'in', ids).get()).docs
        .map(d => ({ ...d.data(), id: d.id }) as Invoice),
    );
  }
  // CUR-1b: the amounts are the books' own; without a currency there is nothing to name them in
  const baseCurrency = bookCurrency(workspaceSnap.data() as { currency?: unknown } | undefined);
  return {
    accounts,
    items,
    invoices: contextInvoices.length > 0 ? [...invoices, ...contextInvoices] : invoices,
    invoicesRead: invoices.length,
    creditNotes,
    transactions: related,
    baseCurrency,
  };
}

export async function salesByItemOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<SalesByItemReport & { invoicesRead: number }> {
  const { accounts, items, invoices, invoicesRead, creditNotes, transactions, baseCurrency } = await invoiceSalesInputs(db, workspaceId, from, to);
  return { ...computeSalesByItem({ invoices, creditNotes, items, transactions, accounts, baseCurrency, startDate: from, endDate: to }), invoicesRead };
}

/**
 * L-123 step 4i: profitability by customer, item or project dated `from`…`to` (profitabilityLines) over every invoice
 * of the period and the cost of goods sold posted for them; by project, also every entry from `from` on (its expenses
 * by project, and a later reversal still cancels its pair) and the projects' cost budgets.
 */
export async function profitabilityOver(db: Firestore, workspaceId: string, by: ProfitabilityBy, from: string, to: string): Promise<{ lines: ProfitabilityLine[]; invoicesRead: number }> {
  const sales = await invoiceSalesInputs(db, workspaceId, from, to);
  const ofWorkspace = async <T>(name: string) => (await db.collection(name).where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as T);
  let transactions = sales.transactions;
  let dimensionNodes: DimensionNode[] = [];
  if (by === 'project') {
    const seen = new Set(transactions.map(t => t.id));
    const [{ entries }, nodesSnap] = await Promise.all([
      accountsAndEntriesFrom(db, workspaceId, from, to),
      db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).get(),
    ]);
    transactions = [...transactions, ...entries.filter(t => !seen.has(t.id))];
    if (!nodesSnap.empty) {
      dimensionNodes = nodesSnap.docs.map(d => {
        const raw = d.data() as Partial<DimensionNode>;
        return { ...raw, id: typeof raw.id === 'string' && raw.id ? raw.id : d.id } as DimensionNode;
      });
    } else {
      const wsSnap = await db.collection('workspaces').doc(workspaceId).get();
      const legacy = (wsSnap.data() as { dimensionNodes?: DimensionNode[] } | undefined)?.dimensionNodes;
      if (Array.isArray(legacy)) dimensionNodes = legacy;
    }
  }
  const lines = profitabilityLines(by, {
    ...sales, transactions,
    customers: by === 'customer' ? await ofWorkspace<Customer>('customers') : [],
    projects: by === 'project' ? await ofWorkspace<ProfitabilityInput['projects'][number]>('projects') : [],
    dimensionNodes,
    startDate: from, endDate: to,
  });
  return { lines, invoicesRead: sales.invoicesRead };
}

/**
 * L-123 step 4d: the expense breakdown by category dated `from`…`to` over every postable entry (what
 * `computeExpenseByCategory` gives over the full history). A category can be set on a line, so per-account sums cannot
 * give it.
 */
export async function expenseByCategoryOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ categories: CategoryExpenseBreakdown[]; entriesRead: number }> {
  const [{ accounts, entries }, currency] = await Promise.all([accountsAndEntriesFrom(db, workspaceId, from, to), reportBookCurrency(db, workspaceId)]);
  return { categories: computeExpenseByCategory(accounts, entries, from, to, currency), entriesRead: entries.length };
}

/**
 * L-123 step 4e: income by source (the customer, else the payee, else the line's description, else the account) dated `from`…`to` over every
 * postable entry, what `computeIncomeBySource` gives over the full history. A source is per entry or line, so
 * per-account sums cannot give it.
 */
export async function incomeBySourceOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ sources: IncomeBySourceBreakdown[]; entriesRead: number }> {
  const [{ accounts, entries }, currency] = await Promise.all([accountsAndEntriesFrom(db, workspaceId, from, to), reportBookCurrency(db, workspaceId)]);
  return { sources: computeIncomeBySource(accounts, entries, from, to, currency, await customersOfEntries(db, workspaceId, entries)), entriesRead: entries.length };
}

/**
 * L-123 step 4f: income and expense per month of `year` and their averages over every postable entry (what
 * `computeMonthlyAverages` gives over the full history). Transfer lines are left out, so the per-account activity
 * cannot be used for it. It pairs no reversals, so only the year's own entries are read (CodeRabbit on #498).
 */
export async function monthlyAveragesOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ summary: MonthlyAverageSummary; entriesRead: number }> {
  // the route's own YYYY-01-01 / YYYY-12-31 strings, so a year below 1000 keeps its four digits (CodeRabbit on #498)
  const [{ accounts, entries }, currency] = await Promise.all([accountsAndEntriesFrom(db, workspaceId, from, to, true), reportBookCurrency(db, workspaceId)]);
  return { summary: computeMonthlyAverages(accounts, entries, Number(from.slice(0, 4)), currency), entriesRead: entries.length };
}

/**
 * L-123 step 4g: income and expense by tag (the entry's tags and the line's) dated `from`…`to` over every postable
 * entry, what `computeTagReport` gives over the full history. Tags are set on entries and lines, so per-account sums
 * cannot give it; entries after the range are read so a later reversal still takes its pair out of the counts.
 */
export async function tagReportOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ tags: TagBreakdown[]; entriesRead: number }> {
  const [{ accounts, entries }, currency] = await Promise.all([accountsAndEntriesFrom(db, workspaceId, from, to), reportBookCurrency(db, workspaceId)]);
  return { tags: computeTagReport(accounts, entries, from, to, currency), entriesRead: entries.length };
}

/**
 * L-123 step 4j: gross profit by customer dated `from`…`to` (customerGrossProfit) over every invoice of the period and
 * the cost of goods sold posted for them, with the customers' names.
 */
export async function customerGrossProfitOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ rows: ReturnType<typeof customerGrossProfit>; invoicesRead: number }> {
  const sales = await invoiceSalesInputs(db, workspaceId, from, to);
  const customers = (await db.collection('customers').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as Customer);
  return { rows: customerGrossProfit({ ...sales, customers, startDate: from, endDate: to }), invoicesRead: sales.invoicesRead };
}

/**
 * L-123 step 4k: gross margin by item group for each month of `from`…`to` (grossMarginByItemGroup) over every invoice
 * of the range and the cost of goods sold posted for them.
 */
export async function itemGroupMarginOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<ReturnType<typeof grossMarginByItemGroup> & { invoicesRead: number }> {
  const sales = await invoiceSalesInputs(db, workspaceId, from, to);
  return { ...grossMarginByItemGroup({ ...sales, months: monthsBetween(from.slice(0, 7), to.slice(0, 7)) }), invoicesRead: sales.invoicesRead };
}

/**
 * L-123 step 4l: sales per month by customer or item over the twelve months ending `to` (salesTrends; `from` is that
 * window's first day) over every invoice of the window and the cost of goods sold posted for them.
 */
export async function salesTrendsOver(db: Firestore, workspaceId: string, group: 'customer' | 'item', from: string, to: string): Promise<{ rows: TrendRow[]; invoicesRead: number }> {
  const sales = await invoiceSalesInputs(db, workspaceId, from, to);
  const customers = (await db.collection('customers').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as Customer);
  return { rows: salesTrends({ ...sales, customers }, to, group), invoicesRead: sales.invoicesRead };
}

/**
 * L-123 step 4l: amounts billed per month by vendor over the twelve months ending `to` (purchaseTrendsByVendor; `from`
 * is that window's first day) over every bill of the window, with the workspace's vendors.
 */
export async function purchaseTrendsOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ rows: TrendRow[]; billsRead: number }> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error(`A purchase range is two YYYY-MM-DD dates, from ≤ to (got "${from}", "${to}")`);
  const [vendorsSnap, billsSnap, workspaceSnap] = await Promise.all([
    db.collection('vendors').where('workspaceId', '==', workspaceId).get(),
    db.collection('bills').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to)).get(),
    db.collection('workspaces').doc(workspaceId).get(),
  ]);
  const vendors = vendorsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Vendor);
  const bills = billsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Bill);
  return { rows: purchaseTrendsByVendor(vendors, bills, to, bookCurrency(workspaceSnap.data() as { currency?: unknown } | undefined)), billsRead: bills.length };
}

/**
 * L-123 step 4n: the registration-threshold watch as of `to` (registrationThresholdWatch) over every postable entry
 * from `from` (thresholdWindowStart(to), which covers every window the rules use) through `to`, with the workspace's
 * tax profiles, base currency and dimension nodes, and the entity and activity dimensions the reader chose.
 */
export async function registrationThresholdOver(db: Firestore, workspaceId: string, from: string, to: string,
  dims: { entityDimensionId: string; activityDimensionId: string }): Promise<{ report: RegistrationThresholdWatch; entriesRead: number }> {
  const [{ accounts, entries }, workspaceSnap, nodesSnap] = await Promise.all([
    accountsAndEntriesFrom(db, workspaceId, from, to, true),
    db.collection('workspaces').doc(workspaceId).get(),
    db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).get(),
  ]);
  const ws = (workspaceSnap.data() || {}) as { taxProfiles?: TaxProfiles | null; factSources?: FactSources | null; currency?: string };
  // a value row is `${workspace}_${label}_${code}` with the code in `data.id`; the row id is only a fallback for old rows
  const dimensionNodes = nodesSnap.docs.map(d => {
    const raw = d.data() as Partial<DimensionNode>;
    return { ...raw, id: typeof raw.id === 'string' && raw.id ? raw.id : d.id } as DimensionNode;
  });
  const report = registrationThresholdWatch({
    accounts, transactions: entries as unknown as Transaction[], profiles: ws.taxProfiles, facts: ws.factSources, dimensionNodes, ...dims, asOf: to, baseCurrency: ws.currency,
  });
  return { report, entriesRead: entries.length };
}

/**
 * L-123 step 4o: the deferred-revenue (invoice) or prepaid-expense (bill) waterfall for `from`…`to` (spreadWaterfall)
 * over every recognition entry of that side, at any date (shares before the period count as earned, after it as
 * deferred), with the labels of the invoices or bills they spread.
 */
export async function spreadWaterfallOver(db: Firestore, workspaceId: string, side: SpreadSide, from: string, to: string): Promise<{ waterfall: Waterfall; entriesRead: number }> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error(`A waterfall period is two YYYY-MM-DD dates, from ≤ to (got "${from}", "${to}")`);
  const type = side === 'invoice' ? 'revenue-recognition' : 'prepaid-recognition';
  const tag = side === 'invoice' ? 'spreadOfInvoiceId' : 'spreadOfBillId';
  const entries = (await db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', type).get()).docs.map(entryOf);
  const ids = [...new Set(entries.map(e => (e as { metadata?: Record<string, unknown> }).metadata?.[tag]).filter((id): id is string => typeof id === 'string'))];
  const documents: { id: string; number?: string; customerName?: string; vendorName?: string }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const snap = await db.collection(side === 'invoice' ? 'invoices' : 'bills').where('workspaceId', '==', workspaceId).where('__name__', 'in', ids.slice(i, i + 100)).get();
    documents.push(...snap.docs.map(d => ({ ...(d.data() as object), id: d.id })));
  }
  const postable = entries.filter(e => isPostable(e as unknown as Transaction));
  return { waterfall: spreadWaterfall(postable as never, documents, side, { startDate: from, endDate: to }), entriesRead: entries.length };
}

/**
 * L-123 step 4p: the chart exploration for `from`…`to` — expense and cost-of-sales leaves from every postable entry of
 * the range (expenseChartLeaves) and the amount-vs-days-to-pay points of the range's paid invoices (invoicePaymentPoints).
 */
export async function chartExplorationOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ leaves: ExpenseChartLeaf[]; points: ReturnType<typeof invoicePaymentPoints>; entriesRead: number; invoicesRead: number }> {
  const [{ accounts, entries }, invoicesSnap, workspaceSnap] = await Promise.all([
    accountsAndEntriesFrom(db, workspaceId, from, to, true),
    db.collection('invoices').where('workspaceId', '==', workspaceId).where('date', '>=', from).where('date', '<', nextDay(to)).get(),
    db.collection('workspaces').doc(workspaceId).get(),
  ]);
  const invoices = invoicesSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Invoice);
  // CUR-1b: the amounts are the books' own; without a currency there is nothing to name them in
  const baseCurrency = bookCurrency(workspaceSnap.data() as { currency?: unknown } | undefined);
  return { leaves: expenseChartLeaves(accounts, entries as unknown as Transaction[], from, to, baseCurrency), points: invoicePaymentPoints(invoices, baseCurrency), entriesRead: entries.length, invoicesRead: invoices.length };
}

/** L-123 step 4q: the first day "all recorded history" stands for when Customer lifetime value has no start date. */
/** The workspace's currency, or a refusal: a money report cannot be built without one. */
function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new BookCurrencyMissingError();
  return code;
}

export const ALL_HISTORY_FROM = '0001-01-01';

/**
 * L-123 step 4q: customer lifetime value as of `asOf` (customerLifetimeValue) over every issued invoice from `from`
 * (ALL_HISTORY_FROM for all recorded history) to `asOf`, the cost of goods sold posted for them, every credit note up to
 * `asOf` and the customers' names. Documents, not entries, so the three-year entry range does not apply.
 */
export async function customerLifetimeValueOver(db: Firestore, workspaceId: string, from: string, asOf: string, lifespanYears: number):
  Promise<{ report: CustomerLifetimeValueReport; invoicesRead: number; creditNotesRead: number }> {
  const [sales, notesSnap, customersSnap] = await Promise.all([
    invoiceSalesInputs(db, workspaceId, from, asOf),
    db.collection('creditNotes').where('workspaceId', '==', workspaceId).where('date', '<', nextDay(asOf)).get(),
    db.collection('customers').where('workspaceId', '==', workspaceId).get(),
  ]);
  const creditNotes = notesSnap.docs.map(d => ({ ...d.data(), id: d.id }) as CreditNote);
  const customers = customersSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Customer);
  const report = customerLifetimeValue({
    ...sales, customers, creditNotes, asOfDate: asOf, from: from === ALL_HISTORY_FROM ? undefined : from, lifespanYears,
  });
  return { report, invoicesRead: sales.invoicesRead, creditNotesRead: creditNotes.length };
}

/**
 * L-123 step 5b: "Transactions by Reference" of `from`…`to` over every postable entry of the range, an invoice or bill
 * posting named by its document's number (only the invoices and bills its entries name are read).
 */
export async function referencesOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ references: TransactionsByReference; entriesRead: number }> {
  const { entries } = await accountsAndEntriesFrom(db, workspaceId, from, to, true);
  // only the invoices and bills the range's entries name are read, 100 ids a query (as spreadWaterfallOver; CodeRabbit on #512)
  const idsOf = (key: 'invoiceId' | 'billId') => [...new Set(entries.map(e => (e.metadata as Record<string, unknown> | undefined)?.[key]).filter((id): id is string => typeof id === 'string' && id !== ''))];
  const numbersOf = async (collection: 'invoices' | 'bills', ids: string[]) => {
    const out: { id: string; number: string }[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).where('__name__', 'in', ids.slice(i, i + 100)).get();
      snap.docs.forEach(d => out.push({ id: d.id, number: String((d.data() as { number?: unknown }).number ?? '') }));
    }
    return out;
  };
  const [invoices, bills] = await Promise.all([numbersOf('invoices', idsOf('invoiceId')), numbersOf('bills', idsOf('billId'))]);
  return { references: computeTransactionsByReference(entries as Transaction[], { invoices, bills }, from, to, await homeCurrencyOf(db, workspaceId)), entriesRead: entries.length };
}

/**
 * L-123 step 5a: the general ledger of `from`…`to` for every account, over every postable entry of the range, with
 * each account's opening line from the sums through the day before `from` (balancesAsOf, the closed-year snapshot when
 * there is one). What `computeGeneralLedger` gives over the full history, without reading the years before `from`.
 */
export async function generalLedgerOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<{ ledger: ReturnType<typeof computeGeneralLedger>; entriesRead: number }> {
  const before = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [{ accounts, entries }, opening, workspaceSnap] = await Promise.all([
    accountsAndEntriesFrom(db, workspaceId, from, to, true),
    balancesAsOf(db, workspaceId, before),
    db.collection('workspaces').doc(workspaceId).get(),
  ]);
  const homeCurrency = bookCurrency(workspaceSnap.data() as { currency?: unknown } | undefined);
  return { ledger: computeGeneralLedger(accounts, entries as Transaction[], from, to, undefined, opening.accounts, homeCurrency), entriesRead: entries.length + opening.entriesRead };
}

export type JournalTotals = { inflowCents: number; outflowCents: number; totalExposure: number; postableCount: number; count: number };
export type JournalTotalsBoth = { effective: JournalTotals; all: JournalTotals };

/** The Journal Entries In/Out totals for a period, by the same rule as the screen: one read of the period's entries. */
export async function journalTotalsOver(db: Firestore, workspaceId: string, from: string, to: string): Promise<JournalTotalsBoth & { entriesRead: number }> {
  const [{ accounts, entries }, homeCurrency] = await Promise.all([
    accountsAndEntriesFrom(db, workspaceId, from, to, true),
    reportBookCurrency(db, workspaceId),
  ]);
  const totalsOf = (view: JournalTotalsView): JournalTotals => ({
    ...calculateFilteredTotals(entries as Transaction[], accounts, homeCurrency, { view }),
    count: entries.length,
  });
  return { effective: totalsOf('effective'), all: totalsOf('all'), entriesRead: entries.length };
}

/**
 * L-123 step 5c: the posted entries of `from`…`to` that match the Query screen's filter (entryMatches), newest first,
 * at most ENTRY_QUERY_LIMIT of them; `total` counts every match. `journalTotals` carries both In/Out views for the
 * period from the entries this call already read, so the report/API answer agrees with the Journal Entries screen.
 */
export async function entryQueryOver(db: Firestore, workspaceId: string, from: string, to: string, query: Omit<EntryQuery, 'startDate' | 'endDate'>): Promise<{ entries: Transaction[]; total: number; entriesRead: number; journalTotals: JournalTotalsBoth }> {
  const { accounts, entries } = await accountsAndEntriesFrom(db, workspaceId, from, to, true);
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() || {};
  const homeCurrency = booksCurrency(workspace);
  // the text finds entries by label too, as the screen does with the entries it holds
  const labels = query.searchTerm ? await loadLabelCatalog(db, workspaceId, workspace) : undefined;
  const papers = query.searchTerm ? await partiesOfEntries(db, workspaceId, entries as Transaction[]) : undefined;
  const matches = entryMatcher({ ...query, startDate: from, endDate: to }, homeCurrency, labels && { ...labels, dimensions: searchLabelsOf(labels.dimensions) },
    papers && { accounts, customer: namedParty('customer', papers, entries as Transaction[]), vendor: namedParty('vendor', papers, entries as Transaction[]) });
  const hits = (entries as Transaction[]).filter(matches).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.id || '').localeCompare(b.id || ''));
  const totalsOf = (view: JournalTotalsView): JournalTotals => ({
    ...calculateFilteredTotals(entries as Transaction[], accounts, homeCurrency, { view }),
    count: entries.length,
  });
  return { entries: hits.slice(0, ENTRY_QUERY_LIMIT), total: hits.length, entriesRead: entries.length,
    journalTotals: { effective: totalsOf('effective'), all: totalsOf('all') } };
}

/** L-123 step 5c: every year (YYYY) that has an entry in the workspace, newest first, read in one query. */
export async function entryYearsOf(db: Firestore, workspaceId: string): Promise<number[]> {
  const rows = await db.readRows<{ y: string }>(
    `select distinct substr(data->>'date', 1, 4) as y from ${db.tableSource('transactions')}
      where workspace_id = $1 and data->>'date' ~ '^[0-9]{4}-'`, [workspaceId],
  );
  return rows.map(r => Number(r.y)).filter(y => Number.isInteger(y)).sort((a, b) => b - a);
}
