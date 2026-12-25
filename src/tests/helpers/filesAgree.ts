/**
 * The files a person downloads and the overview's figures, held to the trial balance the plays have checked (#1659 "Reports
 * agree"). A file is read back as text, the way a spreadsheet or an accountant's program reads it: an amount with another
 * number of decimals than its currency has fails here, not only a wrong sum.
 */
import assert from 'node:assert/strict';
import type { Bill, ChartAccount, Customer, Invoice, Payment, Transaction, Vendor } from '../../types';
import { buildAccountantPack, packCsvFiles } from '../../lib/accountantExportPack';
import { partyStats } from '../../lib/aging';
import { booksOverview } from '../../lib/booksOverview';
import { addDaysYMD, dayNumber } from '../../lib/calendarDate';
import { parseCsv } from '../../lib/csv';
import { toCsv } from '../../lib/csvExport';
import { billsDueThisWeek, dashboardAging, dashboardComparison, dashboardFigures, withServerBalances } from '../../lib/dashboardOverview';
import { buildLenderReadyPackage } from '../../lib/lenderReadyPackage';
import { billListExport, invoiceListExport, listExportTable, vendorListExport } from '../../lib/listCsvExports';
import { buildSaftLedgerExport } from '../../lib/saftLedgerExport';
import { foldServerOpening, withServerOpening } from '../../lib/serverBalances';
import { isCashAccount } from '../../lib/txFilters';
import { generateOFX } from '../../lib/ofx-exporter';
import { plSheetRows } from '../../lib/plExport';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { bankExportLines, generateQIF, ledgerExportTable, trialBalanceExportTable, type ExportTable } from '../../lib/workspaceExports';
import { formatRegisteredReportCsv } from '../../server/reports/registry/formatters';
import type { ReportOutput } from '../../server/reports/registry/types';

type Sums = Record<string, number>;
/** The decimals of the currencies the plays keep books in, written here and not asked of the program. */
const DECIMALS: Record<string, number> = { JPY: 0, KRW: 0, KWD: 3, BHD: 3 };

/** An amount of a file in the currency's smallest unit. */
export function amountIn(currency: string, text: string, say: string): number {
  const decimals = DECIMALS[currency] ?? 2;
  assert.match(text, decimals ? new RegExp(String.raw`^-?\d+\.\d{${decimals}}$`) : /^-?\d+$/, `${say}: "${text}" is an amount in ${currency}`);
  return Number(text.replace('.', ''));
}
/** The rows of a file by the names of its columns. */
export const readBack = (text: string): Array<Record<string, string>> => {
  const [head, ...rows] = parseCsv(text, ',');
  return rows.map(row => Object.fromEntries(head.map((name, i) => [name, row[i] ?? ''])));
};
const written = (table: ExportTable) => readBack(toCsv(table.headers, table.rows));
const total = <T>(rows: readonly T[], of: (row: T) => number) => rows.reduce((sum, row) => sum + of(row), 0);
const sumsOf = <T>(rows: readonly T[], id: (row: T) => string, cents: (row: T) => number): Sums => {
  const sums: Sums = {};
  for (const row of rows) sums[id(row)] = (sums[id(row)] ?? 0) + cents(row);
  return Object.fromEntries(Object.entries(sums).filter(([, x]) => x !== 0).sort(([a], [b]) => (a < b ? -1 : 1)));
};

export interface Figures { income: number; costs: number; profit: number; assets: number; liabilities: number; equity: number; cash: number }
export interface FilesAsked {
  books: string; from: string; to: string;
  /** everything the overview was sent */
  accounts: ChartAccount[]; transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; customers: Customer[]; vendors: Vendor[];
  /** debit less credit of each account at the end of `to`, at the start of `from`, and between the two */
  held: Sums; opening: Sums; moved: Sums;
  figures: Figures;
  /** the reports a person downloads from the server */
  registered: ReportOutput[];
  /** the profit and loss of another period, from the server */
  profitOf: (from: string, to: string) => Promise<Pick<Figures, 'income' | 'costs' | 'profit'>>;
  say: (what: string) => string;
}

export async function filesAgree(asked: FilesAsked): Promise<void> {
  exportsAgree(asked);
  packsAgree(asked);
  await overviewAgrees(asked);
}

