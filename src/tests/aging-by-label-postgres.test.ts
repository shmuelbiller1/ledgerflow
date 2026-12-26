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
    const refused = await c.report('registry/ar-aging-summary', { labels: 'location' }).then(() => 'answered', (error: Error) => error.message);
    assert.match(refused, /LABEL_SYNTAX/);
  });
});
