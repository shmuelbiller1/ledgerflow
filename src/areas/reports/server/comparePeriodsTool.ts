/**
 * Tool `compare-periods`: why profit changed between two periods, for a connected app.
 *
 * Every figure comes from the books’ own profit and loss (`computeProfitAndLoss`, the same code
 * the report uses), and the reasons — per account, per party and per label — split those same
 * lines another way, so the reasons add up to exactly the difference. Nothing is posted.
 */
import { z } from 'zod';
import type { ChartAccount, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { computeProfitAndLoss } from '../../../server/reports/computeReports';
import { profitByLabel } from '../../../server/reports/byLabel';
import { isPostable, isTransactionInDateRange, lineAmount, isExpenseAccount, isRevenueAccount } from '../../../lib/txFilters';
import { isCostOfGoods } from '../../../lib/costOfGoods';
import { loadLabelCatalog } from '../../../server/reports/labelledReports';
import { partiesOfEntries } from './customersOfEntries';
import { payeeOfEntries, type Papers } from '../domain/partyOfEntry';
import type { BooksToolsContext } from './booksTools';
import { loadAccounts, loadTransactions, textFor } from './booksTools';

export const comparePeriodsInput = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('First day of the period to compare'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Last day of the period to compare'),
  previousStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('First day of the period it is compared with'),
  previousEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Last day of the period it is compared with'),
  labelDimension: z.string().max(100).optional()
    .describe('The label whose values explain the change, e.g. the project or the branch. Omit for accounts and parties only'),
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type ComparePeriodsInput = z.infer<typeof comparePeriodsInput>;

/** Accounts whose lines make the profit: the same reading the profit and loss itself uses. */
function isProfitAccount(account: ChartAccount): boolean {
  return isRevenueAccount(account) || isCostOfGoods(account) || isExpenseAccount(account);
}

export interface ComparePeriodsAnswer {
  tool: 'compare-periods';
  currency: string;
  period: { startDate: string; endDate: string };
  previous: { startDate: string; endDate: string };
  totals: {
    income: { current: number; previous: number; delta: number };
    cogs: { current: number; previous: number; delta: number };
    expense: { current: number; previous: number; delta: number };
    grossProfit: { current: number; previous: number; delta: number };
    netIncome: { current: number; previous: number; delta: number };
  };
  /** per account, biggest change first; their deltas add up to the net income delta */
  reasons: Array<{ accountId: string; accountName: string; currentNetIncomeCents: number; previousNetIncomeCents: number; deltaCents: number }>;
  /** per customer or supplier, biggest change first; their deltas add up to the net income delta */
  byParty: Array<{ partyName: string; currentNetIncomeCents: number; previousNetIncomeCents: number; deltaCents: number }>;
  /** per value of the label, biggest change first; their deltas add up to the net income delta (null when no label is given) */
  byLabel: Array<{ value: string; currentNetIncomeCents: number; previousNetIncomeCents: number; deltaCents: number }> | null;
  /** the label whose values were compared, when one was given */
  labelDimension?: string;
  note: string;
}

/** What one entry contributes to net income: the − amount of each profit line (income positive, costs and expenses negative). */
function entryContribution(tx: Transaction, accountsById: Map<string, ChartAccount>, home: string): number {
  if (!isPostable(tx)) return 0;
  let total = 0;
  for (const line of tx.lines || []) {
    const account = accountsById.get(line.accountId);
    if (!account || !isProfitAccount(account)) continue;
    total += -lineAmount(line, tx, home);
  }
  return total;
}

/** One period's account figures: the same reading as computeProfitAndLoss, per account, and the totals. */
function accountFigures(accounts: ChartAccount[], transactions: Transaction[], startDate: string, endDate: string, home: string) {
  const map = new Map<string, number>();
  const pl = computeProfitAndLoss(accounts, transactions, startDate, endDate, home);
  const accountsById = new Map(accounts.map(a => [a.id, a]));
  for (const section of ['income', 'cogs', 'expense'] as const) {
    for (const [id, figure] of Object.entries(pl[section].accounts)) {
      if (!accountsById.has(id)) continue;
      // income lines are stored as credits (negative), so their P&L balance is already the net-income contribution;
      // costs and expenses subtract
      const contribution = section === 'income' ? figure.balance : -figure.balance;
      map.set(id, (map.get(id) ?? 0) + contribution);
    }
  }
  return { map, pl };
}

export async function runComparePeriods(db: Firestore, ctx: BooksToolsContext, input: ComparePeriodsInput): Promise<ComparePeriodsAnswer> {
  if (input.startDate > input.endDate || input.previousStartDate > input.previousEndDate) {
    throw new Error('Give the period and the period it is compared with, with the start on or before the end of each');
  }
  const home = ctx.currency;
  const accounts = await loadAccounts(db, ctx.workspaceId);
  const accountsById = new Map(accounts.map(a => [a.id, a]));

  const currentTransactions = (await loadTransactions(db, ctx.workspaceId, input.startDate, input.endDate))
    .filter(tx => isPostable(tx) && isTransactionInDateRange(tx, input.startDate, input.endDate));
  const previousTransactions = (await loadTransactions(db, ctx.workspaceId, input.previousStartDate, input.previousEndDate))
    .filter(tx => isPostable(tx) && isTransactionInDateRange(tx, input.previousStartDate, input.previousEndDate));

  const { map: currentAccounts, pl: plCurrent } = accountFigures(accounts, currentTransactions, input.startDate, input.endDate, home);
  const { map: previousAccounts, pl: plPrevious } = accountFigures(accounts, previousTransactions, input.previousStartDate, input.previousEndDate, home);
  const totalDelta = plCurrent.netIncome - plPrevious.netIncome;

  const reasons = [...new Set([...currentAccounts.keys(), ...previousAccounts.keys()])]
    .map(id => ({
      accountId: id,
      accountName: accountsById.get(id)?.name ?? id,
      currentNetIncomeCents: currentAccounts.get(id) ?? 0,
      previousNetIncomeCents: previousAccounts.get(id) ?? 0,
      deltaCents: (currentAccounts.get(id) ?? 0) - (previousAccounts.get(id) ?? 0),
    }))
    .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents));

  // per-party reasons: the party of each entry, from the same papers the reports read
  const allEntries = [...currentTransactions, ...previousTransactions];
  const papers: Papers = await partiesOfEntries(db, ctx.workspaceId, allEntries);
  const partyNameOf = payeeOfEntries(papers, allEntries);
  const byParty = new Map<string, { currentNetIncomeCents: number; previousNetIncomeCents: number }>();
  for (const tx of currentTransactions) {
    const key = partyNameOf(tx) || 'Unassigned';
    const row = byParty.get(key) ?? { currentNetIncomeCents: 0, previousNetIncomeCents: 0 };
    row.currentNetIncomeCents += entryContribution(tx, accountsById, home);
    byParty.set(key, row);
  }
  for (const tx of previousTransactions) {
    const key = partyNameOf(tx) || 'Unassigned';
    const row = byParty.get(key) ?? { currentNetIncomeCents: 0, previousNetIncomeCents: 0 };
    row.previousNetIncomeCents += entryContribution(tx, accountsById, home);
    byParty.set(key, row);
  }
  const byPartySorted = [...byParty.entries()]
    .map(([partyName, row]) => ({
      partyName,
      currentNetIncomeCents: row.currentNetIncomeCents,
      previousNetIncomeCents: row.previousNetIncomeCents,
      deltaCents: row.currentNetIncomeCents - row.previousNetIncomeCents,
    }))
    .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents));

  // per-label reasons: the books' own profit-by-label code, run for both periods
  let byLabel: ComparePeriodsAnswer['byLabel'] = null;
  let labelDimension: string | undefined;
  if (input.labelDimension) {
    const catalog = await loadLabelCatalog(db, ctx.workspaceId, ctx.workspace);
    const dimension = (catalog.dimensions as Array<{ id: string }>).find(d => d.id === input.labelDimension);
    if (!dimension) {
      throw new Error(`No such label: ${input.labelDimension}. Give a label of these books.`);
    }
    labelDimension = input.labelDimension;
    const nodes = catalog.nodes.filter(node => node.dimensionId === input.labelDimension);
    const currentReport = profitByLabel(accounts, currentTransactions, input.labelDimension, input.startDate, input.endDate, home, nodes);
    const previousReport = profitByLabel(accounts, previousTransactions, input.labelDimension, input.previousStartDate, input.previousEndDate, home, nodes);
    const currentByValue = new Map(currentReport.columns.map(column => [column.value, column.netIncome]));
    const previousByValue = new Map(previousReport.columns.map(column => [column.value, column.netIncome]));
    byLabel = [...new Set([...currentByValue.keys(), ...previousByValue.keys()])]
      .map(value => ({
        value,
        currentNetIncomeCents: currentByValue.get(value) ?? 0,
        previousNetIncomeCents: previousByValue.get(value) ?? 0,
        deltaCents: (currentByValue.get(value) ?? 0) - (previousByValue.get(value) ?? 0),
      }))
      .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents));
  }

  return {
    tool: 'compare-periods',
    currency: home,
    period: { startDate: input.startDate, endDate: input.endDate },
    previous: { startDate: input.previousStartDate, endDate: input.previousEndDate },
    totals: {
      income: { current: plCurrent.income.total, previous: plPrevious.income.total, delta: plCurrent.income.total - plPrevious.income.total },
      cogs: { current: plCurrent.cogs.total, previous: plPrevious.cogs.total, delta: plCurrent.cogs.total - plPrevious.cogs.total },
      expense: { current: plCurrent.expense.total, previous: plPrevious.expense.total, delta: plCurrent.expense.total - plPrevious.expense.total },
      grossProfit: { current: plCurrent.grossProfit, previous: plPrevious.grossProfit, delta: plCurrent.grossProfit - plPrevious.grossProfit },
      netIncome: { current: plCurrent.netIncome, previous: plPrevious.netIncome, delta: totalDelta },
    },
    reasons,
    byParty: byPartySorted,
    byLabel,
    ...(labelDimension ? { labelDimension } : {}),
    note: textFor({
      en: 'The per-account, per-party and per-label reasons add up to the net income delta. The totals are the same reading as the Profit and Loss report.',
      he: 'הסיבות לפי חשבון, לפי צד ולפי ערך תווית מצטברות להשינוי ברווח הנקי. הסכומים הם קריאה זהה לדוח רווח והפסד.',
      es: 'Las razones por cuenta, por parte y por valor de etiqueta suman la diferencia en el beneficio neto. Los totales son la misma lectura que el informe de P&L.',
    }, input.locale ?? 'en'),
  };
}