/** Settings › Export, and the files of the registered reports. */
function exportsAgree({ books, from, to, accounts, transactions, held, moved, registered, say }: FilesAsked) {
  const byCode = (sums: Sums) => sumsOf(Object.entries(sums), ([id]) => accounts.find(a => a.id === id)!.code || '', ([, cents]) => cents);
  const money = (text: string, what: string) => amountIn(books, text, say(what));
  const period = { startDate: from, endDate: to };
  const two = written(trialBalanceExportTable(transactions, accounts, to, 'debit-credit', books)), one = written(trialBalanceExportTable(transactions, accounts, to, 'balance', books));
  assert.deepEqual(sumsOf(two, r => r['Account Number'], r => money(r.Debit, 'the exported trial balance') - money(r.Credit, 'the exported trial balance')), byCode(held), say('the exported trial balance'));
  assert.deepEqual(sumsOf(one, r => r['Account Number'], r => money(r.Balance, 'the exported trial balance')), byCode(held), say('the exported trial balance in one column'));
  const entries = written(ledgerExportTable(transactions, accounts, period, books));
  assert.deepEqual(sumsOf(entries, r => r['Account ID'], r => money(r.Debit, 'the exported entries') - money(r.Credit, 'the exported entries')), sumsOf(Object.entries(moved), ([id]) => id, ([, x]) => x), say('the exported entries'));
  for (const account of accounts.filter(a => a.type === 'asset' && isCashAccount(a) && (!a.currency || a.currency === books))) {
    const amounts = generateQIF(bankExportLines(transactions, account, period, books), books).split('\n').filter(line => line.startsWith('T'));
    assert.equal(total(amounts, line => money(line.slice(1), 'the bank file')), moved[account.id] ?? 0, say(`the bank file of ${account.name}`));
    const ofx = generateOFX(bankExportLines(transactions, account, period, books), { ...account, currency: books, balanceCents: held[account.id] ?? 0 }, period), amountsOf = (tag: string) => [...ofx.matchAll(new RegExp(`<${tag}>([^\\n<]*)`, 'g'))].map(found => money(found[1], 'the OFX file'));
    assert.deepEqual([total(amountsOf('TRNAMT'), x => x), amountsOf('BALAMT')], [moved[account.id] ?? 0, [held[account.id] ?? 0]], say(`the OFX file of ${account.name}`));
  }
  filesAsText(registered, books, say);
}

/** A registered report as a CSV file: every amount as the report has it, in the decimals of the books. */
export function filesAsText(outputs: readonly ReportOutput[], books: string, say: (what: string) => string): void {
  for (const output of outputs) {
    const lines = readBack(formatRegisteredReportCsv(output)), columns = output.columns.filter(c => c.kind === 'money_cents');
    assert.ok(columns.length > 0, say(`${output.reportId} has amounts`));
    for (const column of columns) {
      const cells = [...output.rows.map(row => row.cells[column.id]), ...(output.totals ? [output.totals[column.id]] : [])];
      const read = lines.slice(0, cells.length).map(line => line[column.header]);
      assert.deepEqual(read.map(text => (text === '' ? null : amountIn(books, text, say(output.reportId)))), cells.map(cents => (typeof cents === 'number' ? cents : null)), say(`${output.reportId} as text, its column ${column.header}`));
    }
  }
}

