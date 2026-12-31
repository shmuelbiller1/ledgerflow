/** Customer balances of a period from the documents and what the server knows about their settlements (#1659). Figures by hand. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partyPeriodSummary, type PartyPeriodInput } from '../lib/partyPeriodSummary';
import { settlementsMatter } from '../lib/partySettlements';

// 100.00 euros at 1.10 = 110.00 dollars; 40.00 of credit at 1.20 = 48.00, clears 44.00; 60.00 paid at 1.15 = 69.00, clears 66.00
const books = {
  customers: [{ id: 'fern', name: 'Fernhollow' }], vendors: [], bills: [], vendorCredits: [], baseCurrency: 'USD',
  invoices: [{ id: 'h1', customerId: 'fern', status: 'paid', date: '2026-03-02', currency: 'EUR', exchangeRate: 1.1, amountCents: 10_000 }],
  creditNotes: [{ id: 'k1', customerId: 'fern', status: 'applied', date: '2026-03-10', currency: 'EUR', exchangeRate: 1.2, amountCents: 4_000 }],
  payments: [{ id: 'p1', contactId: 'fern', direction: 'received', status: 'void', voidDate: '2026-04-05', date: '2026-03-20', currency: 'EUR', exchangeRate: 1.15, amountCents: 6_000 }],
  settled: {
    credits: [{ sourceId: 'k1', date: '2026-03-12', difference: -400 }],
    payments: [{ sourceId: 'p1', date: '2026-03-20', cents: 6_000, cleared: 6_600 }],
    refunds: [],
  },
} as unknown as PartyPeriodInput;
const of = (startDate: string, endDate: string, more = {}) => {
  const [{ openingCents, invoicedCents, creditedCents, paidCents, closingCents }] = partyPeriodSummary('customer', { ...books, ...more }, { startDate, endDate });
  return [openingCents, invoicedCents, creditedCents, paidCents, closingCents];
};

test('exchange differences are not owed, and each settlement counts on its own day', () => {
  assert.deepEqual(of('2026-03-01', '2026-03-31'), [0, 11_000, 4_400, 6_600, 0]);
  assert.deepEqual(of('2026-03-11', '2026-03-12'), [6_200, 0, -400, 0, 6_600], 'the credit is used: 48.00 took off 44.00');
  assert.deepEqual(of('2026-04-01', '2026-04-30'), [0, 0, 0, -6_600, 6_600], 'the payment is taken back in April');
});

test('a credit paid back counts until that day', () => {
  const refunded = { payments: [], creditNotes: [{ ...books.creditNotes[0], refundedCents: 4_000 }], settled: { credits: [], payments: [], refunds: [{ sourceId: 'k1', date: '2026-03-25', cents: 4_000, taken: 4_800 }] } };
  assert.deepEqual(of('2026-03-20', '2026-03-24', refunded), [6_200, 0, 0, 0, 6_200]);
  assert.deepEqual(of('2026-03-20', '2026-03-25', refunded), [6_200, 0, -4_800, 0, 11_000]);
  // a refund without a record of its own: from the first day
  assert.deepEqual(of('2026-03-20', '2026-03-24', { ...refunded, settled: undefined }), [11_000, 0, 0, 0, 11_000]);
});

test('the server is asked only when settlements can matter', () => {
  assert.equal(settlementsMatter([{ currency: 'USD' }, {}], 'USD'), false);
  assert.equal(settlementsMatter([{ currency: 'USD', refundedCents: 1 }], 'USD'), true);
  assert.equal(settlementsMatter([{ currency: 'EUR' }], 'USD'), true);
});
