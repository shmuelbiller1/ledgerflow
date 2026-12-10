/**
 * B-6 (#1207): the receipt → bill → payment → bank-line chain, proved with worked figures.
 *
 * Worked example (USD, 2 decimals — every figure below is printed in the test):
 *  - Bill V-41 from Haifa Paper, USD 1,000.00 = 100_000 cents, with the receipt photo attached.
 *  - Payment 1 on 3 Mar settles USD 400.00 = 40_000 cents (part payment).
 *  - Payment 2 on 20 Mar settles the remaining USD 600.00 = 60_000 cents.
 *  - Payment 2's posting (transaction T-2) is the bank line matched on 21 Mar.
 * So: USD 1,000.00 owed − USD 1,000.00 settled = USD 0.00, paid; the receipt is attached; the bank shows the
 * second payment matched and the first still not on a statement.
 *
 * The second half is the honesty rule AI #6 asked about: with a capped or partial read, the answer is
 * "not checked", never "missing"/"unmatched" — and a payment whose posting is not on the record leaves the
 * bank status undecided too.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bill } from '../model/documents';
import {
  billReceiptChain,
  ledgerTransactionOf,
  receiptBillLinkage,
  receiptsOf,
  settlementsFor,
  type AllocationRow,
  type BankLineRow,
  type LinkageInput,
  type PaymentRow,
  type ReceiptLink,
} from '../lib/receiptBillLinkage';

const bill = (over: Partial<Bill> = {}): Bill => ({
  id: 'bill-41', uid: 'u-1', workspaceId: 'w-1', vendorId: 'v-1', vendorName: 'Haifa Paper',
  number: 'V-41', amountCents: 100_000, currency: 'USD', date: '2026-03-01', status: 'pending', kind: 'bill',
  ...over,
} as Bill);

const receiptLinks: ReceiptLink[] = [{ id: 'att-1', linkedCollection: 'bills', linkedId: 'bill-41', fileName: 'receipt.jpg' }];

/** Two settlements: USD 400.00 on 3 Mar and USD 600.00 on 20 Mar, both from payments. */
const allocations: AllocationRow[] = [
  { documentId: 'bill-41', documentType: 'bill', kind: 'payment', sourceType: 'payment', sourceId: 'pay-1', amountCents: 40_000, date: '2026-03-03' },
  { documentId: 'bill-41', documentType: 'bill', kind: 'payment', sourceType: 'payment', sourceId: 'pay-2', amountCents: 60_000, date: '2026-03-20' },
];

const payments: PaymentRow[] = [
  { id: 'pay-1', date: '2026-03-03', amountCents: 40_000, transactionId: 'tx-1' },
  { id: 'pay-2', date: '2026-03-20', amountCents: 60_000, transactionId: 'tx-2' },
];

const bankLines: BankLineRow[] = [
  { id: 'bl-1', date: '2026-03-04', amountCents: -40_000, status: 'pending' },
  { id: 'bl-2', date: '2026-03-21', amountCents: -60_000, status: 'matched', matchedTransactionId: 'tx-2' },
];

const full = (over: Partial<LinkageInput> = {}): LinkageInput => ({
  bills: [bill()], receipts: receiptLinks, allocations, payments, bankLines,
  complete: { receipts: true, allocations: true, bankLines: true }, asOf: '2026-03-31', ...over,
});

test('the chain computes the worked figures: 100_000 owed, 40_000 + 60_000 settled, nothing outstanding', () => {
  const chain = billReceiptChain(bill(), full());
  assert.equal(chain.amountCents, 100_000, 'the bill is USD 1,000.00');
  assert.deepEqual(chain.money.settlements.map(row => [row.date, row.amountCents]),
    [['2026-03-03', 40_000], ['2026-03-20', 60_000]], 'the payments in date order: USD 400.00 then USD 600.00');
  assert.equal(chain.money.settledCents, 100_000, 'USD 1,000.00 settled in all');
  assert.equal(chain.money.outstandingCents, 0);
  assert.equal(chain.money.status, 'paid');
  assert.deepEqual(chain.money.paymentIds, ['pay-1', 'pay-2']);
  // the bill → money → bank hop: pay-2 posted tx-2, and bank line bl-2 is the line that matched tx-2
  assert.deepEqual(chain.bank.transactionIds, ['tx-1', 'tx-2']);
  assert.deepEqual(chain.bank.lineIds, ['bl-2'], 'only the second payment appears on the statement');
  assert.equal(chain.bank.status, 'matched');
  assert.deepEqual(chain.receipt, { status: 'attached', ids: ['att-1'], legacyUrl: false });
});

