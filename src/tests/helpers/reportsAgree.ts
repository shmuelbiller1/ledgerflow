/**
 * Every report of the same books says the same (#1659 "Reports agree"). The trial balance is what the others are held to;
 * the plays that call this check the trial balance itself against a calculation of their own.
 */
import assert from 'node:assert/strict';
import type { ReportOutput } from '../../server/reports/registry/types';
import type { Row } from './companyJourney';
import { formatLabelExpression, singleLabelExpression } from '../../lib/labelExpression';
import { monthEnd } from '../../lib/periodLock';
import { filesAgree, filesAsText, profitSheetAgrees, type FilesAsked, type ProfitAnswer } from './filesAgree';

export interface Asked {
  /** a report under /api/v1/reports that the server must give */
  report: (path: string, params: Record<string, string>) => Promise<Row>;
  /** the currency the books are kept in */
  books: string;
  from: string;
  to: string;
  /** a label every entry has, or none */
  dimension?: string;
  story: () => string;
}
const sum = <T>(rows: readonly T[], of: (row: T) => number) => rows.reduce((total, row) => total + of(row), 0);
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
type Sums = Record<string, number>;
/** without the accounts at nothing (a sum of nothing can be minus nothing) */
const kept = (sums: Sums): Sums => Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => (a < b ? -1 : 1)));
const less = (a: Sums, b: Sums): Sums => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(id => [id, (a[id] ?? 0) - (b[id] ?? 0)]));

