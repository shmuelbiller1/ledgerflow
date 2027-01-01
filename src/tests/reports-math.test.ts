import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import {
  computeStatement,
  computeCustomerBalanceSummary,
  computeVendorBalanceSummary,
  computeTransactionsByCustomer,
  computeTransactionsByVendor
} from '../server/reports/computeReports.js';
import { taxTotals } from './helpers/taxTotals';
import type { Customer, Vendor, Invoice, Bill, Payment, CreditNote, VendorCredit } from '../types';
import {
  makeCustomer,
  makeVendor,
  makeInvoice,
  makeBill,
  makePayment,
  makeCreditNote,
  makeVendorCredit
} from './fixtures';

describe('Financial Report Math & Business Rules', () => {
  const mockCustomers: Customer[] = [
    makeCustomer({ id: 'cust-1', name: 'Acme Corp', email: 'acme@example.com', phone: '555-0101' }),
    makeCustomer({ id: 'cust-2', name: 'Beta LLC', email: 'beta@example.com', phone: '555-0102' })
  ];

  const mockVendors: Vendor[] = [
    makeVendor({ id: 'vend-1', name: 'Supplier One', email: 'sup1@example.com', phone: '555-0201' }),
    makeVendor({ id: 'vend-2', name: 'Supplier Two', email: 'sup2@example.com', phone: '555-0202' })
  ];

  it('computes Customer Balance Summary with issued invoices, payments, credit notes, and currency conversion', () => {
    const invoices: Invoice[] = [
      makeInvoice({ id: 'inv-1', customerId: 'cust-1', amountCents: 10000, status: 'sent', date: '2026-03-01' }),
      makeInvoice({ id: 'inv-2', customerId: 'cust-1', amountCents: 5000, status: 'draft', date: '2026-03-02' }), // Draft ignored
      makeInvoice({ id: 'inv-3', customerId: 'cust-1', amountCents: 10000, exchangeRate: 1.5, status: 'sent', date: '2026-03-03' }), // 15000 base
      makeInvoice({ id: 'inv-4', customerId: 'cust-2', amountCents: 20000, status: 'approved', date: '2026-03-04' })
    ];

    const payments: Payment[] = [
      makePayment({ id: 'pay-1', contactId: 'cust-1', amountCents: 8000, direction: 'received', status: 'posted', date: '2026-03-05' }),
      makePayment({ id: 'pay-2', contactId: 'cust-2', amountCents: 30000, direction: 'received', status: 'posted', date: '2026-03-06' }) // Overpayment -> credit balance
    ];

    const creditNotes: CreditNote[] = [
      makeCreditNote({ id: 'cn-1', customerId: 'cust-1', amountCents: 2000, status: 'open', date: '2026-03-07' })
    ];

    const summary = computeCustomerBalanceSummary(mockCustomers, invoices, payments, creditNotes, 'USD');

    const cust1 = summary.find(r => r.customerId === 'cust-1');
    assert.ok(cust1);
    // Invoiced = 10000 + 15000 = 25000
    assert.equal(cust1?.totalInvoicedCents, 25000);
    // Credit notes = 2000
    assert.equal(cust1?.totalCreditNotesCents, 2000);
    // Paid = 8000
    assert.equal(cust1?.totalPaidCents, 8000);
    // Balance = 25000 - 2000 - 8000 = 15000
    assert.equal(cust1?.balanceCents, 15000);

    const cust2 = summary.find(r => r.customerId === 'cust-2');
    assert.ok(cust2);
    // Invoiced = 20000, Paid = 30000 -> negative balance (credit) = -10000
    assert.equal(cust2?.balanceCents, -10000);
  });

  it('includes unpaid invoices from prior years in the customer balance summary as-of date', () => {
    const invoices: Invoice[] = [
      makeInvoice({ id: 'inv-old', customerId: 'cust-1', amountCents: 50000, status: 'sent', date: '2025-06-15' }),
      makeInvoice({ id: 'inv-new', customerId: 'cust-1', amountCents: 20000, status: 'sent', date: '2026-03-01' })
    ];

    // Compute balance as of 2026-03-31 - should include the 2025 unpaid invoice
    const summary = computeCustomerBalanceSummary(mockCustomers, invoices, [], [], 'USD', '2026-03-31');
    const cust1 = summary.find(r => r.customerId === 'cust-1');
    assert.ok(cust1);
    assert.equal(cust1?.totalInvoicedCents, 70000);
    assert.equal(cust1?.balanceCents, 70000);
  });


  it('counts an invoice write-off only from its writtenOffAt date', () => {
    const written = makeInvoice({
      id: 'inv-wo', customerId: 'cust-1', amountCents: 10000, status: 'paid', amountPaidCents: 5000,
      writtenOffCents: 5000, writtenOffBaseCents: 5000, writtenOffAt: '2026-03-15', date: '2026-03-01',
    });
    const before = computeCustomerBalanceSummary([mockCustomers[0]], [written], [], [], 'USD', '2026-03-14')[0];
    assert.equal(before.balanceCents, 10000, 'before the write-off date the invoice is still owed');
    const after = computeCustomerBalanceSummary([mockCustomers[0]], [written], [], [], 'USD', '2026-03-15')[0];
    assert.equal(after.balanceCents, 5000, 'from the write-off date on, the written-off part is not owed');
  });

  it('computes Vendor Balance Summary with issued bills, vendor credits, and payments', () => {
    const bills: Bill[] = [
      makeBill({ id: 'bill-1', vendorId: 'vend-1', amountCents: 12000, status: 'pending', date: '2026-03-01' }),
      makeBill({ id: 'bill-2', vendorId: 'vend-1', amountCents: 4000, status: 'draft', date: '2026-03-02' }), // Draft ignored
      makeBill({ id: 'bill-3', vendorId: 'vend-1', amountCents: 10000, exchangeRate: 1.2, status: 'approved', date: '2026-03-03' }) // 12000 base
    ];

    const payments: Payment[] = [
      makePayment({ id: 'pay-v1', contactId: 'vend-1', amountCents: 10000, direction: 'made', status: 'posted', date: '2026-03-04' })
    ];

    const vendorCredits: VendorCredit[] = [
      makeVendorCredit({ id: 'vc-1', vendorId: 'vend-1', amountCents: 3000, status: 'open', date: '2026-03-05' })
    ];

    const summary = computeVendorBalanceSummary(mockVendors, bills, payments, vendorCredits, 'USD');
    const vend1 = summary.find(r => r.vendorId === 'vend-1');
    assert.ok(vend1);
    // Billed = 12000 + 12000 = 24000
    assert.equal(vend1?.totalBilledCents, 24000);
    assert.equal(vend1?.totalVendorCreditsCents, 3000);
    assert.equal(vend1?.totalPaidCents, 10000);
    // Balance = 24000 - 3000 - 10000 = 11000
    assert.equal(vend1?.balanceCents, 11000);
  });

  it('computes Transactions by Customer with date filter and proper amounts', () => {
    const invoices: Invoice[] = [
      makeInvoice({ id: 'inv-1', customerId: 'cust-1', amountCents: 10000, status: 'sent', date: '2026-02-15' }),
      makeInvoice({ id: 'inv-2', customerId: 'cust-1', amountCents: 20000, status: 'sent', date: '2026-03-15' })
    ];
    const payments: Payment[] = [
      makePayment({ id: 'pay-1', contactId: 'cust-1', amountCents: 5000, direction: 'received', status: 'posted', date: '2026-03-20' })
    ];
    const creditNotes: CreditNote[] = [
      makeCreditNote({ id: 'cn-1', customerId: 'cust-1', amountCents: 1000, status: 'open', date: '2026-03-25' })
    ];

    const txs = computeTransactionsByCustomer(mockCustomers, invoices, payments, creditNotes, 'USD', '2026-03-01', '2026-03-31');
    // Only 3 transactions in March (inv-2, pay-1, cn-1)
    assert.equal(txs.length, 3);
    assert.equal(txs[0].date, '2026-03-25');
    assert.equal(txs[0].type, 'Credit Note');
    assert.equal(txs[0].amountCents, -1000);
  });

  it('computes Transactions by Vendor with proper negative amounts for payments and credits', () => {
    const bills: Bill[] = [
      makeBill({ id: 'bill-1', vendorId: 'vend-1', amountCents: 15000, status: 'pending', date: '2026-03-10' })
    ];
    const vendorCredits: VendorCredit[] = [
      makeVendorCredit({ id: 'vc-1', vendorId: 'vend-1', amountCents: 2000, status: 'open', date: '2026-03-12' })
    ];
    const payments: Payment[] = [
      makePayment({ id: 'pay-1', contactId: 'vend-1', amountCents: 8000, direction: 'made', status: 'posted', date: '2026-03-14' })
    ];

    const txs = computeTransactionsByVendor(mockVendors, bills, payments, vendorCredits, 'USD');
    assert.equal(txs.length, 3);
    const billRow = txs.find(t => t.type === 'Bill');
    const creditRow = txs.find(t => t.type === 'Vendor Credit');
    const payRow = txs.find(t => t.type === 'Vendor Payment');

    assert.equal(billRow?.amountCents, 15000);
    assert.equal(creditRow?.amountCents, -2000);
    assert.equal(payRow?.amountCents, -8000);
  });

  it('computes Statement with correct running balance', () => {
    const contact: Customer = makeCustomer({ id: 'cust-1', name: 'Acme Corp' });
    const invoices: Invoice[] = [
      makeInvoice({ id: 'inv-1', customerId: 'cust-1', amountCents: 10000, status: 'sent', date: '2026-01-10' }),
      makeInvoice({ id: 'inv-2', customerId: 'cust-1', amountCents: 15000, status: 'sent', date: '2026-02-10' })
    ];
    const payments: Payment[] = [
      makePayment({ id: 'pay-1', contactId: 'cust-1', amountCents: 5000, direction: 'received', status: 'posted', date: '2026-02-15' })
    ];

    const stmt = computeStatement(contact, invoices, [], payments, '2026-02-01', '2026-02-28', 'customer', undefined, 'USD');
    assert.equal(stmt.openingBalanceCents, 10000);
    assert.equal(stmt.entries.length, 2);
    assert.equal(stmt.endingBalanceCents, 20000);
  });

  it('computes Tax Liability accurately from sales and purchases', () => {
    const invoices: Invoice[] = [
      makeInvoice({ id: 'inv-1', amountCents: 11000, taxCents: 1000, status: 'sent', date: '2026-03-01' })
    ];
    const bills: Bill[] = [
      makeBill({ id: 'bill-1', amountCents: 5500, taxCents: 500, status: 'pending', date: '2026-03-02' })
    ];

    const tax = taxTotals(invoices, bills, '2026-03-01', '2026-03-31');
    assert.equal(tax.taxCollectedCents, 1000);
    assert.equal(tax.taxPaidCents, 500);
    assert.equal(tax.netTaxLiabilityCents, 500);
  });
});

test('#1081 (currency): a party report refuses to assume dollars, and states JPY without cents', () => {
  const customers = [{ id: 'c1', name: 'Acme' }] as never[];
  const invoices = [{ id: 'i1', customerId: 'c1', status: 'sent', amountCents: 1000, date: '2026-03-01' }] as never[];
  // The currency is the report's unit; a missing one is an error, not a silent USD.
  assert.throws(() => computeCustomerBalanceSummary(customers, invoices, [], [], ''), /currency/);
  assert.throws(() => computeTransactionsByVendor([], [], [], [], ''), /currency/);
  // JPY: 1,000 minor units is ¥1,000 — conversion keeps it, and it is not turned into 10.00 of anything.
  assert.equal(computeCustomerBalanceSummary(customers, invoices, [], [], 'JPY')[0].balanceCents, 1000);
});
