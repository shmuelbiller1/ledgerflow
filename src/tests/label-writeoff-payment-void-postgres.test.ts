/**
 * A written-off labelled invoice whose payments are all reversed keeps the reopened balance on the
 * labels those payments had cleared, and the next settlement takes it from those labels.
 *
 * North 60.00 and South 40.00: paid 27.23 (16.34 / 10.89) and 22.51 (13.51 / 9.00), leaving
 * 50.26 (30.15 / 20.11) that is written off. After both payments are voided, 49.74 is open again
 * as North 29.85 and South 19.89, with nothing in Unassigned. A final payment of 49.74 must clear
 * exactly those parts, leaving no balance on any label.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const N = { location: 'North' }, S = { location: 'South' };
const VALUES = ['North', 'South', 'Unassigned'];
const DAY = '2026-11-30';
type OpenFor = { aging: number; open: number; rows: Row[] };

describe('a written-off labelled invoice after every payment is voided', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string;

  before(async () => {
    app = await startCompanies('label-writeoff-void');
    c = await app.company({ name: 'Two Quays', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['North', 'South'] } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    customerId = await c.idOf('customers', 'Acme');
    await c.addAccount('5990', 'Bad Debt Expense', 'expense', 'Expense');
  });
  after(async () => { await app?.stop(); });

  const pay = async (invoiceId: string, amountCents: number, paymentDate: string) => {
    const paid = await c.run('payment.receive', {
      customerId, amountCents, paymentDate, paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'),
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents }],
    });
    const paymentId = String(paid.paymentId ?? paid.payment?.id ?? '');
    assert.ok(paymentId, `payment.receive names the payment: ${JSON.stringify(paid)}`);
    return paymentId;
  };

  /** The aging total and the open-invoice list for one label value, in the books' currency. */
  const openFor = async (value: string): Promise<OpenFor> => {
    const labels = `location=${value}`;
    const aging = await c.report('registry/ar-aging-summary', { asOfDate: DAY, labels });
    const listed = await c.report('registry/open-invoices', { asOfDate: DAY, labels });
    const rows = listed.rows as Row[];
    const sum = rows.reduce((total, row) => total + Number(row.cells.openCents), 0);
    assert.equal(sum, listed.totals.openCents, `${value}: the open invoices add up to their total`);
    assert.equal(listed.totals.openCents, aging.totals.totalCents, `${value}: open invoices and aging agree`);
    return { aging: Number(aging.totals.totalCents), open: Number(listed.totals.openCents), rows };
  };
  const byValue = async (): Promise<Record<string, OpenFor>> => Object.fromEntries(await Promise.all(VALUES.map(async value => [value, await openFor(value)])));
  const totalOpen = async () => {
    const { totals: figures } = await c.report('registry/ar-aging-summary', { asOfDate: DAY });
    const open = Number(figures.totalCents);
    const each: Record<string, number> = Object.fromEntries(await Promise.all(VALUES.map(async value => [value, (await openFor(value)).open])));
    assert.equal(Object.values(each).reduce((sum, cents) => sum + cents, 0), open, 'the label values add up to the whole report');
    return { open, each };
  };
  /** What the receivable account holds under one label, in the books' currency. */
  const held = async (value: string) => {
    const receivable = c.codeOf('Receivables');
    const { accounts } = await c.report('trial-balance', { asOfDate: DAY, labels: `location=${value}` });
    const account = (accounts as Row[]).find(a => a.code === receivable);
    return account ? account.debit - account.credit : 0;
  };

  test('all payments voided after a write-off leave each label with its own reopened part', { timeout: 120_000 }, async () => {
    const invoiceId = await c.invoice('I-1', 'Acme', '2026-11-05', '2026-11-30', [['4000', 60_00, N], ['4000', 40_00, S]]);
    const first = await pay(invoiceId, 27_23, '2026-11-10');
    const second = await pay(invoiceId, 22_51, '2026-11-12');
    assert.deepEqual(await totalOpen(), { open: 50_26, each: { North: 30_15, South: 20_11, Unassigned: 0 } }, 'after both payments');

    await c.run('invoice.writeoff', { invoiceId, date: '2026-11-20', badDebtAccountId: c.account('5990') });
    assert.deepEqual(await totalOpen(), { open: 0, each: { North: 0, South: 0, Unassigned: 0 } }, 'after the write-off');

    await c.run('payment.void', { paymentId: first, date: '2026-11-25' });
    assert.deepEqual(await totalOpen(), { open: 27_23, each: { North: 16_34, South: 10_89, Unassigned: 0 } }, 'after the first payment is voided');

    await c.run('payment.void', { paymentId: second, date: '2026-11-26' });
    assert.deepEqual(await totalOpen(), { open: 49_74, each: { North: 29_85, South: 19_89, Unassigned: 0 } }, 'after every payment is voided');
    assert.deepEqual([await held('North'), await held('South'), await held('Unassigned')], [29_85, 19_89, 0], 'the receivable holds the reopened parts');
    const detail = await byValue();
    assert.deepEqual(detail.North.rows.map(row => [row.cells.number, row.cells.openCents]), [['I-1', 29_85]]);
    assert.deepEqual(detail.South.rows.map(row => [row.cells.number, row.cells.openCents]), [['I-1', 19_89]]);
    assert.deepEqual(detail.Unassigned.rows, []);

    await pay(invoiceId, 49_74, '2026-11-27');
    assert.deepEqual(await totalOpen(), { open: 0, each: { North: 0, South: 0, Unassigned: 0 } }, 'after the reopened balance is paid');
    assert.deepEqual([await held('North'), await held('South'), await held('Unassigned')], [0, 0, 0], 'the next payment clears each reopened label in the books');
  });
});