export async function reportsAgree({ report, books, from, to, dimension, story }: Asked): Promise<void> {
  const say = (what: string) => `${what}, ${from} to ${to}\n${story()}`;
  const period = { startDate: from, endDate: to }, range = { from, to };
  const [tb, before] = await Promise.all([report('trial-balance', { asOfDate: to }), report('trial-balance', { asOfDate: dayBefore(from) })]);
  const type = new Map<string, string>(tb.accounts.map((a: Row) => [a.id, a.type]));
  const heldBy = (answer: Row): Sums => Object.fromEntries(answer.accounts.map((a: Row) => [a.id, a.debit - a.credit]));
  const held = heldBy(tb), opening = heldBy(before), moved = less(held, opening);
  // an account of income may be kept as "revenue", its older name
  const only = (sums: Sums, ...types: string[]) => Object.fromEntries(Object.entries(sums).filter(([id]) => types.includes(type.get(id)!)));
  const income = 0 - sum(Object.values(only(moved, 'income', 'revenue')), x => x), costs = sum(Object.values(only(moved, 'expense')), x => x), profit = income - costs;
  assert.equal(sum(Object.values(held), x => x), 0, say('the trial balance balances'));

  const [pl, sheet, ledger, cash, balances, activity, byKind, bySource, tbAgain] = await Promise.all([
    report('profit-and-loss', period), report('balance-sheet', { endDate: to }), report('general-ledger', period), report('cash-flow', period),
    report('../balances', { asOf: to }), report('../balances/activity', range), report('../balances/expense-by-category', range), report('../balances/income-by-source', range),
    report('../balances/general-ledger', range),
  ]);
  assert.deepEqual([pl.income.total, pl.cogs.total + pl.expense.total, pl.netIncome], [income, costs, profit], say('the profit and loss is the trial balance'));
  assert.deepEqual([sheet.totalAssets, sheet.totalLiabilities, sheet.isBalanced], [sum(Object.values(only(held, 'asset')), x => x), 0 - sum(Object.values(only(held, 'liability')), x => x), true], say('the balance sheet is the trial balance'));
  assert.equal(sheet.totalAssets, sheet.totalLiabilities + sheet.totalEquity + sheet.netIncome, say('the balance sheet balances'));
  const sign = (id: string) => (['asset', 'expense'].includes(type.get(id)!) ? 1 : -1);
  for (const [said, gl] of [['the general ledger', ledger], ['the general ledger for a long list', tbAgain.ledger]] as const) {
    const of = (key: string): Sums => kept(Object.fromEntries(gl.accounts.map((a: Row) => [a.accountId, a[key] * sign(a.accountId)])));
    assert.deepEqual([of('openingBalanceCents'), of('endingBalanceCents')], [kept(opening), kept(held)], say(`${said} opens and ends as the trial balance`));
    for (const a of gl.accounts) assert.equal(sum(a.entries as Row[], e => e.debitCents - e.creditCents), moved[a.accountId] ?? 0, say(`${said}: the lines of ${a.accountName}`));
  }
  assert.deepEqual(kept(balances.accounts), kept(held), say('the balances of the screens are the trial balance'));
  const months: Sums = {};
  for (const month of Object.values(activity.months) as Row[]) for (const [id, a] of Object.entries(month.accounts as Record<string, Row>)) months[id] = (months[id] ?? 0) + a.net;
  assert.deepEqual(kept(months), kept(moved), say('the months together are the period'));
  assert.equal(sum(byKind.categories as Row[], x => x.totalAmountCents), costs, say('the costs by category are all costs'));
  assert.equal(sum(bySource.sources as Row[], x => x.totalAmountCents), income, say('the income by source is all income'));
  assert.equal(cash.closingCashCents - cash.openingCashCents, cash.netChange, say('the cash flow goes from the opening to the closing cash'));
  assert.equal(cash.operating.total + cash.investing.total + cash.financing.total, cash.netChange, say('the parts of the cash flow are the change in cash'));
  const some = Object.keys(kept(moved));
  for (const id of some.slice(0, 2)) assert.equal((await report('explain', { ...period, accountIds: id })).totalCents, moved[id], say(`"where does this come from" of ${id}`));

  // the reports a person downloads, and those sent by email
  const registered: Row[] = [];
  const file = async (id: string, params: Record<string, string>) => { const answer = await report(`registry/${id}`, params); registered.push(answer); return answer.metadata; };
  const [plFile, sheetFile, tbFile, cashFile, ledgerFile, screen] = await Promise.all([
    file('profit-and-loss', period), file('balance-sheet', { endDate: to }), file('trial-balance', { asOfDate: to }), file('cash-flow-statement', period), report('registry/general-ledger', period),
    report('../balances/dashboard-snapshot', {}),
  ]);
  assert.deepEqual([plFile.incomeTotalCents, plFile.cogsTotalCents, plFile.expenseTotalCents, plFile.netIncomeCents], [income, pl.cogs.total, pl.expense.total, profit], say('the profit and loss as a file'));
  assert.deepEqual([sheetFile.totalAssetsCents, sheetFile.totalLiabilitiesCents, sheetFile.totalEquityCents, sheetFile.netIncomeCents], [sheet.totalAssets, sheet.totalLiabilities, sheet.totalEquity, sheet.netIncome], say('the balance sheet as a file'));
  assert.deepEqual([tbFile.totalDebitCents, tbFile.totalCreditCents], [tb.totalDebit, tb.totalCredit], say('the trial balance as a file'));
  assert.deepEqual([cashFile.operatingNetCents, cashFile.investingNetCents, cashFile.financingNetCents], [cash.operating.total, cash.investing.total, cash.financing.total], say('the cash flow as a file'));
  const filed = (ledgerFile.rows as Row[]).filter(row => row.id.startsWith('gl:account:')).map(row => [row.id.slice('gl:account:'.length), row.cells.runningBalanceCents * sign(row.id.slice('gl:account:'.length))]);
  assert.deepEqual(kept(Object.fromEntries(filed)), kept(held), say('the general ledger as a file'));
  // the files as text, and the overview, which works its figures out from the entries it was sent
  const { accounts, transactions, invoices, bills, customers, vendors } = screen.values as Pick<FilesAsked, 'accounts' | 'transactions' | 'invoices' | 'bills' | 'customers' | 'vendors'>;
  await filesAgree({
    books, from, to, accounts, transactions, invoices, bills, customers, vendors, held, opening, moved, say,
    registered: [...registered, ledgerFile] as ReportOutput[],
    figures: { income, costs, profit, assets: sheet.totalAssets, liabilities: sheet.totalLiabilities, equity: sheet.totalEquity + sheet.netIncome, cash: cash.closingCashCents },
    profitOf: async (startDate, endDate) => { const past = await report('profit-and-loss', { startDate, endDate }); return { income: past.income.total, costs: past.cogs.total + past.expense.total, profit: past.netIncome }; },
  });

  // beside the period before it, the way the file is made with the comparison on; and the other way round
  const earlier = await report('profit-and-loss', { startDate: `${from.slice(0, 4)}-01-01`, endDate: dayBefore(from) });
  profitSheetAgrees(pl as ProfitAnswer, earlier as ProfitAnswer, books, say);
  profitSheetAgrees(earlier as ProfitAnswer, pl as ProfitAnswer, books, say);

  // the month-end checklist's own comparison: open documents and stock beside their accounts, on a month's last day
  if (to === monthEnd(to.slice(0, 7))) {
    const { metadata } = await report('registry/month-end-checklist', { asOfDate: to });
    for (const one of metadata.agreements) assert.equal(one.recordsCents, one.booksCents, say(`the month-end checklist: ${one.id} against its accounts`));
  }

  if (!dimension) return;
  const labelled = await report('by-label', { ...period, dimensionId: dimension });
  const ids = Object.keys(kept(only(moved, 'income', 'revenue', 'expense')));
  assert.equal(sum(labelled.columns as Row[], x => x.netIncome), profit, say('the profits of the labels are the profit'));
  assert.equal(labelled.total.netIncome, profit, say('the total column is the profit'));
  for (const id of ids) assert.equal(sum(labelled.columns as Row[], x => x.accounts[id] ?? 0), labelled.total.accounts[id], say(`the labels of ${id} add up`));
  for (const column of (labelled.columns as Row[]).slice(0, 3)) {
    if (!column.value || /^(unassigned|\(none\))$/i.test(column.value)) continue;
    const label: Record<string, string> = { labelDimension: dimension, labelValue: column.value };
    const [own, ownTb, ownLedger] = await Promise.all([report('profit-and-loss', { ...period, ...label }), report('trial-balance', { asOfDate: to, ...label }), report('general-ledger', { ...period, ...label })]);
    assert.equal(own.netIncome, column.netIncome, say(`the profit of ${column.value} as a filter and as a column`));
    assert.deepEqual(kept(Object.fromEntries(ownLedger.accounts.map((a: Row) => [a.accountId, a.endingBalanceCents * sign(a.accountId)]))), kept(heldBy(ownTb)), say(`the general ledger of ${column.value} is its trial balance`));
    // and the files narrowed to the label, as text too
    const labels = formatLabelExpression(singleLabelExpression({ dimensionId: dimension, value: column.value })!);
    const [plOwn, tbOwn, glOwn] = await Promise.all([report('registry/profit-and-loss', { ...period, labels }), report('registry/trial-balance', { asOfDate: to, labels }), report('registry/general-ledger', { ...period, labels })]);
    assert.deepEqual([plOwn.metadata.incomeTotalCents, plOwn.metadata.netIncomeCents], [own.income.total, own.netIncome], say(`the profit and loss of ${column.value} as a file`));
    assert.deepEqual([tbOwn.metadata.totalDebitCents, tbOwn.metadata.totalCreditCents], [ownTb.totalDebit, ownTb.totalCredit], say(`the trial balance of ${column.value} as a file`));
    const ends = (glOwn.rows as Row[]).filter(row => row.id.startsWith('gl:account:')).map(row => { const id = row.id.slice('gl:account:'.length); return [id, row.cells.runningBalanceCents * sign(id)]; });
    assert.deepEqual(kept(Object.fromEntries(ends)), kept(heldBy(ownTb)), say(`the general ledger of ${column.value} as a file`));
    filesAsText([plOwn, tbOwn, glOwn] as ReportOutput[], books, say);
  }
}
