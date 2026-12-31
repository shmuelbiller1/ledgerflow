/**
 * AI #3 duplicate detection against real PostgreSQL: two concurrent creates with the same invoice number are
 * both saved, because a repeated invoice number is an advisory warning, never a refusal.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

const skip = process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set';

describe('duplicate invoice number race (PostgreSQL)', { skip }, () => {
  let app: Companies, c: Company, customerId: string, salesId: string;
  before(async () => {
    app = await startCompanies('duplicate-race');
    c = await app.company({ name: 'Duplicate Race Co', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Race Customer' }]);
    customerId = await c.idOf('customers', 'Race Customer');
    await c.addAccount('4999', 'Race Sales', 'income', 'Revenue');
    salesId = c.account('4999');
  });
  after(() => app?.stop());

  test('two concurrent duplicate invoice creates both save with a warning', { timeout: 60_000 }, async () => {
    const invoice = (docId: string) => ({
      invoice: {
        id: docId,
        number: 'INV-RACE-1',
        customerId,
        customerName: 'Race Customer',
        date: '2026-04-10',
        dueDate: '2026-05-10',
        status: 'sent',
        currency: 'USD',
        amountCents: 10000,
        taxAmountCents: 0,
        items: [{ description: 'Race work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: salesId }],
      },
    });
    const [first, second] = await Promise.all([
      c.refused('invoice.create', invoice(`${c.id}_race-one`)),
      c.refused('invoice.create', invoice(`${c.id}_race-two`)),
    ]);
    assert.deepEqual([first.status, second.status], [200, 200], JSON.stringify([first.body, second.body]));

    const invoices = (await c.rows('invoices')).filter(row => row.number === 'INV-RACE-1');
    assert.equal(invoices.length, 2, 'both invoices are saved, with the repeat only warned about');
    const postings = (await c.rows('transactions')).filter(row =>
      invoices.some(inv => row.metadata?.invoiceId === inv.id)
      && row.metadata?.type === 'invoice-accrual'
      && row.metadata?.isReversal !== true
      && row.status !== 'void');
    assert.equal(postings.length, 2, 'both postings exist');
  });
});