/** The accountant's pack, the lender's package and the audit file for a tax office. */
function packsAgree({ books, from, to, accounts, transactions, invoices, bills, customers, vendors, held, opening, moved, figures, say }: FilesAsked) {
  const same = (sums: Sums) => sumsOf(Object.entries(sums), ([id]) => id, ([, cents]) => cents);
  const money = (text: string, what: string) => amountIn(books, text, say(what));
  const pack = buildAccountantPack({ books: null, workspaceName: 'Lark', currency: books, startDate: from, endDate: to, asOfDate: to, generatedAt: `${to}T12:00:00Z`, accounts, transactions, invoices, bills, customers, vendors });
  const files = new Map(packCsvFiles(pack).map(file => [file.path.split('/')[1], file.content]));
  const idOf = (row: Record<string, string>) => accounts.find(a => (a.code || '') === row['Account code'] && a.name === row['Account name'])!.id;
  const debits = (row: Record<string, string>) => money(row[`Debit (${books})`], 'the pack') - money(row[`Credit (${books})`], 'the pack');
  const tb = readBack(files.get('trial-balance.csv')!), totals = tb.pop()!;
  assert.deepEqual([sumsOf(tb, idOf, debits), debits(totals)], [same(held), 0], say("the accountant's trial balance"));
  const natural = (id: string, cents: number) => (['asset', 'expense', 'cost_of_goods'].includes(accounts.find(a => a.id === id)!.type) ? cents : -cents);
  const running = (row: Record<string, string>) => natural(idOf(row), money(row[`Running balance (${books})`], 'the pack'));
  const ledger = readBack(files.get('general-ledger.csv')!);
  assert.deepEqual(sumsOf(ledger.filter(r => r['Row type'] === 'Opening balance'), idOf, running), same(opening), say("the accountant's ledger opens"));
  assert.deepEqual(sumsOf(ledger.filter(r => r['Row type'].startsWith('Account total')), idOf, running), same(held), say("the accountant's ledger ends"));
  const part = (row: Record<string, string>, side: string) => { const text = row[`${side} (${books})`]; return text ? money(text, 'the pack') : 0; };
  assert.deepEqual(sumsOf(ledger.filter(r => r['Row type'] === 'Entry'), idOf, r => part(r, 'Debit') - part(r, 'Credit')), same(moved), say("the lines of the accountant's ledger"));

  // without the documents: their open amounts on a past day need the settlements (the reports play has those)
  const lender = buildLenderReadyPackage({ workspace: { id: 'w', name: 'Lark', currency: books }, period: { from, to }, generatedAt: `${to}T12:00:00Z`, accounts, transactions, invoices: [], bills: [], auditLogs: [] });
  const of = lender.summary;
  assert.deepEqual([of.revenueCents - of.expenseCents, of.netIncomeCents, of.totalAssetsCents, of.totalLiabilitiesCents, of.totalEquityWithRetainedCents, of.balancedBalanceSheet, of.balancedTrialBalance],
    [figures.profit, figures.profit, figures.assets, figures.liabilities, figures.equity, true, true], say("the lender's package"));
  const lenderTb = readBack(lender.files.find(f => f.name === '01-trial-balance.csv')!.text).slice(0, -1);
  assert.deepEqual(sumsOf(lenderTb, r => r.Code, r => money(r.Net, "the lender's trial balance")), sumsOf(Object.entries(held), ([id]) => accounts.find(a => a.id === id)!.code || '', ([, x]) => x), say("the lender's trial balance"));

  const audit = buildSaftLedgerExport({ workspace: { id: 'w', name: 'Lark', currency: books, country: 'LU' }, accounts, customers, vendors, transactions, fromDate: from, toDate: to, createdDate: to });
  const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? '';
  const sections = audit.xml.split('<Account>').slice(1).map(x => x.split('</Account>')[0]);
  for (const [when, sums] of [['Opening', opening], ['Closing', held]] as const) {
    assert.deepEqual(sumsOf(sections, x => tag(x, 'AccountID'), x => money(tag(x, `${when}DebitBalance`), 'the audit file') - money(tag(x, `${when}CreditBalance`), 'the audit file')), same(sums), say(`the audit file, ${when}`));
  }
}

