/**
 * AI #3 duplicate detection against real PostgreSQL: two concurrent creates with the same invoice number race
 * through preparation and the commit-time re-check. Exactly one invoice and one live posting survive.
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

  test('two concurrent duplicate invoice creates leave one record and one posting', { timeout: 60_000 }, async () => {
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
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], JSON.stringify([first.body, second.body]));
    const refused = first.status === 409 ? first : second;
    assert.equal(refused.body.code, 'DUPLICATE_RECORD');

    const invoices = (await c.rows('invoices')).filter(row => row.number === 'INV-RACE-1');
    assert.equal(invoices.length, 1, 'exactly one invoice record was saved');
    const postings = (await c.rows('transactions')).filter(row =>
      row.metadata?.invoiceId === invoices[0].id
      && row.metadata?.type === 'invoice-accrual'
      && row.metadata?.isReversal !== true
      && row.status !== 'void');
    assert.equal(postings.length, 1, 'exactly one live invoice posting exists');
  });
});
