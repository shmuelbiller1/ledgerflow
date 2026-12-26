/** "How are my books?" on real books: every figure is the one of the report it names, for the whole and for one branch. */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sameDaysBefore } from '../areas/reports/server/booksOverview';
import { buildRegisteredReportCsvTable } from '../server/reports/registry/formatters';
import { startCompanies, type Companies } from './helpers/companyJourney';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };

test('the same days of the month before', () => {
  assert.deepEqual(sameDaysBefore('2026-03-10'), { startDate: '2026-02-01', endDate: '2026-02-10' });
  assert.deepEqual(sameDaysBefore('2026-03-31'), { startDate: '2026-02-01', endDate: '2026-02-28' });
  assert.deepEqual(sameDaysBefore('2026-01-31'), { startDate: '2025-12-01', endDate: '2025-12-31' });
});

describe('how the books stand', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('books-overview'); });
  after(async () => { await app?.stop(); });

  test('for the whole books and for a branch', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Copperleaf Inn', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: [H.location, M.location] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const bank = c.account('1010'), rent = '5200';
    await c.invoice('INV-1', 'Alder', '2026-02-05', '2026-02-20', [['4000', 300_00, H]]);
    const two = await c.invoice('INV-2', 'Alder', '2026-03-04', '2026-04-04', [['4000', 100_00, H], ['4000', 50_00, M]]);
    await c.invoice('INV-3', 'Alder', '2026-02-25', '2026-04-25', [['4000', 7_00, M]]);
    await c.bill('B-1', 'Fern', '2026-03-02', '2026-03-05', [[rent, 40_00, M]]);
    await c.run('payment.receive', { paymentDate: '2026-03-06', amountCents: 60_00, cashAccountId: bank, allocations: [{ documentId: two, documentType: 'invoice', amountCents: 60_00 }] });
    await c.importStatement('Date,Description,Amount\n2026-03-07,Coffee beans,-12.50\n2026-03-20,Later,-1.00\n');

    const read = async (more: Row = {}) => {
      const { rows, metadata, scope } = await c.report('registry/books-overview', { asOfDate: '2026-03-10', ...more });
      return { metadata, scope, at: Object.fromEntries((rows as Row[]).map(r => [r.id, [r.cells.amountCents, r.cells.beforeCents, r.cells.count]])) };
    };
    const all = await read();
    assert.deepEqual(all.metadata.sameDaysBefore, { startDate: '2026-02-01', endDate: '2026-02-10' });
    assert.deepEqual([all.at.money, all.at.income, all.at.costs, all.at.profit, all.at.customersOwe, all.at.customersLate, all.at.oweSuppliers, all.at.suppliersLate], [
      [60_00, null, null], [150_00, 300_00, null], [40_00, 0, null], [110_00, 300_00, null], [397_00, null, 1], [300_00, null, null], [40_00, null, 1], [40_00, null, null]]);
    assert.deepEqual(all.at.bankLines, [null, null, 1], 'the line of 20 March is not there yet');
    assert.equal(all.metadata.monthEnd.month, '2026-02');
    assert.equal(all.at.monthEnd[2], all.metadata.monthEnd.stepsLeft.length);

    // both branches add up to the whole, and what belongs to no branch is not said for one
    const parts = await Promise.all([H, M].map(({ location }) => read({ labels: `location=${location}` })));
    for (const id of ['income', 'costs', 'profit', 'customersOwe', 'customersLate', 'oweSuppliers', 'suppliersLate']) {
      for (const i of [0, 1]) assert.equal(parts.reduce((sum, part) => sum + (part.at[id][i] ?? 0), 0), all.at[id][i] ?? 0, `${id} ${i}`);
    }
    assert.deepEqual([parts[1].at.income, parts[1].at.costs], [[50_00, 0, null], [40_00, 0, null]]);
    assert.deepEqual([parts[0].at.money, parts[0].at.bankLines, parts[0].at.monthEnd, parts[0].metadata.monthEnd], [undefined, undefined, undefined, undefined]);
    assert.ok(parts[0].scope.labelFilter);

    // a credit makes the customer owe less than what is late: both are said, and the credit
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-1`, data: { number: 'CN-1', customerId: await c.idOf('customers', 'Alder'), customerName: 'Alder', invoiceId: two, date: '2026-03-08', status: 'open', currency: 'USD', amountCents: 110_00, remainingCents: 110_00 } });
    const withCredit = (await read()).at;
    assert.deepEqual([withCredit.customersOwe[0], withCredit.customersLate[0], withCredit.customersCredits[0]], [287_00, 300_00, -110_00]);

    // a page's "this year" asks for 31 December of it: a day to come is today
    const today = new Date().toISOString().slice(0, 10);
    const later = await c.report('registry/books-overview', { asOfDate: '2199-12-31' });
    assert.ok(later.metadata.asOfDate >= today && later.metadata.asOfDate < '2199-12-31');

    // each language reads the rows in its own words; a program keeps the report's name
    const money = (later.rows as Row[])[0];
    assert.equal(money.cells.report, 'balance-sheet');
    const english = buildRegisteredReportCsvTable(later as never, 'en').rows[0], hebrew = buildRegisteredReportCsvTable(later as never, 'he').rows[0];
    assert.deepEqual([english[0], english[4]], ['Money in bank and cash', money.cellWords.report.en]);
    assert.deepEqual([hebrew[0], hebrew[4]], [money.cellWords.item.he, money.cellWords.report.he]);
    assert.notEqual(hebrew[0], english[0]);
  });
});
