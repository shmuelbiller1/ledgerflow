import test from 'node:test';
import assert from 'node:assert/strict';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { fiveShopsBooks } from './helpers/fiveShops';
import { runGuestReport } from '../areas/reports/ui/guestReport';
import { buildFirstPage, firstPagePeriods, openDocumentNeeds, splitFirstNeed, urgentDocumentNeeds, type FirstPageReportOutput } from '../areas/reports/domain/personalPages/firstPage';

const FIXED_TODAY = '2026-11-30';
const report = (id: string, params: Record<string, string>) => `/api/v1/reports/registry/${id}?${new URLSearchParams({ workspaceId: 'guest', ...params }).toString()}`;

function rowsById<T extends { id: string }>(rows: T[]): Record<string, Record<string, unknown>> {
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
        profitAndLoss: pl, profitAndLossBefore: plBefore, openBills, overview, accounts: books.accounts,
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
      assert.equal(openBills.metadata!.hasDocuments, true, `${currency}: the report says invoices/bills exist`);
      const bills = openDocumentNeeds(openBills, 'bill');
      assert.deepEqual(bills.map(bill => [bill.recordId, bill.amountCents, (bill.daysLate ?? 0) > 0]), [
        ['bill-contractor-1', 148_000, true],
        ['bill-contractor-2', 70_000, true],
      ], `${currency}: both bills are overdue, oldest first`);
      const lateBills = model.needs.filter(need => need.kind === 'late-bills');
      assert.equal(lateBills.length, 1, `${currency}: two late bills are one group in Needs you`);
      assert.equal(lateBills[0].count, 2);
      assert.equal(lateBills[0].lateCents, openBills.metadata!.lateCents);
      assert.equal(lateBills[0].amountCents, openBills.metadata!.lateCents);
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
    loadGuestSampleBook('complex', FIXED_TODAY);
    const dates = firstPagePeriods(FIXED_TODAY, 1);
    const [pl, plBefore, openBills, openInvoices, overview] = await Promise.all([
      runGuestReport(report('profit-and-loss', { startDate: dates.period.startDate, endDate: dates.period.endDate })),
      runGuestReport(report('profit-and-loss', { startDate: dates.before.startDate, endDate: dates.before.endDate })),
      runGuestReport(report('open-bills', { asOfDate: FIXED_TODAY })),
      runGuestReport(report('open-invoices', { asOfDate: FIXED_TODAY })),
      runGuestReport(report('books-overview', { asOfDate: FIXED_TODAY })),
    ]);
    const model = buildFirstPage({
      today: FIXED_TODAY, currency: 'USD', emptyBooks: false, hasInvoices: true, hasBills: true, hasProjects: false,
      profitAndLoss: pl, profitAndLossBefore: plBefore, openBills, openInvoices, overview,
    });
    assert.equal(pl.metadata!.incomeTotalCents, 45_414_700, 'income includes Euro entries converted at the entry rate');
    assert.equal((overview.metadata as { monthEnd?: { month?: string } } | undefined)?.monthEnd?.month, FIXED_TODAY.slice(0, 7), 'month-end steps are for the current month of the books');
    assert.equal(model.figures.find(item => item.id === 'income')!.valueCents, pl.metadata!.incomeTotalCents);
    assert.equal(model.figures.find(item => item.id === 'profit')!.valueCents, pl.metadata!.netIncomeCents);
    assert.equal(model.figures.find(item => item.id === 'openInvoices')!.valueCents, 240_000, 'open invoices include the part-paid Dune invoice ($900 left)');
    assert.equal(model.figures.find(item => item.id === 'openInvoices')!.valueCents, openInvoices.metadata!.openCents);
    assert.deepEqual(model.rates, [{ currency: 'EUR', min: 1.1, max: 1.1 }], 'the Euro rate used in the shown period is 1.10');
    assert.deepEqual(model.rates, pl.metadata!.ratesUsed, 'rates come from the profit-and-loss report of the shown period');
    const allBills = openDocumentNeeds(openBills, 'bill');
    const allInvoices = openDocumentNeeds(openInvoices, 'invoice');
    const partPaidBill = allBills.find(need => need.recordId === 'cx-bill-2');
    assert.equal(partPaidBill?.amountCents, 70_000, 'part-paid supplier bill shows only what is left');
    const partPaidInvoice = allInvoices.find(need => need.recordId === 'cx-inv-2');
    assert.equal(partPaidInvoice?.amountCents, 90_000, 'part-paid client invoice shows only what is left');
    const lateBills = model.needs.filter(need => need.kind === 'late-bills');
    const lateInvoices = model.needs.filter(need => need.kind === 'late-invoices');
    assert.equal(lateBills.length, 1);
    assert.equal(lateBills[0].count, allBills.filter(need => (need.daysLate ?? 0) > 0).length);
    assert.equal(lateBills[0].lateCents, openBills.metadata!.lateCents);
    assert.equal(lateInvoices.length, 1);
    assert.equal(lateInvoices[0].count, allInvoices.filter(need => (need.daysLate ?? 0) > 0).length);
    assert.equal(lateInvoices[0].lateCents, openInvoices.metadata!.lateCents);
    assert.equal(allBills.reduce((sum, need) => sum + (need.amountCents ?? 0), 0), openBills.metadata!.openCents);
    assert.equal(allInvoices.reduce((sum, need) => sum + (need.amountCents ?? 0), 0), openInvoices.metadata!.openCents);
  } finally {
    endGuestDatabase();
  }
});