test('an issued bill with no settlement has no bank hop to call unmatched', () => {
  const chain = billReceiptChain(bill(), full({ allocations: [], payments: [], bankLines: [] }));
  assert.equal(chain.money.status, 'unpaid');
  assert.equal(chain.money.paymentIds.length, 0);
  assert.equal(chain.bank.status, 'not-checked', 'nothing has posted to a bank line yet');
  const report = receiptBillLinkage(full({ allocations: [], payments: [], bankLines: [] }));
  assert.equal(report.totals.bankNotChecked, 0, 'a bill with no payment is outside the bank-match totals');
});

test('a part payment is part-paid, and what is owed is as of the day asked', () => {
  const early = billReceiptChain(bill(), full({ asOf: '2026-03-10' }));
  assert.equal(early.money.settledCents, 40_000, 'only the 3 Mar payment had happened');
  assert.equal(early.money.outstandingCents, 60_000, 'USD 600.00 still owed = 100_000 − 40_000');
  assert.equal(early.money.status, 'part-paid');
  assert.deepEqual(early.bank.lineIds, [], 'the only posting that had happened (tx-1) is not on a statement yet');
  assert.equal(early.bank.status, 'unmatched', 'and because the read was complete, that is a real "unmatched"');
});

test('one payment covering several bills settles each of them (several lines, one payment)', () => {
  const bills = [bill(), bill({ id: 'bill-42', number: 'V-42', amountCents: 50_000 })];
  const shared = [
    { documentId: 'bill-41', documentType: 'bill', kind: 'payment', sourceType: 'payment', sourceId: 'pay-9', amountCents: 100_000, date: '2026-03-25' },
    { documentId: 'bill-42', documentType: 'bill', kind: 'payment', sourceType: 'payment', sourceId: 'pay-9', amountCents: 50_000, date: '2026-03-25' },
  ];
  const report = receiptBillLinkage(full({ bills, allocations: shared, payments: [{ id: 'pay-9', transactionId: 'tx-9' }], bankLines: [] }));
  assert.deepEqual(report.chains.map(chain => [chain.billId, chain.money.status, chain.money.settledCents]), [
    ['bill-41', 'paid', 100_000], ['bill-42', 'paid', 50_000],
  ]);
  assert.deepEqual(report.chains.map(chain => chain.money.paymentIds), [['pay-9'], ['pay-9']], 'both bills name the one payment');
});

test('the whole-ledger linkage indexes shared rows across thousands of bills without cross-scanning each collection', () => {
  const count = 2_000;
  const bills = Array.from({ length: count }, (_, index) => bill({
    id: `bill-${index}`, number: `V-${index}`, amountCents: 10_000, status: 'partially_paid',
  }));
  const receipts = bills.map(row => ({ id: `receipt-${row.id}`, linkedCollection: 'bills', linkedId: row.id }));
  const allocations = bills.map(row => ({
    documentId: row.id, documentType: 'bill', kind: 'payment', sourceType: 'payment',
    sourceId: `payment-${row.id}`, amountCents: 10_000, date: '2026-03-20', transactionId: `tx-${row.id}`,
  }));
  const payments = bills.map(row => ({ id: `payment-${row.id}`, transactionId: `tx-${row.id}` }));
  const bankLines = bills.map(row => ({ id: `line-${row.id}`, status: 'matched', matchedTransactionId: `tx-${row.id}` }));
  const report = receiptBillLinkage(full({ bills, receipts, allocations, payments, bankLines }));

  assert.equal(report.chains.length, count);
  assert.equal(report.totals.paid, count);
  assert.equal(report.totals.bankUnmatched, 0);
  assert.equal(report.totals.bankNotChecked, 0);
  assert.ok(report.chains.every(chain => chain.bank.status === 'matched' && chain.money.settledCents === 10_000));
});

