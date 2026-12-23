/**
 * #1319 ANY-4 (review of #1601): books that posted an invoice on the account for money kept back, before the default was
 * put right, must still be settled there. Worked by hand, whole euros:
 *   old invoice 500 on 1225 (kept back), new invoice 300 on 1210 (receivable); one payment of 800 clears both;
 *   old invoice 200 on 1225: 50 credited, 30 of the credit paid back and 20 used, 90 paid, 90 written off: 200 - 20 - 90 - 90 = 0;
 *   an advance of 100 used on an old invoice of 100. Every receivable ends at 0.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('what settles a document goes where its own entry put it', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string;
  /** Choose the receivable as the owner would in Settings; '' for none. */
  const receivable = (code: string) => app.db.collection('workspaces').doc(c.id).update({ defaultAccountMappings: code ? { ar: c.account(code) } : {} });
  const invoiced = async (code: string, number: string, amount: number) => {
    await receivable(code);
    const id = await c.invoice(number, 'Acme', '2026-09-01', '2026-09-30', [['4000', amount]]);
    await receivable('');
    return id;
  };
  const owed = async () => { const tb = await c.trialBalance('2026-09-30'); return [tb['1210'] || 0, tb['1225'] || 0]; };
  const pay = (amountCents: number, allocations: Array<[string, number]>) => c.run('payment.receive', {
    customerId, amountCents, paymentDate: '2026-09-10', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: allocations.map(([documentId, cents]) => ({ documentId, documentType: 'invoice', amountCents: cents })),
  });
  before(async () => {
    app = await startCompanies('any4-settled');
    c = await app.company({ name: 'Slate & Sparrow', kinds: ['construction'], currency: 'EUR', timezone: 'Europe/Vienna', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    customerId = await c.idOf('customers', 'Acme');
  });
  after(async () => { await app?.stop(); });

  test('one payment for an old and a new invoice clears each on its own account', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-1', 500_00), now = await invoiced('', 'I-2', 300_00);
    assert.deepEqual(await owed(), [300_00, 500_00]);
    await pay(800_00, [[now, 300_00], [old, 500_00]]);
    assert.deepEqual(await owed(), [0, 0]);
  });

  test('a credit, its refund, a payment and a write-off of an old invoice stay on its account', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-3', 200_00);
    const creditId = `${c.id}_CN-1`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-1', customerId, customerName: 'Acme', invoiceId: old, date: '2026-09-05', status: 'open', currency: 'EUR', amountCents: 50_00, remainingCents: 50_00 } });
    assert.deepEqual(await owed(), [0, 150_00]);
    await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 30_00, cashAccountId: c.account('1010'), date: '2026-09-06' });
    assert.deepEqual(await owed(), [0, 180_00]);
    await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: old, amountCents: 20_00, date: '2026-09-07' });
    await pay(90_00, [[old, 90_00]]);
    await c.addAccount('5990', 'Bad Debt Expense', 'expense', 'Expense');
    await c.run('invoice.writeoff', { invoiceId: old, date: '2026-09-12' });
    assert.deepEqual(await owed(), [0, 0]);
  });

  test('an advance used on an old invoice clears it there', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-4', 100_00);
    const paid = await pay(100_00, []);
    const paymentId = String(paid.paymentId ?? paid.id);
    await c.run('payment.apply', { paymentId, date: '2026-09-15', allocations: [{ documentId: old, documentType: 'invoice', amountCents: 100_00 }] });
    assert.deepEqual(await owed(), [0, 0]);
  });
});
