/**
 * Tool `cash-forecast`: the same 13-week cash forecast the report runs, from the same read (the open
 * invoices and bills, the recurring rules and the books' own opening cash). A figure here equals the
 * report's; nothing is posted.
 */
import { z } from 'zod';
import type { ChartAccount, RecurringTransaction, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { cashForecast13Week, owedByDay, recurringDirection, DEFAULT_FORECAST_WEEKS, type ForecastDocument, type ForecastRecurringRule } from '../../../lib/cashForecast13Week';
import { holdsMoney, openingDebitCents } from '../../../lib/accountUtils';
import { isPostable, lineAmount, transactionDate } from '../../../lib/txFilters';
import { LedgerEngine } from '../../../kernel/ledger/LedgerEngine';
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

/** The cash on hand at the day, read exactly as the report reads it: every entry through the day through LedgerEngine. */
function booksCashCents(accounts: ChartAccount[], transactions: Transaction[], asOf: string, home: string): number {
  const through = transactions.filter(tx => transactionDate(tx) <= asOf);
  try {
    const balances = LedgerEngine.computeDimensionalBalances(accounts, through, undefined, home);
    return accounts.filter(holdsMoney).reduce((sum, account) => sum + (balances.get(account.id)?.total ?? 0), 0);
  } catch {
    // a ledger reading that cannot be trusted (e.g. a foreign-currency rounding account is not set up): read the same
    // books the old way — opening of each account plus the settled lines through the day
    const balances = new Map(accounts.map(account => [account.id, openingDebitCents(account)]));
    for (const tx of through) {
      if (!isPostable(tx)) continue;
      for (const line of tx.lines || []) {
        if (!balances.has(line.accountId)) continue;
        balances.set(line.accountId, (balances.get(line.accountId) ?? 0) + lineAmount(line, tx, home));
      }
    }
    return accounts.filter(holdsMoney).reduce((sum, account) => sum + (balances.get(account.id) ?? 0), 0);
  }
}

export async function runCashForecast(db: Firestore, ctx: BooksToolsContext, input: CashForecastInput): Promise<CashForecastToolAnswer> {
  const asOf = input.asOfDate ?? new Date().toISOString().slice(0, 10);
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
  const recurring = (await db.collection('recurringTransactions').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ id: doc.id, ...doc.data() }) as RecurringTransaction);

  const invoiceDocuments: ForecastDocument[] = invoices.flatMap(row => owedByDay(row as never, String(row.number || row.customerName || 'Invoice')));
  const billDocuments: ForecastDocument[] = bills.flatMap(row => owedByDay(row as never, String(row.number || row.vendorName || 'Bill')));
  const rules: ForecastRecurringRule[] = recurring.map(rule => ({
    id: rule.id,
    label: rule.description || rule.payee || 'Recurring entry',
    amountCents: rule.amountCents,
    frequency: rule.frequency,
    nextOccurrence: rule.nextOccurrence,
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
    note: textFor({
      en: 'Every open invoice and bill is expected on its own due date, and every recurring rule on its next occurrences; nothing is posted.',
      he: 'כל חשבונית וחשבון פתוח מתוכנן למועד פירעונו, וכל חוזר מתוכנן להופעתו הבאה; אף דבר לא נרשם.',
      es: 'Cada factura y cada factura de proveedor abiertas se esperan el día de su vencimiento, y cada regla recurrente en sus próximas ocurrencias; nada se registra.',
    }, input.locale ?? 'en'),
  };
}