test('a voided payment is a reversal row, so the bill goes back to owed instead of vanishing', () => {
  const reversed: AllocationRow[] = [...allocations,
    { documentId: 'bill-41', documentType: 'bill', kind: 'reversal', sourceType: 'payment', sourceId: 'pay-2', amountCents: -60_000, date: '2026-03-28' }];
  const chain = billReceiptChain(bill(), full({ allocations: reversed }));
  assert.equal(chain.money.settledCents, 40_000, 'USD 1,000.00 − the USD 600.00 payment that was voided = USD 400.00');
  assert.equal(chain.money.outstandingCents, 60_000, 'the void puts USD 600.00 back on the bill');
  assert.equal(chain.money.status, 'part-paid');
});

test('an incomplete read says "not checked", never "missing" or "unmatched"', () => {
  const chain = billReceiptChain(bill(), full({
    receipts: [], bankLines: [],
    complete: { receipts: false, allocations: false, bankLines: false },
  }));
  assert.equal(chain.receipt.status, 'not-checked', 'a capped attachment read cannot prove the receipt is missing');
  assert.equal(chain.bank.status, 'not-checked');

  // a payment whose posting is not on the record (an older payment, a failed read) also leaves it undecided
  const noPosting = billReceiptChain(bill(), full({ payments: [{ id: 'pay-1', date: '2026-03-03' }, { id: 'pay-2', date: '2026-03-20' }] }));
  assert.deepEqual(noPosting.bank.transactionIds, []);
  assert.equal(noPosting.bank.status, 'not-checked', 'without the posting the chain cannot reach the bank');

  // and with a complete read, a bill with no attachment really is missing its receipt
  assert.equal(billReceiptChain(bill(), full({ receipts: [] })).receipt.status, 'missing');
});

test('a legacy receiptUrl is evidence too, and a receipt attached to another record is not this bill\u2019s', () => {
  assert.deepEqual(receiptsOf('bill-41', receiptLinks).map(link => link.id), ['att-1']);
  assert.deepEqual(receiptsOf('bill-99', receiptLinks), []);
  const legacy = billReceiptChain(bill({ receiptUrl: 'https://files.example.test/r.jpg' }), full({ receipts: [] }));
  assert.deepEqual(legacy.receipt, { status: 'attached', ids: [], legacyUrl: true });
});

test('the ledger holds only bills: invoices and other rows are not read as bills, and rows are not guessed', () => {
  const report = receiptBillLinkage(full({ bills: [bill(), bill({ id: 'inv-1', kind: 'invoice' } as Partial<Bill>)] }));
  assert.equal(report.chains.length, 1, 'the invoice row is not in the bill chain');
  assert.equal(report.totals.bills, 1);
  assert.equal(report.totals.paid, 1);
  // a row for another document is not applied to this bill
  assert.deepEqual(settlementsFor('bill-41', [{ documentId: 'bill-42', documentType: 'bill', amountCents: 99_999, date: '2026-03-01' }]), []);
  // a bank line matched to an unrelated transaction does not match the chain
  const other = billReceiptChain(bill(), full({ bankLines: [{ id: 'bl-x', status: 'matched', matchedTransactionId: 'tx-zzz' }] }));
  assert.equal(other.bank.status, 'unmatched');
});

test('a payment posting is read from the payment record, and nothing is invented when it is absent', () => {
  assert.equal(ledgerTransactionOf({ id: 'pay-1', transactionId: 'tx-1' }), 'tx-1');
  assert.equal(ledgerTransactionOf({ id: 'pay-1' }), undefined);
  assert.equal(ledgerTransactionOf({ id: 'pay-1', transactionId: '' }), undefined);
});

test('a bill marked paid in its own editor settles by its own posting, not by a row it never had', () => {
  // "Mark as paid" posts the cash with the bill: no payment record and no allocation row behind it
  const marked = bill({ status: 'paid', amountPaidCents: 100_000, paymentDate: '2026-03-05' });
  const chain = billReceiptChain(marked, full({ allocations: [], payments: [] }));
  assert.equal(chain.money.settledCents, 100_000, 'the bill\'s own USD 1,000.00 posting settles it');
  assert.equal(chain.money.outstandingCents, 0);
  assert.equal(chain.money.status, 'paid');
  assert.deepEqual(chain.money.paymentIds, [], 'no payment record is invented for cash the bill posted itself');
  assert.deepEqual(chain.money.settlements.map(row => [row.kind, row.date, row.amountCents]), [['document', '2026-03-05', 100_000]]);

  // marked paid but the cash was a payment record's: the same cents are not settled twice
  const withRecords = bill({ status: 'paid', amountPaidCents: 100_000, settledByRecordsCents: 100_000 });
  assert.equal(billReceiptChain(withRecords, full()).money.settledCents, 100_000, 'still USD 1,000.00, not 2,000.00');

  // and a backfilled `document` row describes that same cash, so it is not added on top of it
  const backfilled: AllocationRow[] = [{ documentId: 'bill-41', documentType: 'bill', kind: 'manual', sourceType: 'document', sourceId: 'bill-41', amountCents: 100_000, date: '2026-03-05' }];
  assert.equal(billReceiptChain(marked, full({ allocations: backfilled, payments: [] })).money.settledCents, 100_000);

  // before its payment date the bill is still owed in full
  assert.equal(billReceiptChain(marked, full({ allocations: [], payments: [], asOf: '2026-03-04' })).money.outstandingCents, 100_000);
});

