import test from 'node:test';
import assert from 'node:assert/strict';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { fiveShopsBooks } from './helpers/fiveShops';
import { runGuestReport } from '../areas/reports/ui/guestReport';
import { buildFirstPage, firstPagePeriods, openDocumentNeeds, ratesUsed, splitFirstNeed } from '../areas/reports/domain/personalPages/firstPage';

const FIXED_TODAY = '2026-11-30';
const report = (id: string, params: Record<string, string>) => `/api/v1/reports/registry/${id}?${new URLSearchParams({ workspaceId: 'guest', ...params }).toString()}`;

function rowsById<T extends { id: string }>(rows: T[]): Record<string, T & { workspaceId: string }> {
  return Object.fromEntries(rows.map(row => [row.id, { ...row, workspaceId: 'guest' }]));
}

test('first page figures equal the official report in USD, JPY and KWD; both late bills are counted', async () => {
  for (const currency of ['USD', 'JPY', 'KWD']) {
    startGuestDatabase();
    try {
      const books = fiveShopsBooks(currency, 'guest', false, FIXED_TODAY);
      initializeGuestDatabase({
        workspaces: { guest: { id: 'guest', uid: 'owner-sample', workspaceId: 'guest', name: 'Five shops', currency, defaultCurrency: currency, timezone: 'UTC', fiscalYearStartMonth: 1, roles: { 'owner-sample': 'owner' }, dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } },
        chartAccounts: rowsById(books.accounts.map(account => ({ ...account, workspaceId: 'guest' }))),
        transactions: rowsById(books.transactions.map(tx => ({ ...tx, workspaceId: 'guest' }))),
        dimensionNodes: Object.fromEntries(books.dimensionNodes.map(node => [`location:${node.id}`, { ...node, dimensionId: 'location', workspaceId: 'guest' }])),
        vendors: rowsById(books.vendors),
        bills: rowsById(books.bills),
        invoices: {}, payments: {}, paymentAllocations: {}, projects: {},
      });
      const dates = firstPagePeriods(FIXED_TODAY, 1);
      const [pl, plBefore, openBills, overview] = await Promise.all([
        runGuestReport(report('profit-and-loss', { startDate: dates.period.startDate, endDate: dates.period.endDate })),
        runGuestReport(report('profit-and-loss', { startDate: dates.before.startDate, endDate: dates.before.endDate })),
        runGuestReport(report('open-bills', { asOfDate: FIXED_TODAY })),
        runGuestReport(report('books-overview', { asOfDate: FIXED_TODAY })),
      ]);
      const model = buildFirstPage({
        today: FIXED_TODAY, currency, emptyBooks: false, hasInvoices: false, hasBills: true, hasProjects: false,
        profitAndLoss: pl, profitAndLossBefore: plBefore, openBills, overview, accounts: books.accounts, transactions: books.transactions,
      });
      const figure = (id: string) => model.figures.find(item => item.id === id)!;
      assert.equal(figure('income').valueCents, pl.metadata!.incomeTotalCents, `${currency}: income equals profit-and-loss`);
      assert.equal(figure('income').beforeCents, plBefore.metadata!.incomeTotalCents, `${currency}: earlier income equals profit-and-loss`);
      assert.equal(figure('costs').valueCents, Number(pl.metadata!.cogsTotalCents) + Number(pl.metadata!.expenseTotalCents), `${currency}: costs equal the report totals`);
      assert.equal(figure('profit').valueCents, pl.metadata!.netIncomeCents, `${currency}: profit equals the report net income`);
      assert.equal(figure('profit').beforeCents, plBefore.metadata!.netIncomeCents, `${currency}: earlier profit equals the report`);
      assert.equal(figure('openBills').valueCents, openBills.metadata!.openCents, `${currency}: unpaid bills equal open-bills`);
      assert.equal(figure('openBills').lateCents, openBills.metadata!.lateCents, `${currency}: late amount equals open-bills`);
      assert.equal(figure('openBills').lateCount, 2, `${currency}: both overdue bills are counted`);
      const bills = openDocumentNeeds(openBills, 'bill');
      assert.deepEqual(bills.map(bill => [bill.recordId, bill.amountCents, (bill.daysLate ?? 0) > 0]), [
        ['bill-contractor-1', 148_000, true],
        ['bill-contractor-2', 70_000, true],
      ], `${currency}: both bills are overdue, oldest first`);
      assert.equal(model.needs.filter(need => need.kind === 'bill').length, 2, `${currency}: both bills wait in Needs you`);
      assert.deepEqual(model.rates, [], `${currency}: one currency needs no rate note`);
    } finally {
      endGuestDatabase();
    }
  }
});

