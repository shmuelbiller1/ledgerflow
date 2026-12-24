/**
 * What a customer still owes when an invoice, the credit used on it and the money stand at different rates (#1659, found by
 * reports-play-postgres.test.ts): the exchange difference is a gain or loss, never something still owed; and on an earlier day
 * a payment that was taken back later, and a credit that was paid back later, are what they were then. Figures by hand.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('what customers owe, at different rates', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let customerId = '';
  before(async () => {
    app = await startCompanies('party-exchange');
    c = await app.company({ name: 'Heron Prints', currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    await c.importRows('customers', [{ name: 'Fernhollow' }]);
    customerId = await c.idOf('customers', 'Fernhollow');
  });
  after(() => app?.stop());
  const row = async (asOfDate: string): Promise<Row> => (await c.report('party-balances', { asOfDate })).customerRows[0];
  const receivable = async (asOfDate: string) => (await c.trialBalance(asOfDate))['1200'] ?? 0;
  const credit = (number: string, invoiceId: string, date: string, amountCents: number, exchangeRate: number) => c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_${number}`, data: { number, customerId, customerName: 'Fernhollow', invoiceId, date, status: 'open', currency: 'EUR', exchangeRate, amountCents } });

  test('a credit used at another rate leaves nothing owed', async () => {
    // 100.00 euros at 1.10 are 110.00 dollars; 40.00 of credit at 1.20 are 48.00, and clear 44.00 of the invoice
    const invoice = await c.invoice('H-1', 'Fernhollow', '2026-03-02', '2026-04-02', [['4000', 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    await credit('K-1', invoice, '2026-03-10', 4_000, 1.2);
    assert.deepEqual([(await row('2026-03-10')).balanceCents, await receivable('2026-03-10')], [6_200, 6_200]);
    await c.run('payment.creditapply', { kind: 'customer', creditId: `${c.id}_K-1`, documentId: invoice, amountCents: 4_000, date: '2026-03-12' });
    const used = await row('2026-03-12');
    assert.deepEqual([used.totalInvoicedCents, used.totalCreditNotesCents, used.totalPaidCents, used.balanceCents], [11_000, 4_400, 0, 6_600]);
    // the other 60.00 euros are paid in full, at 1.15: 69.00 dollars in the bank, 66.00 off the invoice
    const paid = await c.run('payment.receive', { amountCents: 6_000, paymentDate: '2026-03-20', cashAccountId: c.account('1010'), customerId, entityName: 'Fernhollow', paymentExchangeRate: 1.15, allocations: [{ documentId: invoice, documentType: 'invoice', amountCents: 6_000 }] });
    assert.deepEqual([(await row('2026-03-31')).balanceCents, await receivable('2026-03-31')], [0, 0], 'it said -4.00 for good');
    assert.equal((await row('2026-03-11')).balanceCents, 6_200, 'the day before the credit was used');

    await c.run('payment.void', { paymentId: String(paid.paymentId ?? paid.data?.paymentId), date: '2026-04-05' });
    assert.equal((await row('2026-04-05')).balanceCents, 6_600);
    assert.deepEqual([(await row('2026-03-31')).balanceCents, await receivable('2026-03-31')], [0, 0], 'at the end of March it was paid');
  });

  test('a credit paid back later was still open before', async () => {
    const was = (await row('2026-05-01')).balanceCents;
    const invoice = await c.invoice('H-2', 'Fernhollow', '2026-05-02', '2026-06-02', [['4000', 5_000]], { currency: 'EUR', exchangeRate: 1.1 });
    await credit('K-2', invoice, '2026-05-03', 3_000, 1.2);
    await c.run('payment.creditrefund', { kind: 'customer', creditId: `${c.id}_K-2`, amountCents: 3_000, cashAccountId: c.account('1010'), date: '2026-05-20' });
    assert.equal((await row('2026-05-10')).balanceCents - was, 5_500 - 3_600);
    assert.equal((await row('2026-05-20')).balanceCents - was, 5_500);
    assert.deepEqual([(await row('2026-05-10')).balanceCents, (await row('2026-05-20')).balanceCents], [await receivable('2026-05-10'), await receivable('2026-05-20')]);
  });
});
