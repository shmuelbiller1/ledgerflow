/**
 * F-12: a written-off invoice is a state of its own. Paid and written-off parts stay apart, the
 * open amount is cleared, reports split paid/open/written off, and the assistant says written off
 * (on its date), never plain paid.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveInvoiceStatus, invoicePaidCents, invoiceWrittenOffCents, isInvoiceWrittenOff } from '../areas/sales/domain/invoiceState';
import { calculateAmountDue, openAmountCents } from '../lib/documentMath';
import { computePartyAging } from '../lib/aging';
import { computeCustomerBalanceSummary } from '../server/reports/partyReports';
import { wordCodeAnswer } from '../server/services/assistantRouter';
import { makeCustomer, makeInvoice, makePayment } from './fixtures';
import enStates from '../locales/en/states.json';
import heStates from '../locales/he/states.json';
import esStates from '../locales/es/states.json';
import enPublic from '../locales/en/public-pages.json';
import hePublic from '../locales/he/public-pages.json';
import esPublic from '../locales/es/public-pages.json';
import enSales from '../locales/en/sales.json';
import heSales from '../locales/he/sales.json';
import esSales from '../locales/es/sales.json';

describe('F-12 written-off status', () => {
  test('new write-off keeps paid and written-off parts apart; open amount is zero', () => {
    const inv = makeInvoice({ amountCents: 10000, amountPaidCents: 3000, writtenOffCents: 7000, status: 'written_off', writtenOffAt: '2026-06-20' });
    assert.equal(effectiveInvoiceStatus(inv), 'written_off');
    assert.equal(isInvoiceWrittenOff(inv), true);
    assert.equal(invoicePaidCents(inv), 3000);
    assert.equal(invoiceWrittenOffCents(inv), 7000);
    assert.equal(invoicePaidCents(inv) + invoiceWrittenOffCents(inv), 10000);
    assert.equal(openAmountCents(inv), 0);
    assert.equal(calculateAmountDue(inv), 0);
  });

  test('a row written off before F-12 (status paid) reads as written off and never as paid in full', () => {
    const legacy = makeInvoice({ amountCents: 10000, amountPaidCents: 10000, writtenOffCents: 7000, status: 'paid', writtenOffAt: '2026-01-15' });
    assert.equal(effectiveInvoiceStatus(legacy), 'written_off');
    assert.equal(isInvoiceWrittenOff(legacy), true);
    assert.equal(invoicePaidCents(legacy), 3000, 'the old row held both parts in amountPaidCents');
    assert.equal(invoiceWrittenOffCents(legacy), 7000);
    assert.equal(calculateAmountDue(legacy), 0);
  });

  test('unpaid, part paid, paid and written off stay four different states', () => {
    const base = { amountCents: 10000 };
    const unpaid = makeInvoice({ ...base, amountPaidCents: 0, status: 'sent' });
    const part = makeInvoice({ ...base, amountPaidCents: 3000, status: 'partially_paid' });
    const paid = makeInvoice({ ...base, amountPaidCents: 10000, status: 'paid' });
    const written = makeInvoice({ ...base, amountPaidCents: 3000, writtenOffCents: 7000, status: 'written_off' });
    assert.deepEqual([unpaid, part, paid, written].map(effectiveInvoiceStatus), ['sent', 'partially_paid', 'paid', 'written_off']);
    assert.deepEqual([unpaid, part, paid, written].map(invoicePaidCents), [0, 3000, 10000, 3000]);
    assert.deepEqual([unpaid, part, paid, written].map(calculateAmountDue), [10000, 7000, 0, 0]);
  });

  test('AR ageing splits paid, open and written off; a write-off is counted from its date', () => {
    const customer = makeCustomer({ id: 'c1', name: 'Acme' });
    const invoices = [
      makeInvoice({ id: 'i1', customerId: 'c1', amountCents: 10000, amountPaidCents: 3000, writtenOffCents: 7000, writtenOffAt: '2026-06-20', status: 'written_off', date: '2026-01-01', dueDate: '2026-02-01' }),
      makeInvoice({ id: 'i2', customerId: 'c1', amountCents: 5000, amountPaidCents: 5000, writtenOffCents: 5000, writtenOffAt: '2026-02-10', status: 'paid', date: '2026-01-01', dueDate: '2026-02-01' }),
      makeInvoice({ id: 'i3', customerId: 'c1', amountCents: 20000, amountPaidCents: 4000, status: 'partially_paid', date: '2026-05-01', dueDate: '2026-06-01' }),
      makeInvoice({ id: 'i4', customerId: 'c1', amountCents: 8000, amountPaidCents: 8000, status: 'paid', date: '2026-05-01', dueDate: '2026-06-01' }),
    ];
    const [row] = computePartyAging([customer], invoices, 'customer', '2026-06-30', 'USD');
    assert.equal(row.total, 16000, 'only the open invoice is owed');
    assert.deepEqual(row.buckets, { current: 0, d1_30: 16000, d31_60: 0, d61_90: 0, d90plus: 0 });
    assert.equal(row.paidCents, 15000, 'paid parts stay apart from open and written off');
    assert.equal(row.writtenOffCents, 12000, 'new and old write-offs both count');

    // before the write-off day, the invoice is still open and not yet written off
    const events = [
      { documentId: 'i1', documentType: 'invoice' as const, date: '2026-05-01', amountCents: 3000, kind: 'payment' },
      { documentId: 'i1', documentType: 'invoice' as const, date: '2026-06-20', amountCents: 7000, kind: 'write_off' },
    ];
    const [early] = computePartyAging([customer], [invoices[0]], 'customer', '2026-06-10', 'USD', events);
    assert.equal(early.total, 7000);
    assert.equal(early.writtenOffCents, 0);
    const [late] = computePartyAging([customer], [invoices[0]], 'customer', '2026-06-30', 'USD', events);
    assert.equal(late.total, 0);
    assert.equal(late.writtenOffCents, 7000);
    assert.equal(late.paidCents, 3000);
  });

  test('customer balance shows paid, open and written off apart, on the report date', () => {
    const customer = makeCustomer({ id: 'c1', name: 'Acme' });
    const invoices = [
      makeInvoice({ id: 'i1', customerId: 'c1', amountCents: 10000, amountPaidCents: 3000, writtenOffCents: 7000, writtenOffAt: '2026-06-15', status: 'written_off', date: '2026-05-01' }),
      makeInvoice({ id: 'i2', customerId: 'c1', amountCents: 5000, status: 'sent', date: '2026-05-02' }),
    ];
    const payments = [makePayment({ id: 'p1', contactId: 'c1', amountCents: 3000, direction: 'received', status: 'posted', date: '2026-05-10' })];
    const [row] = computeCustomerBalanceSummary([customer], invoices, payments, [], 'USD', '2026-06-30');
    assert.equal(row.totalInvoicedCents, 15000);
    assert.equal(row.totalPaidCents, 3000);
    assert.equal(row.totalWrittenOffCents, 7000);
    assert.equal(row.balanceCents, 5000, 'the written-off invoice is no longer owed');
    assert.equal(row.openInvoicesCount, 1);

    const [before] = computeCustomerBalanceSummary([customer], invoices, payments, [], 'USD', '2026-06-10');
    assert.equal(before.totalWrittenOffCents, 0, 'the write-off had not happened yet');
    assert.equal(before.balanceCents, 12000);
    assert.equal(before.openInvoicesCount, 2);
  });

  test('the assistant words a written-off invoice as written off on its date', () => {
    const record = { id: 'i1', number: 'INV-9', status: 'paid', writtenOffCents: 7000, writtenOffAt: '2026-06-20', dueDate: '2026-06-01' };
    const route = { tool: 'search_records', args: { text: 'INV-9', collections: ['invoices'] }, template: 'records' };
    const answer = wordCodeAnswer(route as never, { matches: [{ record }] }, 'USD');
    assert.match(answer || '', /status written off/);
    assert.match(answer || '', /written off 2026-06-20/);
    assert.doesNotMatch(answer || '', /status paid/);
    const verdict = wordCodeAnswer({ ...route, asksPaid: true } as never, { matches: [{ record }] }, 'USD');
    assert.equal(verdict, null, 'no yes/no paid verdict for a written-off invoice');
  });

  test('English, Hebrew and Spanish wording exists for written off', () => {
    assert.equal(enStates.written_off, 'written off');
    assert.equal(heStates.written_off, 'נמחק כחוב אבוד');
    assert.equal(esStates.written_off, 'dada de baja');
    assert.equal(enPublic['publicInvoicePage.writtenOff'], 'Written off');
    assert.equal(hePublic['publicInvoicePage.writtenOff'], 'נמחק כחוב אבוד');
    assert.equal(esPublic['publicInvoicePage.writtenOff'], 'Dada de baja');
    for (const rows of [enSales, heSales, esSales]) {
      assert.ok(rows['writeOffModal.writeOffDate']);
      assert.ok(rows['invoiceRecordPage.writtenOff']);
      assert.ok(rows['invoiceRecordPage.writtenOffOn']);
      assert.ok(rows['invoiceRecordPage.writeOffReason']);
      assert.ok(rows['invoiceRecordPage.writeOffAccount']);
    }
  });
});