test('only late or due within 7 days wait; many late documents are one group with the report lateCents; rates are the shown period only', () => {
  const bills: FirstPageReportOutput = {
    rows: [
      { id: 'b-late', cells: { party: 'Late Supplier', number: 'B-1', openCents: 50_000, lateCents: 50_000, daysLate: 20, dueDate: '2026-11-10' } },
      { id: 'b-soon', cells: { party: 'Soon Supplier', number: 'B-2', openCents: 30_000, lateCents: 0, daysLate: 0, dueDate: '2026-12-03' } },
      { id: 'b-later', cells: { party: 'Later Supplier', number: 'B-3', openCents: 70_000, lateCents: 0, daysLate: 0, dueDate: '2026-12-31' } },
    ],
    metadata: { lateCents: 50_000, openCents: 150_000, hasDocuments: true },
  };
  const invoices: FirstPageReportOutput = {
    rows: [
      { id: 'i-1', cells: { party: 'A', number: 'I-1', openCents: 100_000, lateCents: 100_000, daysLate: 12, dueDate: '2026-11-18' } },
      { id: 'i-2', cells: { party: 'B', number: 'I-2', openCents: 200_000, lateCents: 200_000, daysLate: 4, dueDate: '2026-11-26' } },
      { id: 'i-3', cells: { party: 'C', number: 'I-3', openCents: 300_000, lateCents: 0, daysLate: 0, dueDate: '2027-01-15' } },
    ],
    metadata: { lateCents: 300_000, openCents: 600_000, hasDocuments: true },
  };
  const model = buildFirstPage({
    today: FIXED_TODAY, currency: 'USD', emptyBooks: false, hasInvoices: true, hasBills: true, hasProjects: false,
    profitAndLoss: { rows: [], metadata: { ratesUsed: [{ currency: 'EUR', min: 1.1, max: 1.25 }] } },
    profitAndLossBefore: { rows: [], metadata: { ratesUsed: [{ currency: 'EUR', min: 2, max: 2 }] } },
    openBills: bills, openInvoices: invoices,
  });
  assert.deepEqual(model.needs.map(need => need.kind), ['bill', 'late-invoices', 'bill']);
  assert.equal(model.needs[0].recordId, 'b-late', 'one late bill is named as before');
  assert.equal(model.needs[1].count, 2);
  assert.equal(model.needs[1].amountCents, 300_000, 'the group amount is the report lateCents');
  assert.equal(model.needs[1].lateCents, 300_000);
  assert.equal(model.needs[2].recordId, 'b-soon', 'a bill due within 7 days waits');
  assert.ok(model.needs.every(need => need.kind !== 'late-bills' || (need.daysLate ?? 0) > 0));
  assert.ok(!model.needs.some(need => need.recordId === 'b-later'), 'a bill due in a month does not wait');
  assert.ok(!model.needs.some(need => need.recordId === 'i-3'), 'an invoice due in a month does not wait');
  assert.deepEqual(model.rates, [{ currency: 'EUR', min: 1.1, max: 1.25 }], 'rates are from the shown profit-and-loss period, not the earlier report');
  const urgent = urgentDocumentNeeds(invoices, 'invoice', FIXED_TODAY);
  assert.deepEqual(urgent.map(need => need.kind), ['late-invoices']);
  assert.equal(urgentDocumentNeeds(bills, 'bill', FIXED_TODAY).length, 2);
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
      profitAndLoss: now, profitAndLossBefore: now, balanceSheet: { rows: [] }, overview: { rows: [] }, accounts: [],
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