/** The overview: its cards against the period before and month by month, with part of the books on the server, and the analysis page. */
async function overviewAgrees({ books, from, to, accounts, transactions, held, opening, figures, profitOf, say }: FilesAsked) {
  const period = { startDate: from, endDate: to }, all = dashboardComparison(accounts, transactions, period, books);
  const now = [figures.income, figures.costs, figures.profit, figures.assets - figures.liabilities, figures.cash];
  const said = (f: ReturnType<typeof dashboardFigures>) => [f.revenue, f.expenses, f.profit, f.networth, f.cash];
  assert.deepEqual(said(all.current), now, say('the cards of the overview'));
  assert.equal(total(all.current.banks, bank => bank.cents), figures.cash, say('the bank accounts of the overview'));
  const [past, year] = [await profitOf(all.previousPeriod.startDate, all.previousPeriod.endDate), await profitOf(`${all.months[0].label}-01`, to)];
  assert.deepEqual([all.previous.revenue, all.previous.expenses, all.previous.profit], [past.income, past.costs, past.profit], say('the period before'));
  assert.deepEqual([total(all.months, m => m.revenue), total(all.months, m => m.expenses), total(all.months, m => m.profit)], [year.income, year.costs, year.profit], say('the twelve months of the overview'));

  // a long history: the server sums what came before the period and the browser holds the rest
  const server = { workspaceId: 'w', asOf: addDaysYMD(from, -1), accounts: opening };
  const folded = foldServerOpening(transactions, server);
  assert.deepEqual(said(withServerBalances(all, dashboardComparison(accounts, folded, period, books), period, server.asOf).current), now, say("the cards with the server's balances"));

  const days = dayNumber(to) - dayNumber(from) + 1, until = transactions.filter(tx => String(tx.date).slice(0, 10) <= to);
  const own = booksOverview({ transactions: until, accounts: withServerOpening(accounts.map(a => ({ ...a, openingBalanceCents: 0 })), [], { workspaceId: 'w', asOf: to, accounts: held }, books), currency: books, today: to, days });
  assert.deepEqual([own.incomeCents, own.costsCents, own.profitCents, own.cashCents, own.unbalanced], [figures.income, figures.costs, figures.profit, figures.cash, 0], say('the analysis page'));
  assert.deepEqual(own.months.map(m => [m.label, m.income, m.costs]), all.months.map(m => [m.label, m.revenue, m.expenses]), say('the months of the analysis page and of the overview'));
}

export type ProfitAnswer = NonNullable<Parameters<typeof plSheetRows>[0]['data']>;
/** The sheet of the profit and loss beside another period: in both columns the lines of a section add up to its total, and the totals to the profit. */
export function profitSheetAgrees(now: ProfitAnswer, before: ProfitAnswer, books: string, say: (what: string) => string): void {
  // the server lists every account; the page's own figures, and a budget, only those with an amount
  const section = <S extends NonNullable<ProfitAnswer['cogs']>>(of: S): S => ({ ...of, accounts: Object.fromEntries(Object.entries(of.accounts).filter(([, account]) => account.balance)) });
  const [data, prevData] = [now, before].map(of => ({ ...of, income: section(of.income), expense: section(of.expense), ...(of.cogs ? { cogs: section(of.cogs) } : {}) }));
  const labels = { title: 'P', revenueStreams: 'Earned', expenseClusters: 'Spent', netLabel: 'Left', exportName: 'p' };
  for (const [column, told] of [['amount', data], ['priorAmount', prevData]] as const) {
    let lines = 0, left = 0;
    const totals: number[] = [];
    for (const row of plSheetRows({ data, prevData, isComparative: true, labels }, books)) {
      if (Array.isArray(row)) continue;
      const amount = Number(row[column]);
      if (row.account === 'LEFT') { left = amount; continue; }
      if (!/^Total /.test(String(row.account))) { lines += amount; continue; }
      assert.ok(Math.abs(lines - amount) < 0.0005, say(`the sheet of the profit and loss, ${column}: the lines before "${row.account}" are ${lines}, the total says ${amount}`));
      totals.push(amount); lines = 0;
    }
    const major = (cents: number) => minorToMajor(cents, books);
    assert.deepEqual([totals[0], totals.at(-1), left], [major(told.income.total), major(told.expense.total), major(told.netIncome)], say(`the totals of the sheet of the profit and loss, ${column}`));
  }
}

export interface OwedAsked {
  books: string; day: string; today: string; from: string;
  screen: Pick<FilesAsked, 'accounts' | 'transactions' | 'invoices' | 'bills' | 'customers' | 'vendors'>;
  /** the dated settlements of every document, and the payments, as the lender's screen reads them */
  settlements: Parameters<typeof buildLenderReadyPackage>[0]['settlementAllocations'];
  payments: Payment[];
  /** what the play knows is open in the books' currency on `day` and today, and of each document in its own currency now */
  owed: { invoices: number; bills: number }; now: { invoices: number; bills: number };
  documents: ReadonlyArray<{ side: 'invoices' | 'bills'; number: string; currency: string; amount: number; left: number }>;
  vendorBalances: Record<string, number>;
  say: (what: string) => string;
}

