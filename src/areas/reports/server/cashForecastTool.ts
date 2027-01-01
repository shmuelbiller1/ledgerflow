/**
 * Tool `cash-forecast`: the same 13-week cash forecast the report runs, from the same read (the open
 * invoices and bills, the recurring rules and the books' own opening cash). A figure here equals the
 * report's; nothing is posted.
 */
import { z } from 'zod';
import type { ChartAccount, RecurringTransaction, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { cashForecast13Week, owedByDay, openCreditForecast, recurringDirection, DEFAULT_FORECAST_WEEKS, type ForecastDocument, type ForecastRecurringRule } from '../../../lib/cashForecast13Week';
import { holdsMoney, openingDebitCents } from '../../../lib/accountUtils';
import { isPostable, lineAmount, transactionDate } from '../../../lib/txFilters';
import { formatTzDate } from '../../../server/utils/formatTzDate';
import { AgentGrantRefused } from '../../../server/auth/agentGrant';
import type { BooksToolsContext } from './booksTools';
import { textFor } from './booksTools';

export const cashForecastInput = z.object({
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    .describe('The day the forecast starts from; omit for today'),
  openingCashCents: z.number().int().min(0).optional()
    .describe('The cash on hand at the start of the forecast; omit to read it from the books'),
  weeks: z.number().int().min(1).max(26).optional()
    .describe('How many weeks to forecast; omit for 13'),
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type CashForecastInput = z.infer<typeof cashForecastInput>;

export interface CashForecastToolAnswer {
  tool: 'cash-forecast';
  asOf: string;
  currency: string;
  weeks: number;
  openingCashCents: number;
  openingCashFromBooks: boolean;
  totalInflowCents: number;
  totalOutflowCents: number;
  overdueInflowCents: number;
  overdueOutflowCents: number;
  skippedOtherCurrency: number;
  beyondHorizonCents: { inflowCents: number; outflowCents: number; documents: number };
  undated: number;
  unclassifiedRecurring: number;
  inactiveRecurring: number;
  weekRows: Array<{ index: number; startDate: string; endDate: string; inflowCents: number; outflowCents: number; netCents: number; closingCents: number }>;
  note: string;
}

/** The cash on hand at the day, read as the report reads it: opening balances and every posted entry through the day. */
function booksCashCents(accounts: ChartAccount[], transactions: Transaction[], asOf: string, home: string): number {
  try {
    const byId = new Map(accounts.map(account => [account.id, account]));
    let total = 0;
    for (const account of accounts) if (holdsMoney(account)) total += openingDebitCents(account);
    for (const tx of transactions) {
      if (!tx || typeof tx !== 'object' || !isPostable(tx) || transactionDate(tx) > asOf || !Array.isArray(tx.lines)) continue;
      for (const line of tx.lines) {
        if (!line || typeof line !== 'object') continue;
        const account = byId.get(line.accountId);
        if (!account || !holdsMoney(account)) continue;
        const amount = lineAmount(line, tx, home);
        if (!Number.isSafeInteger(amount)) {
          throw new Error(`Monetary overflow: Converted FX amount ${amount} exceeds safe integer bounds for transaction ${tx.id || 'unknown'}.`);
        }
        total += amount;
      }
    }
    return total;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AgentGrantRefused(`The cash balance cannot be read from the ledger: ${reason}`, 409, 'INVALID_INPUT', { reason: 'LEDGER_BALANCE_UNAVAILABLE', detail: reason });
  }
}

export async function runCashForecast(db: Firestore, ctx: BooksToolsContext, input: CashForecastInput): Promise<CashForecastToolAnswer> {
  const timeZone = typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : 'UTC';
  const asOf = input.asOfDate ?? formatTzDate(new Date(), timeZone);
  const home = ctx.currency;
  const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount);
  const accountsById = new Map(accounts.map(a => [a.id, a]));
  const transactions = (await db.collection('transactions').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as Transaction);
  const opening = input.openingCashCents ?? booksCashCents(accounts, transactions, asOf, home);
  const openingFromBooks = input.openingCashCents === undefined;

  const invoices = (await db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as Record<string, unknown>);
  const bills = (await db.collection('bills').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as Record<string, unknown>);
  const recurring = (await db.collection('recurring').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as RecurringTransaction);
  const [creditNotes, vendorCredits] = await Promise.all(['creditNotes', 'vendorCredits'].map(async collection => {
    const snap = await db.collection(collection).where('workspaceId', '==', ctx.workspaceId).get();
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as Record<string, unknown>);
  }));

  const invoiceDocuments: ForecastDocument[] = invoices.flatMap(row => owedByDay(row as never, String(row.number || row.customerName || 'Invoice')));
  const billDocuments: ForecastDocument[] = bills.flatMap(row => owedByDay(row as never, String(row.number || row.vendorName || 'Bill')));
  const creditDocuments: ForecastDocument[] = creditNotes.flatMap(row => openCreditForecast(row as never, String(row.number || row.customerName || 'Credit note')));
  const vendorCreditDocuments: ForecastDocument[] = vendorCredits.flatMap(row => openCreditForecast(row as never, String(row.number || row.vendorName || 'Vendor credit')));
  const rules: ForecastRecurringRule[] = recurring.map(rule => ({
    id: rule.id,
    label: rule.description || rule.payee || 'Recurring entry',
    amountCents: rule.amountCents,
    frequency: rule.frequency,
    nextOccurrence: rule.nextOccurrence,
    anchorDay: rule.anchorDay,
    endDate: rule.endDate,
    isActive: rule.isActive,
    status: rule.status,
    direction: recurringDirection(rule, accountsById),
  }));

  const report = cashForecast13Week({
    asOf,
    homeCurrency: home,
    openingCashCents: opening,
    weeks: input.weeks ?? DEFAULT_FORECAST_WEEKS,
    invoices: invoiceDocuments,
    bills: billDocuments,
    creditNotes: creditDocuments,
    vendorCredits: vendorCreditDocuments,
    recurring: rules,
  });

  return {
    tool: 'cash-forecast',
    asOf,
    currency: home,
    weeks: report.weeks.length,
    openingCashCents: opening,
    openingCashFromBooks: openingFromBooks,
    totalInflowCents: report.totalInflowCents,
    totalOutflowCents: report.totalOutflowCents,
    overdueInflowCents: report.overdueInflowCents,
    overdueOutflowCents: report.overdueOutflowCents,
    skippedOtherCurrency: report.skippedOtherCurrency,
    beyondHorizonCents: report.beyondHorizonCents,
    undated: report.undated,
    unclassifiedRecurring: report.unclassifiedRecurring,
    inactiveRecurring: report.inactiveRecurring,
    weekRows: report.weeks.map(week => ({
      index: week.index,
      startDate: week.startDate,
      endDate: week.endDate,
      inflowCents: week.inflowCents,
      outflowCents: week.outflowCents,
      netCents: week.netCents,
      closingCents: week.closingCents,
    })),
    note: textFor('Every open invoice, bill, customer credit note and vendor credit is expected on its own due date, and every recurring rule on its next occurrences; nothing is posted.', input.locale ?? 'en'),
  };
}