test('a draft, rejected, void or cancelled bill is never owed, and keeps only its history', () => {
  for (const status of ['draft', 'rejected', 'void', 'cancelled'] as const) {
    const chain = billReceiptChain(bill({ status }), full({ allocations: [], payments: [] }));
    assert.equal(chain.money.status, 'not-payable', `${status} is not a payable obligation`);
    assert.equal(chain.money.outstandingCents, 0, `${status} owes nothing`);
    assert.equal(chain.money.settledCents, 0);
    assert.equal(chain.receipt.status, 'attached', 'its receipt evidence is still reported');
  }
  const report = receiptBillLinkage(full({ bills: [bill({ status: 'draft' })], allocations: [], payments: [] }));
  assert.deepEqual(report.totals, {
    bills: 1, unpaid: 0, partPaid: 0, paid: 0, notPayable: 1,
    receiptsMissing: 0, receiptsNotChecked: 0, bankUnmatched: 0, bankNotChecked: 0,
  }, 'a draft is counted apart, never as unpaid money');
});

test('a bill is owed from its own date: asked before it, nothing is outstanding', () => {
  const early = billReceiptChain(bill(), full({ asOf: '2026-02-28', allocations: [], payments: [] }));
  assert.equal(early.money.outstandingCents, 0, 'the bill did not exist on 28 Feb');
  assert.equal(early.money.status, 'unpaid', 'and nothing has settled it');
  assert.equal(billReceiptChain(bill(), full({ asOf: '2026-03-01', allocations: [], payments: [] })).money.outstandingCents, 100_000,
    'on the bill\'s own day it is owed');
  // an undated settlement is money already in: it counts on every asked day rather than vanishing
  const undated = billReceiptChain(bill(), full({ allocations: [{ documentId: 'bill-41', documentType: 'bill', sourceType: 'payment', sourceId: 'pay-1', amountCents: 40_000 }], payments: [] }));
  assert.equal(undated.money.settledCents, 40_000);
  assert.equal(undated.money.outstandingCents, 60_000);
});

test('the posting is read from the allocation rows, which is where posting stores it', () => {
  // paymentService keeps the posting id on each paymentAllocations row, not on the payment record
  const stored: AllocationRow[] = [
    { documentId: 'bill-41', documentType: 'bill', kind: 'payment', sourceType: 'payment', sourceId: 'pay-2', amountCents: 100_000, date: '2026-03-20', transactionId: 'tx-2' },
  ];
  const chain = billReceiptChain(bill(), full({
    allocations: stored,
    payments: [{ id: 'pay-2', date: '2026-03-20', amountCents: 100_000 }],
    bankLines: [{ id: 'bl-2', date: '2026-03-21', status: 'matched', matchedTransactionId: 'tx-2' }],
  }));
  assert.deepEqual(chain.bank.transactionIds, ['tx-2'], 'the row names the posting the bank line matched');
  assert.equal(chain.bank.status, 'matched');
  const rows = settlementsFor('bill-41', stored);
  assert.equal(ledgerTransactionOf({ id: 'pay-2' }, rows), 'tx-2');
  // a row of another payment never lends its posting to this one
  assert.equal(ledgerTransactionOf({ id: 'pay-9' }, rows), undefined);
  // an older payment with no row at all still resolves from its own record, and nothing is invented
  assert.equal(ledgerTransactionOf({ id: 'pay-7', transactionId: 'tx-7' }, rows), 'tx-7');
  assert.equal(ledgerTransactionOf({ id: 'pay-7' }, rows), undefined);
});