/** What is owed: on the overview, in the lists a person downloads and in the packs. */
export function owedFilesAgree({ books, day, today, from, screen, settlements, payments, owed, now, documents, vendorBalances, say }: OwedAsked): void {
  const { accounts, transactions, invoices, bills, customers, vendors } = screen;
  // Every part paid in another currency is rounded by itself and a document does not say how many parts it was paid in, so
  // figures worked out from the documents alone may be off by the smallest unit for each part after the first; never by more.
  const parts = new Map<string, number>();
  for (const event of settlements ?? []) parts.set(event.documentId, (parts.get(event.documentId) ?? 0) + 1);
  const room = (docs: ReadonlyArray<Invoice | Bill>) => total(docs.filter(d => d.currency && d.currency !== books), d => Math.max(0, (parts.get(d.id) ?? 0) - 1));
  const near = (got: number, cents: number, docs: ReadonlyArray<Invoice | Bill>, what: string) => assert.ok(Math.abs(got - cents) <= room(docs), say(`${what}: ${got} where the books hold ${cents}, and rounding explains ${room(docs)}`));
  for (const [side, parties, docs, cents] of [['customer', customers, invoices, now.invoices], ['vendor', vendors, bills, now.bills]] as const) {
    near(partyStats(docs, [], side, today, books).outstandingCents, cents, docs, `the ${side} card of the overview`);
    near(total(dashboardAging(parties, docs, side, today, books).rows, row => row.total), cents, docs, `the ages of the ${side} card`);
  }
  // every bill of the play is due on one day: a week before it all of them are in the card, and eight days before it none is
  const open = documents.filter(d => d.side === 'bills' && d.left > 0).length, due = addDaysYMD(today, 30);
  const week = billsDueThisWeek(bills, addDaysYMD(due, -7), books), early = billsDueThisWeek(bills, addDaysYMD(due, -8), books);
  assert.deepEqual([week.count, early.count, early.totalCents], [open, 0, 0], say('the bills due this week'));
  near(week.totalCents, now.bills, bills, 'the bills due this week');

  const known = (side: string) => Object.fromEntries(documents.filter(d => d.side === side).map(d => [d.number, [d.currency, d.amount, d.left]]));
  const listed = (rows: Array<Record<string, string>>, number: string, left: string) => Object.fromEntries(rows.map(r => [r[number], [r.Currency, ...[r.Amount, r[left]].map(text => amountIn(r.Currency, text, say('a downloaded list')))]]));
  assert.deepEqual(listed(written(listExportTable(invoiceListExport(books), invoices)), 'Number', 'Still Due'), known('invoices'), say('the downloaded list of invoices'));
  assert.deepEqual(listed(written(listExportTable(billListExport(books), bills)), 'Bill Number', 'Amount Due'), known('bills'), say('the downloaded list of bills'));
  const suppliers = written(listExportTable(vendorListExport(vendorBalances, books), vendors));
  assert.equal(total(suppliers, r => amountIn(books, r['Outstanding Balance'], say('the downloaded list of suppliers'))), now.bills, say('the downloaded list of suppliers'));

  const pack = buildAccountantPack({ books: null, workspaceName: 'Lark', currency: books, startDate: from, endDate: today, asOfDate: today, generatedAt: `${today}T12:00:00Z`, accounts, transactions, invoices, bills, customers, vendors });
  const files = new Map(packCsvFiles(pack).map(file => [file.path.split('/')[1], file.content]));
  for (const [name, cents, docs] of [['accounts-receivable.csv', now.invoices, invoices], ['accounts-payable.csv', now.bills, bills]] as const) {
    const rows = readBack(files.get(name)!), last = rows.pop()!, money = (r: Record<string, string>) => amountIn(books, r[`Total (${books})`], say(name));
    assert.equal(total(rows, money), money(last), say(`${name} of the accountant's pack adds up`));
    near(money(last), cents, docs, `${name} of the accountant's pack`);
  }
  const { summary } = buildLenderReadyPackage({ workspace: { id: 'w', name: 'Lark', currency: books }, period: { from, to: day }, generatedAt: `${today}T12:00:00Z`, accounts, transactions, invoices, bills, payments, settlementAllocations: settlements, auditLogs: [] });
  near(summary.openReceivablesCents, owed.invoices, invoices, `what customers owe on ${day} in the lender's package`);
  near(summary.openPayablesCents, owed.bills, bills, `what suppliers are owed on ${day} in the lender's package`);
}
