/**
 * Who owes how much, for one branch (ar-aging-summary, ap-aging-summary with a label). The answer key is the books: on every
 * day, a branch's open invoices less its open credits are what its lines on the receivable account add up to, and the
 * branches with the rest are the whole report, in every column.
 *
 * One thing the books do not hold: a credit used on an invoice makes no entry, also when it came from other branches than the
 * invoice. On 5 April 20.00 of a credit (Harbour 6.67, Mill 13.33) pays an invoice (Mill 19.20, no branch 0.80). The report
 * takes it off where each says it was; `MOVED` is that difference, and it adds up to nothing.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };
const VALUES = ['Harbour Street', 'Mill Lane', 'Unassigned'];
const MOVED: Record<string, number> = { 'Harbour Street': 6_67, 'Mill Lane': 13_33 - 19_20, Unassigned: -80 };
const COLUMNS = ['currentCents', 'd1_30Cents', 'd31_60Cents', 'd61_90Cents', 'd90PlusCents', 'totalCents'];

describe('what is open, for a label', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('aging-labels'); });
  after(async () => { await app?.stop(); });

  test('each branch on each day is what the books hold for it', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Harrow Bakes', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: [H.location, M.location] } } });
    await c.importRows('customers', [{ name: 'Alder' }, { name: 'Birch' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const cost = String((await c.rows('chartAccounts')).find(a => a.type === 'expense')!.code), bank = c.account('1010');
    const pay = (documentId: string, amountCents: number, paymentDate: string, documentType = 'invoice', more: Row = {}) => c.run('payment.receive', {
      paymentDate, amountCents, cashAccountId: bank, allocations: [{ documentId, documentType, amountCents }], ...(documentType === 'bill' ? { vendorId: vendor } : {}), ...more });
    const vendor = await c.idOf('vendors', 'Fern');

    const one = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-01-31', [['4000', 100_01, H], ['4000', 200_00, M]]);
    const two = await c.invoice('INV-2', 'Birch', '2026-01-15', '2026-03-15', [['4000', 80_00, M], ['4000', 20_00]]);
    const pounds = await c.invoice('INV-3', 'Alder', '2026-02-01', '2026-02-15', [['4000', 33_34, H], ['4000', 66_67, M]], { currency: 'GBP', exchangeRate: 1.2345 });
    const bill = await c.bill('B-1', 'Fern', '2026-01-20', '2026-02-20', [[cost, 60_00, H], [cost, 40_01, M]]);
    await pay(one, 100_00, '2026-02-10');
    const wrong = await pay(two, 55_55, '2026-02-12');
    await pay(bill, 33_33, '2026-02-25', 'bill');
    await pay(pounds, 50_00, '2026-03-05', 'invoice', { paymentExchangeRate: 1.3, paymentRateSource: 'typed' });
    await c.run('payment.void', { paymentId: wrong.paymentId, date: '2026-03-01' });
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-1`, data: {
      number: 'CN-1', customerId: await c.idOf('customers', 'Alder'), customerName: 'Alder', invoiceId: one, date: '2026-03-10', status: 'open', currency: 'USD', amountCents: 45_00, remainingCents: 45_00 } });

    // the credit came from an invoice of two branches; part of it is used on one of Mill Lane and no branch, part is paid back
    await c.invoice('INV-4', 'Alder', '2026-03-12', '2026-04-12', [['4000', 70_00, M], ['4000', 7_77]]);
    await c.run('payment.creditapply', { kind: 'customer', creditId: `${c.id}_CN-1`, documentId: `${c.id}_INV-4`, amountCents: 20_00, date: '2026-04-05' });
    await c.run('payment.creditrefund', { kind: 'customer', creditId: `${c.id}_CN-1`, amountCents: 11_11, cashAccountId: bank, date: '2026-04-20' });

    const totals = async (side: 'ar' | 'ap', asOfDate: string, labels?: string) => {
      const { totals: figures, rows } = await c.report(`registry/${side}-aging-summary`, { asOfDate, ...(labels ? { labels } : {}) });
      for (const column of COLUMNS) assert.equal((rows as Row[]).reduce((sum, row) => sum + row.cells[column], 0), figures[column], `${side} ${asOfDate} ${labels}: the rows are the total`);
      // the documents one by one are the same report: whole, by customer (supplier), and what is late
      const one = await c.report(`registry/open-${side === 'ar' ? 'invoices' : 'bills'}`, { asOfDate, ...(labels ? { labels } : {}) });
      const openRows = one.rows as Row[], sumOf = (some: Row[], key: string) => some.reduce((sum, row) => sum + row.cells[key], 0);
      assert.equal(sumOf(openRows, 'openCents'), figures.totalCents, `${side} ${asOfDate} ${labels}: the documents are the total`);
      assert.equal(one.totals.openCents, figures.totalCents);
      const credits = openRows.filter(row => /credit/i.test(row.cells.kind));
      assert.equal(sumOf(openRows, 'lateCents'), figures.d1_30Cents + figures.d31_60Cents + figures.d61_90Cents + figures.d90PlusCents, `${side} ${asOfDate} ${labels}: what is late`);
      for (const row of (rows as Row[]).filter(r => r.id !== 'open-credits')) assert.equal(sumOf(openRows.filter(r => r.drilldown.targetId === row.drilldown.targetId && !credits.includes(r)), 'openCents'), row.cells.totalCents, `${side} ${asOfDate} ${row.cells.party}`);
      return figures as Row;
    };
    const held = async (code: string, asOfDate: string, labels: string) => {
      const { accounts } = await c.report('trial-balance', { asOfDate, labels });
      const account = (accounts as Row[]).find(a => a.code === code);
      return account ? account.debit - account.credit : 0;
    };
    const receivable = c.codeOf('Receivables'), payable = c.codeOf('Payables');
    for (const day of ['2026-01-31', '2026-02-11', '2026-02-28', '2026-03-06', '2026-03-31', '2026-04-10', '2026-06-30']) {
      for (const [side, code, sign] of [['ar', receivable, 1], ['ap', payable, -1]] as const) {
        const all = await totals(side, day), added = Object.fromEntries(COLUMNS.map(column => [column, 0]));
        for (const value of VALUES) {
          const part = await totals(side, day, `location=${value}`);
          for (const column of COLUMNS) added[column] += part[column];
          const moved = side === 'ar' && day >= '2026-04-05' ? MOVED[value] : 0;
          assert.equal(part.totalCents, moved + sign * await held(code, day, `location=${value}`), `${side} ${day} ${value}`);
        }
        assert.deepEqual(added, Object.fromEntries(COLUMNS.map(column => [column, all[column]])), `${side} ${day}: the branches and the rest are the whole`);
      }
    }
    const listed = (await c.report('registry/open-invoices', { asOfDate: '2026-04-10' })).rows as Row[];
    assert.deepEqual(listed.map(row => [row.cells.number, row.cells.kind, row.cells.date, row.cells.dueDate, row.cells.daysLate, row.cells.lateCents]).slice(0, 3), [
      ['INV-1', 'Invoice', '2026-01-10', '2026-01-31', 69, 200_01], ['INV-3', 'Invoice', '2026-02-01', '2026-02-15', 54, listed[1].cells.openCents], ['INV-2', 'Invoice', '2026-01-15', '2026-03-15', 26, 100_00]]);
    assert.deepEqual(listed.slice(-1).map(row => [row.cells.number, row.cells.kind, row.cells.dueDate, row.cells.openCents]), [['CN-1', 'Credit note', null, -25_00]]);
    const refused = await c.report('registry/ar-aging-summary', { labels: 'location' }).then(() => 'answered', (error: Error) => error.message);
    assert.match(refused, /LABEL_SYNTAX/);
  });

  test('what one settlement does not say never loses what the others said; every column adds up with money held back', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Tarn Joinery', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: [H.location, M.location] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    const receivable = c.codeOf('Receivables');
    await c.addAccount('1190', 'Retainage Receivable', 'asset', 'Receivables');
    await c.addAccount('2390', 'Customer Deposits', 'liability', 'Other');
    const customerId = await c.idOf('customers', 'Alder'), bank = c.account('1010');
    const part = async (asOfDate: string, value?: string) => (await c.report('registry/ar-aging-summary', { asOfDate, ...(value ? { labels: `location=${value}` } : {}) })).totals as Row;
    const totals = async (day: string) => Object.fromEntries(await Promise.all(VALUES.map(async value => [value, (await part(day, value)).totalCents])));
    /** a credit of one branch only, used in full on the invoice */
    const credit = async (number: string, amountCents: number, of: string, on: string, date: string) => {
      const creditId = `${c.id}_${number}`;
      await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number, customerId, customerName: 'Alder', invoiceId: of, date, status: 'open', currency: 'USD', amountCents, remainingCents: amountCents } });
      await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: on, amountCents, date });
    };

    // a credit of 70.00 and 30.00 paid back in small and odd amounts, one of them undone later: a cent by itself comes off the
    // larger branch each time, so three of them are not the same as three cents at once
    const asTheBooks = async (day: string) => {
      const inBooks = Object.fromEntries(await Promise.all(VALUES.map(async value => {
        const { accounts } = await c.report('trial-balance', { asOfDate: day, labels: `location=${value}` });
        const account = (accounts as Row[]).find(a => a.code === receivable);
        return [value, account ? account.debit - account.credit : 0];
      })));
      const shown = await totals(day);
      assert.deepEqual(shown, inBooks, day);
      return shown;
    };
    const source = await c.invoice('INV-C', 'Alder', '2025-09-01', '2025-10-01', [['4000', 70_00, H], ['4000', 30_00, M]]);
    await c.run('payment.receive', { paymentDate: '2025-09-02', amountCents: 100_00, cashAccountId: bank, allocations: [{ documentId: source, documentType: 'invoice', amountCents: 100_00 }] });
    const paidBackCredit = `${c.id}_CN-C`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: paidBackCredit, data: { number: 'CN-C', customerId, customerName: 'Alder', invoiceId: source, date: '2025-09-03', status: 'open', currency: 'USD', amountCents: 100_00, remainingCents: 100_00 } });
    const payBack = (amountCents: number, date: string) => c.run('payment.creditrefund', { kind: 'customer', creditId: paidBackCredit, amountCents, cashAccountId: bank, date });
    for (const date of ['2025-09-04', '2025-09-04', '2025-09-05']) await payBack(1, date);
    await payBack(33_34, '2025-09-06');
    for (const day of ['2025-09-03', '2025-09-05', '2025-09-07']) await asTheBooks(day);
    const undone = (await c.rows('transactions')).find(t => t.metadata?.refundOfCreditId === paidBackCredit && t.date === '2025-09-06');
    await c.run('journal.reverse', { id: undone!.id, reversalDate: '2025-09-10' });
    for (const day of ['2025-09-07', '2025-09-11']) await asTheBooks(day);
    await payBack(99_97, '2025-09-12');
    assert.deepEqual(await asTheBooks('2025-09-13'), { 'Harbour Street': 0, 'Mill Lane': 0, Unassigned: 0 });

    // Mill 70.00 and 30.00 without a branch. A credit of Mill clears Mill; 10.00 paid afterwards is of the 30.00, and says nothing
    const mill = await c.invoice('INV-0', 'Alder', '2025-11-01', '2025-12-01', [['4000', 200_00, M]]);
    await c.run('payment.receive', { paymentDate: '2025-11-02', amountCents: 200_00, cashAccountId: bank, allocations: [{ documentId: mill, documentType: 'invoice', amountCents: 200_00 }] });
    const mixed = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-02-10', [['4000', 70_00, M], ['4000', 30_00]]);
    await credit('CN-1', 70_00, mill, mixed, '2026-01-15');
    await c.run('payment.receive', { paymentDate: '2026-01-20', amountCents: 10_00, cashAccountId: bank, allocations: [{ documentId: mixed, documentType: 'invoice', amountCents: 10_00 }] });
    assert.deepEqual(await totals('2026-01-16'), { 'Harbour Street': 0, 'Mill Lane': 0, Unassigned: 30_00 });
    assert.deepEqual(await totals('2026-01-31'), { 'Harbour Street': 0, 'Mill Lane': 0, Unassigned: 20_00 });
    await c.run('payment.receive', { paymentDate: '2026-02-01', amountCents: 20_00, cashAccountId: bank, allocations: [{ documentId: mixed, documentType: 'invoice', amountCents: 20_00 }] });

    // a deposit typed on the invoice came off both branches (7.00 and 3.00) before the credit cleared the 63.00 left of Mill
    const typed = await c.invoice('INV-2', 'Alder', '2026-02-05', '2026-03-05', [['4000', 70_00, M], ['4000', 30_00, H]], { depositCents: 10_00 });
    await credit('CN-2', 63_00, mill, typed, '2026-02-10');
    assert.deepEqual(await totals('2026-02-28'), { 'Harbour Street': 27_00, 'Mill Lane': 0, Unassigned: 0 });

    // held back: 10.00 falls due on its own day, and three parts of 33.33, 33.33 and 33.34 share both days to the cent
    await c.invoice('INV-3', 'Alder', '2025-12-01', '2026-01-01', [['4000', 33_33, H], ['4000', 33_33, M], ['4000', 33_34]], { retainageCents: 10_00, metadata: { retainageDueDate: '2026-03-10' } });
    const whole = await part('2026-03-20'), added = Object.fromEntries(COLUMNS.map(column => [column, 0]));
    for (const value of VALUES) { const one = await part('2026-03-20', value); for (const column of COLUMNS) added[column] += one[column]; }
    assert.deepEqual(added, Object.fromEntries(COLUMNS.map(column => [column, whole[column]])));
    assert.ok(COLUMNS.filter(column => column !== 'totalCents' && whole[column] !== 0).length >= 2, 'it falls due on two days');
  });
});
