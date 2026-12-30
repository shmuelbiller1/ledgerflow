/** One aging rule for the screens and the API (L-159). */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { agingBucket, computePartyAging, daysOverdue, openDocuments, outstandingAsOfCents, outstandingBaseCents, partyStats } from '../lib/aging';
import { makeBill, makeCustomer, makeInvoice, makePayment } from './fixtures';

const today = '2026-06-30';

describe('aging', () => {
  test('days past the due date, the document date when there is none', () => {
    assert.equal(daysOverdue({ date: '2026-05-01', dueDate: '2026-06-30' }, today), 0);
    assert.equal(daysOverdue({ date: '2026-05-01', dueDate: '2026-06-29' }, today), 1);
    assert.equal(daysOverdue({ date: '2026-03-01' }, today), 121);
    assert.equal(daysOverdue({ dueDate: '2026-07-15' }, today), -15);
    assert.equal(daysOverdue({}, today), 0);
    assert.equal(daysOverdue({ dueDate: '2024-02-28' }, '2024-03-01'), 2);   // leap year
    assert.equal(daysOverdue({ dueDate: '2025-12-31' }, '2026-01-01'), 1);
  });

  test('buckets', () => {
    assert.deepEqual([-5, 0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket),
      ['current', 'current', 'd1_30', 'd1_30', 'd31_60', 'd31_60', 'd61_90', 'd61_90', 'd90plus']);
  });

  test('a rate corrected after a part was paid leaves open what the books hold: the paid part stays at the rate of its day', () => {
    // 1,000.00 euros at 1.10, 400.00 of them paid (440.00 dollars); then the rate is corrected to 1.20
    const bill = makeBill({ id: 'b1', vendorId: 'v1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 100000, amountPaidCents: 40000, settledByRecordsCents: 40000, currency: 'EUR', exchangeRate: 1.2, status: 'partially_paid' });
    const paid = { documentId: 'b1', documentType: 'bill' as const, date: '2026-05-10', amountCents: 44000, documentCents: 40000 };
    assert.equal(outstandingAsOfCents(bill, [paid], today, 'USD'), 76000);
    // and a part no event knows is still counted as settled
    assert.equal(outstandingAsOfCents({ ...bill, amountPaidCents: 50000, settledByRecordsCents: 50000, updatedAt: '2026-05-20' } as typeof bill, [paid], today, 'USD'), 64000);
  });

  test('an invoice in the books own currency that still carries an old rate stays settled', () => {
    const invoice = makeInvoice({ id: 'i9', customerId: 'c1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 100000, amountPaidCents: 100000, settledByRecordsCents: 100000, currency: 'USD', exchangeRate: 3.65, status: 'paid' });
    assert.equal(outstandingAsOfCents(invoice, [{ documentId: 'i9', documentType: 'invoice', date: '2026-05-10', amountCents: 100000, documentCents: 100000 }], today, 'USD'), 0);
  });

  test('a part marked paid on the invoice itself is taken off once, also where a row was made for it later', () => {
    const invoice = makeInvoice({ id: 'i8', customerId: 'c1', date: '2026-05-01', dueDate: '2026-05-31', paymentDate: '2026-05-10', amountCents: 100000, amountPaidCents: 40000, settledByRecordsCents: 0, currency: 'USD', status: 'partially_paid' });
    const made = { documentId: 'i8', documentType: 'invoice' as const, date: '2026-05-01', amountCents: 40000, documentCents: 40000, kind: 'manual' };
    assert.equal(outstandingAsOfCents(invoice, [made], today, 'USD'), 60000);
    assert.equal(outstandingAsOfCents(invoice, [], today, 'USD'), 60000);
    // re-dated to June after it was paid in May: on the days between the books hold the payment and not the invoice
    const later = { ...invoice, date: '2026-06-01' };
    for (const rows of [[made], []]) assert.equal(outstandingAsOfCents(later, rows, '2026-05-31', 'USD'), -40000);
    assert.equal(outstandingAsOfCents(later, [made], '2026-05-09', 'USD'), 0);
    assert.equal(outstandingAsOfCents(later, [made], '2026-06-01', 'USD'), 60000);
    // voided in June: at the end of May the part was paid, and only the row still says so
    const voided = { ...invoice, status: 'void' } as typeof invoice;
    assert.equal(outstandingAsOfCents(voided, [made], '2026-05-31', 'USD', new Map([['i8', '2026-06-10']])), 60000);
    assert.equal(outstandingAsOfCents(voided, [made], '2026-06-10', 'USD', new Map([['i8', '2026-06-10']])), 0);
  });

  test('an earlier day on which an invoice had been paid twice says what was paid too much, as the books do', () => {
    // 1,000.00 of 1 May, due 31 May. Paid by mistake on 10 June and taken back on 25 June; the right 400.00 is of 5 June.
    const invoice = makeInvoice({ id: 'i1', customerId: 'c1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 100000, amountPaidCents: 40000, settledByRecordsCents: 40000, currency: 'USD', status: 'partially_paid' });
    const other = makeInvoice({ id: 'i2', customerId: 'c1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 90000, currency: 'USD', status: 'sent' });
    const event = (date: string, amountCents: number, kind = 'payment') => ({ documentId: 'i1', documentType: 'invoice' as const, date, amountCents, kind });
    const events = [event('2026-06-10', 100000), event('2026-06-25', -100000, 'reversal'), event('2026-06-05', 40000)];
    const customers = [makeCustomer({ id: 'c1', name: 'Fernhollow' })];
    const on = (day: string, documents = [invoice, other]) => computePartyAging(customers, documents, 'customer', day, 'USD', events)[0];
    assert.equal(on('2026-06-09').total, 60000 + 90000);
    assert.deepEqual([on('2026-06-10').total, on('2026-06-10').buckets.current, on('2026-06-10').buckets.d1_30], [50000, -40000, 90000], 'what was paid too much is not overdue');
    assert.equal(on('2026-06-10', [invoice]).total, -40000, 'also when nothing else is open');
    assert.equal(on('2026-06-25').total, 60000 + 90000);
    assert.deepEqual(openDocuments(customers, [invoice, other], 'customer', '2026-06-10', 'USD', events).map(d => [d.id, d.daysOverdue, d.openBaseCents]), [['i2', 10, 90000], ['i1', 0, -40000]]);
    // a cent of rounding between the counters and what was cleared is not an overpayment
    assert.deepEqual(computePartyAging(customers, [invoice], 'customer', today, 'USD', [event('2026-06-05', 100001)]), []);
  });

  test('what is still owed: after payments and deposit, in the base currency; closed documents owe nothing', () => {
    assert.equal(outstandingBaseCents(makeInvoice({ amountCents: 100000, amountPaidCents: 30000, status: 'sent' }), 'customer', 'USD'), 70000);
    assert.equal(outstandingBaseCents(makeInvoice({ amountCents: 100000, depositCents: 20000, status: 'sent' }), 'customer', 'USD'), 80000);
    assert.equal(outstandingBaseCents(makeInvoice({ amountCents: 10000, exchangeRate: 1.1, currency: 'EUR', status: 'sent' }), 'customer', 'USD'), 11000);
    for (const status of ['paid', 'void', 'draft'] as const) {
      assert.equal(outstandingBaseCents(makeInvoice({ amountCents: 5000, status }), 'customer', 'USD'), 0, status);
    }
  });

  test('rows per customer, by due date; customers who owe nothing are left out', () => {
    const customers = [makeCustomer({ id: 'a', name: 'Acme' }), makeCustomer({ id: 'b', name: 'Bob' }), makeCustomer({ id: 'z', name: 'Zed' })];
    const invoices = [
      makeInvoice({ id: 'i1', customerId: 'a', amountCents: 50000, date: '2026-06-01', dueDate: '2026-07-01', status: 'sent' }),   // not due
      makeInvoice({ id: 'i2', customerId: 'a', amountCents: 20000, amountPaidCents: 5000, date: '2026-04-01', dueDate: '2026-05-01', status: 'partially_paid' }), // 60 days
      makeInvoice({ id: 'i3', customerId: 'b', amountCents: 10000, exchangeRate: 1.1, currency: 'EUR', date: '2026-01-01', dueDate: '2026-01-31', status: 'overdue' }), // 150 days
      makeInvoice({ id: 'i4', customerId: 'z', amountCents: 9999, status: 'paid' }),
    ];
    const rows = computePartyAging(customers, invoices, 'customer', today, 'USD');
    assert.deepEqual(rows, [
      { partyId: 'a', partyName: 'Acme', buckets: { current: 50000, d1_30: 0, d31_60: 15000, d61_90: 0, d90plus: 0 }, total: 65000, paidCents: 5000, writtenOffCents: 0 },
      { partyId: 'b', partyName: 'Bob', buckets: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 11000 }, total: 11000, paidCents: 0, writtenOffCents: 0 },
    ]);
  });

  test('vendors and bills work the same way', () => {
    const rows = computePartyAging([{ id: 'v', name: 'Power Co' }], [makeBill({ vendorId: 'v', amountCents: 30000, dueDate: '2026-06-15', status: 'approved' })], 'vendor', today, 'USD');
    assert.deepEqual(rows[0].buckets, { current: 0, d1_30: 30000, d31_60: 0, d61_90: 0, d90plus: 0 });
  });

  test('party page cards: still owed, overdue, lifetime and payments in the base currency', () => {
    const invoices = [
      makeInvoice({ amountCents: 50000, depositCents: 10000, dueDate: '2026-07-10', status: 'sent' }),                  // owes 400, not due
      makeInvoice({ amountCents: 10000, exchangeRate: 1.1, currency: 'EUR', dueDate: '2026-06-01', status: 'overdue' }), // owes 110, overdue
      makeInvoice({ amountCents: 20000, amountPaidCents: 20000, status: 'paid' }),
      makeInvoice({ amountCents: 77700, status: 'cancelled' }),
      makeInvoice({ amountCents: 88800, status: 'draft' }),
    ];
    const payments = [
      makePayment({ direction: 'received', status: 'posted', amountCents: 20000 }),
      makePayment({ direction: 'received', status: 'posted', amountCents: 10000, exchangeRate: 1.1 }),
      makePayment({ direction: 'received', status: 'void', amountCents: 99900 }),
      makePayment({ direction: 'made', status: 'posted', amountCents: 5000 }),
    ];
    assert.deepEqual(partyStats(invoices, payments, 'customer', today, 'USD'), { outstandingCents: 51000, overdueCents: 11000, lifetimeCents: 81000, paymentsCents: 31000 });
  });
});
