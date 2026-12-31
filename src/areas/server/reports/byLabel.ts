/**
 * Profit by label (CB-25): for one label (Property, Project, Location…) and a period, the income, cost
 * of goods sold, expenses and result of each of its values, and of the lines without one
 * ("Unassigned"), account by account. Each line belongs to exactly one value (`getLineDimension`, the
 * same reading as the drill-down's label filter), and each value is calculated with the profit and
 * loss's own code, so the columns add back to the profit and loss of the same period.
 */
import type { ChartAccount, DimensionNode, Transaction } from '../../types';
import { entriesByLabelValue, entriesByValueCode, labelValueReader, lineLabelShares } from '../../lib/labelShares';
import { isPostable } from '../../lib/txFilters';
import { computeBalanceSheet, computeProfitAndLoss, type OpeningCents } from './computeReports';

export const UNASSIGNED = 'Unassigned';
type Section = 'income' | 'cogs' | 'expense';
const SECTIONS: Section[] = ['income', 'cogs', 'expense'];

export interface LabelColumn {
  value: string;
  income: number;
  cogs: number;
  grossProfit: number;
  expense: number;
  netIncome: number;
  /** each account's figure in this column (zero left out) */
  accounts: Record<string, number>;
}

export interface LabelReport {
  dimensionId: string;
  startDate: string;
  endDate: string;
  /** the values in order, "Unassigned" last */
  columns: LabelColumn[];
  /** the profit and loss of the period, which the columns add up to */
  total: Omit<LabelColumn, 'value'>;
  /** the accounts with a figure, by section */
  rows: Array<{ id: string; name: string; code?: string; section: Section }>;
}

const column = (value: string, pl: ReturnType<typeof computeProfitAndLoss>): LabelColumn => ({
  value, income: pl.income.total, cogs: pl.cogs.total, grossProfit: pl.grossProfit, expense: pl.expense.total, netIncome: pl.netIncome,
  accounts: Object.fromEntries(SECTIONS.flatMap(s => Object.entries(pl[s].accounts).filter(([, a]) => a.balance !== 0).map(([id, a]) => [id, a.balance]))),
});

export function profitByLabel(accounts: ChartAccount[], transactions: Transaction[], dimensionId: string, startDate: string, endDate: string, homeCurrency: string | undefined, nodes: readonly DimensionNode[] = []): LabelReport {
  // each entry split into one copy per value, holding only that value's lines (ARCH-6: split lines shared out)
  const inPeriod = transactions.filter(tx => { const d = String(tx.date || '').slice(0, 10); return d >= startDate && d <= endDate; });
  const byValue = entriesByLabelValue(entriesByValueCode(inPeriod, dimensionId, nodes), dimensionId, homeCurrency);
  const all = computeProfitAndLoss(accounts, transactions, startDate, endDate, homeCurrency);
  const columns = [...byValue.entries()]
    .map(([value, txs]) => column(value, computeProfitAndLoss(accounts, txs, startDate, endDate, homeCurrency)))
    // a value with nothing on the profit and loss (only balance sheet lines) is left out
    .filter(c => Object.keys(c.accounts).length > 0)
    .sort((a, b) => (a.value === UNASSIGNED ? 1 : b.value === UNASSIGNED ? -1 : a.value.localeCompare(b.value, undefined, { numeric: true })));
  const { value: _v, ...total } = column('', all);
  const rows = SECTIONS.flatMap(section => Object.entries(all[section].accounts)
    .filter(([id]) => columns.some(c => c.accounts[id]))
    .map(([id, a]) => ({ id, name: a.name, ...(a.code ? { code: a.code } : {}), section }))
    .sort((a, b) => (a.code || '￿').localeCompare(b.code || '￿', undefined, { numeric: true }) || a.name.localeCompare(b.name)));
  return { dimensionId, startDate, endDate, columns, total, rows };
}

export interface LabelBalanceSheet {
  dimensionId: string;
  value: string;
  endDate: string;
  /** the balance sheet of the value's lines alone; it need not balance when an entry's sides were labelled apart */
  sheet: ReturnType<typeof computeBalanceSheet>;
  /** lines with no value for this label (and the accounts' opening balances, which carry no label): never guessed */
  notLabelled: { lines: number; openings: number; sheet: ReturnType<typeof computeBalanceSheet> };
  /** the accounts with a figure on either sheet, assets → liabilities → equity */
  rows: Array<{ id: string; name: string; code?: string; type: 'asset' | 'liability' | 'equity' }>;
}

/**
 * W5-BS: the balance sheet of one label value (Property A, Project P1…) at a date, from the posted lines that carry
 * that value (`getLineDimension`, the profit by label's reading), with the balance sheet's own code. Lines with no
 * value for the label and the accounts' opening balances are not shared out: they are their own "not labelled"
 * sheet with its totals, so a value's sheet that does not balance says so instead of being made to.
 */
/** L-123: what the entries before the ones given add, for the value and for the lines with no value (`balancesAsOf` by label). */
export interface LabelOpening { value: OpeningCents; notLabelled: OpeningCents; notLabelledLines: number }

export function balanceSheetByLabel(accounts: ChartAccount[], transactions: Transaction[], dimensionId: string, value: string, endDate: string, opening: LabelOpening | undefined, homeCurrency: string | undefined, nodes: readonly DimensionNode[] = []): LabelBalanceSheet {
  const wanted = labelValueReader(dimensionId, nodes)(value).normalize('NFC').toLowerCase();
  const mine: Transaction[] = [];
  const none: Transaction[] = [];
  let lines = opening?.notLabelledLines || 0;
  for (const tx of entriesByValueCode(transactions, dimensionId, nodes)) {
    if (!isPostable(tx) || String(tx.date || '').slice(0, 10) > endDate) continue;
    const own: NonNullable<Transaction['lines']> = [];
    const unlabelled: NonNullable<Transaction['lines']> = [];
    for (const line of tx.lines || []) {
      for (const share of lineLabelShares(line, tx, dimensionId, homeCurrency)) {
        if (share.value.normalize('NFC').toLowerCase() === wanted) own.push(share.line);
        else if (share.value === UNASSIGNED) unlabelled.push(share.line);
      }
    }
    if (own.length) mine.push({ ...tx, lines: own });
    if (unlabelled.length) { none.push({ ...tx, lines: unlabelled }); lines += unlabelled.length; }
  }
  const noOpenings = accounts.map(a => ({ ...a, openingBalanceCents: 0 }));
  const sheet = computeBalanceSheet(noOpenings, mine, endDate, opening?.value, homeCurrency);
  const rest = computeBalanceSheet(accounts, none, endDate, opening?.notLabelled, homeCurrency);
  const openings = accounts.filter(a => ['asset', 'liability', 'equity'].includes(a.type) && Number(a.openingBalanceCents)).length;
  const order = { asset: 0, liability: 1, equity: 2 } as const;
  const rows = accounts
    .filter((a): a is ChartAccount & { type: 'asset' | 'liability' | 'equity' } => a.type in order)
    .filter(a => [sheet, rest].some(s => (a.type === 'asset' ? s.assets : a.type === 'liability' ? s.liabilities : s.equity)[a.id]))
    .map(a => ({ id: a.id, name: a.name, ...(a.code ? { code: a.code } : {}), type: a.type }))
    .sort((a, b) => order[a.type] - order[b.type] || (a.code || '￿').localeCompare(b.code || '￿', undefined, { numeric: true }) || a.name.localeCompare(b.name));
  return { dimensionId, value, endDate, sheet, notLabelled: { lines, openings, sheet: rest }, rows };
}
