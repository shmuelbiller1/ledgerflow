/**
 * #1319 ANY-11 and the owner's choice for moved stock (23 Dec). Fern & Flint (fictional), two shops, pounds, November 2026.
 * Worked by hand:
 *   bought: 10 pots for each shop at 5.00                                  stock North 50.00, South 50.00
 *   invoice 200.00: 10 pots at 10.00 from each shop                        owed  North 100.00, South 100.00; stock 0 and 0
 *   North's 10 pots come back, credit 100.00 used on that invoice          stock North 50.00
 *   the customer pays the other 100.00: all of it is South's               owed 0 and 0; cash North 0, South 100.00
 *   invoice 200.00 (100 and 100): 100.00 paid on the 20th (50 and 50), then North's credit of 50.00 used, dated the 10th:
 *   North owes 0 and South 50.00, so the last 50.00 paid is South's        owed 0 and 0
 *   invoice 100.00 (60 North, 40 South), 50.00 paid (30 and 20), the rest written off: 30.00 and 20.00
 *   4 pots move to South: units only; after the owner chose an account, 4 more take 20.00 with them:
 *                                                                          stock North 30.00, South 20.00; between +20.00 and -20.00
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const N = { location: 'North' }, S = { location: 'South' };
const SHOPS = ['North', 'South'];

describe('each shop keeps its own part of what is left', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string, pot: string;
  /** What an account holds under each shop. */
  const held = async (code: string) => {
    const lines = (await c.rows('transactions')).flatMap(t => t.lines as Row[]).filter(l => l.accountId === c.account(code));
    return SHOPS.map(shop => lines.filter(l => l.dimensions?.location === shop).reduce((sum, l) => sum + l.amountCents, 0));
  };
  const receive = (documentId: string, amountCents: number) => c.run('payment.receive', { customerId, amountCents, paymentDate: '2026-11-20', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId, documentType: 'invoice', amountCents }] });

  before(async () => {
    app = await startCompanies('any4-remainders');
    c = await app.company({ name: 'Fern & Flint', kinds: ['multi_brand_ecommerce'], currency: 'GBP', timezone: 'Europe/London', labels: { location: { values: SHOPS, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    customerId = await c.idOf('customers', 'Acme');
    await c.importRows('items', [{ name: 'Pot', sku: 'POT', unitPriceCents: '10.00' }]);
    pot = await c.idOf('inventory', 'Pot');
    await c.addAccount('5990', 'Bad Debt Expense', 'expense', 'Expense');
    await c.addAccount('1390', 'Between shops', 'asset', 'Other');
    await c.bill('B-1', 'Claywork', '2026-11-02', '2026-11-30', [['1300', 50_00, N, { itemId: pot, quantity: 10 }], ['1300', 50_00, S, { itemId: pot, quantity: 10 }]]);
  });
  after(async () => { await app?.stop(); });

  test('after one shop\'s goods came back, the payment of the rest belongs to the other shop', { timeout: 60_000 }, async () => {
    const receivable = c.codeOf('Receivables');
    const sale = await c.invoice('I-1', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, N, { itemId: pot, quantity: 10, rateCents: 10_00 }], ['4000', 100_00, S, { itemId: pot, quantity: 10, rateCents: 10_00 }]]);
    assert.deepEqual(await held(receivable), [100_00, 100_00]);
    const creditId = `${c.id}_CN-1`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-1', customerId, customerName: 'Acme', invoiceId: sale, date: '2026-11-10', status: 'open', currency: 'GBP', amountCents: 100_00, remainingCents: 100_00, returnedGoods: [{ invoiceLineId: 'l1', itemId: pot, quantity: 10 }] } });
    await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: sale, amountCents: 100_00, date: '2026-11-11' });
    await receive(sale, 100_00);
    assert.deepEqual(await held(receivable), [0, 0]);
    assert.deepEqual(await held('1010'), [0, 100_00]);
  });

  test('a credit dated before a payment that was already posted leaves that payment as it was', { timeout: 60_000 }, async () => {
    const receivable = c.codeOf('Receivables');
    const before = await held(receivable);
    const north = await c.invoice('I-0', 'Acme', '2026-11-03', '2026-11-30', [['4000', 50_00, N]]);
    await receive(north, 50_00);
    const creditId = `${c.id}_CN-0`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-0', customerId, customerName: 'Acme', invoiceId: north, date: '2026-11-04', status: 'open', currency: 'GBP', amountCents: 50_00, remainingCents: 50_00 } });
    const sale = await c.invoice('I-3', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, N], ['4000', 100_00, S]]);
    await receive(sale, 100_00);
    await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: sale, amountCents: 50_00, date: '2026-11-10' });
    await receive(sale, 50_00);
    assert.deepEqual(await held(receivable), before);
  });

  test('a write-off and its undoing are each shop\'s own part', { timeout: 60_000 }, async () => {
    const receivable = c.codeOf('Receivables');
    const sale = await c.invoice('I-2', 'Acme', '2026-11-12', '2026-11-30', [['4000', 60_00, N], ['4000', 40_00, S]]);
    await receive(sale, 50_00);
    await c.run('invoice.writeoff', { invoiceId: sale, date: '2026-11-25' });
    assert.deepEqual([await held(receivable), await held('5990')], [[0, 0], [30_00, 20_00]]);
    await c.run('invoice.writeoffreverse', { invoiceId: sale, date: '2026-11-26' });
    assert.deepEqual([await held(receivable), await held('5990')], [[30_00, 20_00], [0, 0]]);
  });

  test('moving stock moves the units only, until the owner chooses an account for the value', { timeout: 60_000 }, async () => {
    const move = (quantity: number, date: string) => c.run('inventory.transfer', { itemId: pot, from: 'North', to: 'South', quantity, date });
    const entries = async () => (await c.rows('transactions')).filter(t => t.metadata?.type === 'stock-transfer').length;
    await move(4, '2026-11-27');
    assert.deepEqual([await held('1300'), await entries()], [[50_00, 0], 0]);
    for (const code of ['1010', '1300', '4000']) assert.equal((await c.refused('inventory.stockpolicy', { stockMovesAccountId: c.account(code) })).status, 400, `${code} cannot hold it`);
    await c.run('inventory.stockpolicy', { stockMovesAccountId: c.account('1390') });
    await move(4, '2026-11-28');
    assert.deepEqual([await held('1300'), await held('1390'), await entries()], [[30_00, 20_00], [20_00, -20_00], 1]);
    // the entry goes with the units: it is not undone alone
    const moved = (await c.rows('transactions')).find(t => t.metadata?.type === 'stock-transfer')!;
    const refusal = await c.refused('journal.reverse', { id: moved.id });
    assert.deepEqual([refusal.status, /moved stock between locations/.test(JSON.stringify(refusal.body))], [409, true], JSON.stringify(refusal.body));
    const { tb } = await c.booksAgree('2026-11-01', '2026-11-30', 'location', SHOPS, { ownBalance: true });
    assert.equal(tb['1390'], undefined, 'nothing between the shops for the company as a whole');
    await c.run('inventory.stockpolicy', { stockMovesAccountId: null });
    await move(1, '2026-11-29');
    assert.equal(await entries(), 1);
    assert.deepEqual(await c.healthProblems('2026-12-01'), []);
  });
});