test('complex book: two currencies show the rate used; part payments and split entries equal the official reports', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    const book = loadGuestSampleBook('complex', FIXED_TODAY);
    const dates = firstPagePeriods(FIXED_TODAY, 1);
    const [pl, plBefore, openBills, openInvoices, overview] = await Promise.all([
      runGuestReport(report('profit-and-loss', { startDate: dates.period.startDate, endDate: dates.period.endDate })),
      runGuestReport(report('profit-and-loss', { startDate: dates.before.startDate, endDate: dates.before.endDate })),
      runGuestReport(report('open-bills', { asOfDate: FIXED_TODAY })),
      runGuestReport(report('open-invoices', { asOfDate: FIXED_TODAY })),
      runGuestReport(report('books-overview', { asOfDate: FIXED_TODAY })),
    ]);
    const txs = book.tables.transactions as unknown as Parameters<typeof ratesUsed>[0];
    const model = buildFirstPage({
      today: FIXED_TODAY, currency: 'USD', emptyBooks: false, hasInvoices: true, hasBills: true, hasProjects: false,
      profitAndLoss: pl, profitAndLossBefore: plBefore, openBills, openInvoices, overview, transactions: txs,
    });
    assert.equal(pl.metadata!.incomeTotalCents, 45_414_700, 'income includes Euro entries converted at the entry rate');
    assert.equal(model.figures.find(item => item.id === 'income')!.valueCents, pl.metadata!.incomeTotalCents);
    assert.equal(model.figures.find(item => item.id === 'profit')!.valueCents, pl.metadata!.netIncomeCents);
    assert.equal(model.figures.find(item => item.id === 'openInvoices')!.valueCents, 240_000, 'open invoices include the part-paid Dune invoice ($900 left)');
    assert.equal(model.figures.find(item => item.id === 'openInvoices')!.valueCents, openInvoices.metadata!.openCents);
    assert.deepEqual(model.rates, [{ currency: 'EUR', min: 1.1, max: 1.1 }], 'the Euro rate used is 1.10');
    const partPaidBill = model.needs.find(need => need.recordId === 'cx-bill-2');
    assert.equal(partPaidBill?.amountCents, 70_000, 'part-paid supplier bill shows only what is left');
    const partPaidInvoice = model.needs.find(need => need.recordId === 'cx-inv-2');
    assert.equal(partPaidInvoice?.amountCents, 90_000, 'part-paid client invoice shows only what is left');
    assert.equal(model.needs.filter(need => need.kind === 'bill' || need.kind === 'invoice').length, openDocumentNeeds(openBills, 'bill').length + openDocumentNeeds(openInvoices, 'invoice').length);
    assert.equal(openDocumentNeeds(openBills, 'bill').reduce((sum, need) => sum + (need.amountCents ?? 0), 0), openBills.metadata!.openCents);
    assert.equal(openDocumentNeeds(openInvoices, 'invoice').reduce((sum, need) => sum + (need.amountCents ?? 0), 0), openInvoices.metadata!.openCents);
  } finally {
    endGuestDatabase();
  }
});

test('the first need is not repeated in Needs you, and empty books are not a real zero', async () => {
  startGuestDatabase();
  try {
    const complex = buildGuestSampleBook('complex', FIXED_TODAY);
    assert.ok(complex.tables.transactions && complex.tables.transactions.length >= 5000);
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    const empty = buildGuestSampleBook('empty', FIXED_TODAY);
    assert.equal(empty.tables.transactions?.length, 0);
    const now = { rows: [], metadata: { incomeTotalCents: 0, cogsTotalCents: 0, expenseTotalCents: 0, netIncomeCents: 0 } };
    const model = buildFirstPage({
      today: FIXED_TODAY, currency: 'USD', emptyBooks: true, hasInvoices: false, hasBills: false, hasProjects: false,
      profitAndLoss: now, profitAndLossBefore: now, balanceSheet: { rows: [] }, overview: { rows: [] }, accounts: [], transactions: [],
    });
    assert.equal(model.emptyBooks, true);
    const split = splitFirstNeed(model.needs);
    assert.equal(split.first, null);
    assert.deepEqual(split.rest, []);
    const two = splitFirstNeed([{ id: 'a', kind: 'bill', amountCents: 1 }, { id: 'b', kind: 'invoice', amountCents: 2 }]);
    assert.equal(two.first?.id, 'a');
    assert.deepEqual(two.rest.map(item => item.id), ['b'], 'what stands in Do this first is not repeated in Needs you');
  } finally {
    endGuestDatabase();
  }
});
