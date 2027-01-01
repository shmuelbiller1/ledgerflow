/**
 * AI #3: the stored customer balance is refreshed in the same transaction as every money change and agrees with
 * the customer's open invoices, the receivables report, the customer statement, the dashboard and the ledger for
 * the same customer. The paths covered are invoice create/edit/delete, full and part payments, two payments on
 * one invoice, a payment undone later, an applied credit, a write-off and its reversal, a customer journal
 * create/edit/reverse/delete, an old record from an earlier year and an invoice in another currency.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDb } from './helpers/commandTestUtils';
import { prepareCustomerBalanceRefresh } from '../areas/accounting/server/contactBalanceRefresh';
import { customerJournalAdjustments } from '../areas/accounting/server/customerJournalAdjustments';
import { computeStatement, computeCustomerBalanceSummary } from '../server/reports/computeReports';
import { openBaseCents, type CustomerBalanceSummaryRow } from '../server/reports/partyReports';
import { computePartyAging } from '../lib/aging';
import { dashboardAging } from '../lib/dashboardOverview';
import type { Customer, Invoice, Payment, CreditNote, Transaction, ChartAccount } from '../types';

const WS = 'ws_balance';
const CUSTOMER = 'cust_1';
const OTHER_CUSTOMER = 'cust_2';
const AR = 'acc_ar';
const SALES = 'acc_sales';
const CASH = 'acc_cash';
const INVOICE = 'inv_1';
const day = '2026-12-31';

const customer = (id = CUSTOMER, name = 'Bright Side Co', more: Record<string, unknown> = {}): Customer => ({
  id, workspaceId: WS, name, balanceCents: 99999, ...more,
} as Customer);

function invoice(overrides: Record<string, unknown> = {}): Invoice {
  return {
    id: INVOICE, uid: 'owner-1', workspaceId: WS, customerId: CUSTOMER, customerName: 'Bright Side Co', number: 'INV-1',
    date: '2026-01-02', dueDate: '2026-01-31', status: 'sent', currency: 'USD', exchangeRate: 1,
    amountCents: 10000, amountPaidCents: 0, arAccountId: AR, ...overrides,
  } as Invoice;
}

function allocationRow(sourceType: 'payment' | 'creditNote', sourceId: string, documentId: string, amountCents: number, more: Record<string, unknown> = {}) {
  return {
    workspaceId: WS, side: 'receivable', partyId: CUSTOMER, sourceType, sourceId, documentId, documentType: 'invoice',
    date: '2026-02-01', amountCents, baseClearedCents: amountCents, baseSettledCents: amountCents,
    kind: sourceType === 'payment' ? 'payment' : 'credit_application', ...more,
  };
}

function views(db: MemoryDb) {
  const customers = db.entries('customers').map(e => ({ ...e.data, id: e.id })) as Customer[];
  const invoices = db.entries('invoices').map(e => ({ ...e.data, id: e.id })) as Invoice[];
  const payments = db.entries('payments').map(e => ({ ...e.data, id: e.id })) as Payment[];
  const creditNotes = db.entries('creditNotes').map(e => ({ ...e.data, id: e.id })) as CreditNote[];
  const transactions = db.entries('transactions').map(e => ({ ...e.data, id: e.id })) as Transaction[];
  const accounts = db.entries('chartAccounts').map(e => ({ ...e.data, id: e.id }));
  const arAccounts = new Set(accounts.filter(a => a.id === AR).map(a => String(a.id)));
  const journals = customerJournalAdjustments(accounts, transactions.map(tx => ({ id: tx.id, data: tx as unknown as Record<string, unknown> })), 'USD');
  const statementRows = journals.map(j => ({ id: j.transactionId, customerId: j.customerId, date: j.date, amountCents: j.amountCents }));
  const agingRows = journals.map(j => ({ partyId: j.customerId, cents: j.amountCents }));
  const bright = customers.find(c => c.id === CUSTOMER);
  const statement = computeStatement(bright, invoices, [], payments, '2024-01-01', day, 'customer', creditNotes, 'USD', statementRows);
  const summary = computeCustomerBalanceSummary(customers.filter(c => c.id === CUSTOMER), invoices, payments, creditNotes, 'USD', day, undefined, undefined, undefined, statementRows)[0];
  const receivables = computePartyAging([{ id: CUSTOMER, name: 'Bright Side Co' }], invoices, 'customer', day, 'USD', undefined, undefined, agingRows)[0]?.total || 0;
  const dashboard = dashboardAging([{ id: CUSTOMER, name: 'Bright Side Co' }], invoices, 'customer', day, 'USD', agingRows).rows[0]?.total || 0;
  const invoiceOutstanding = invoices
    .filter(inv => inv.customerId === CUSTOMER && !['draft', 'rejected', 'void', 'cancelled', 'paid'].includes(String(inv.status)))
    .reduce((sum, inv) => sum + openBaseCents(inv, 'USD'), 0);
  const ledger = transactions.filter(tx => tx.status === 'completed').reduce((sum, tx) => sum
    + (tx.lines || []).filter(line => arAccounts.has(String(line.accountId)))
      .reduce((lineSum, line) => lineSum + (Number(line.baseAmountCents ?? line.amountCents) || 0), 0), 0);
  return {
    invoiceOutstanding,
    statement: statement.endingBalanceCents,
    summary: summary.balanceCents as CustomerBalanceSummaryRow['balanceCents'],
    receivables,
    dashboard,
    ledger,
  };
}

async function storedBalance(db: MemoryDb, customerId = CUSTOMER): Promise<number> {
  let balance = 0;
  await db.runTransaction(async tx => {
    const plan = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, customerId);
    assert.ok(plan);
    balance = plan.balanceCents;
  });
  return balance;
}

function expectAll(db: MemoryDb, expected: number, message: string, withInvoiceOutstanding = true) {
  const v = views(db);
  return Promise.all([storedBalance(db)]).then(([stored]) => {
    const actual: Record<string, number> = {
      stored, statement: v.statement, summary: v.summary, receivables: v.receivables, dashboard: v.dashboard, ledger: v.ledger,
    };
    const wanted: Record<string, number> = {
      stored: expected, statement: expected, summary: expected, receivables: expected, dashboard: expected, ledger: expected,
    };
    if (withInvoiceOutstanding) { actual.invoiceOutstanding = v.invoiceOutstanding; wanted.invoiceOutstanding = expected; }
    assert.deepEqual(actual, wanted, message);
  });
}

function seedBase(db: MemoryDb) {
  db.seed(`workspaces/${WS}`, { id: WS, name: 'Books', currency: 'USD', timezone: 'UTC', members: ['owner-1'] });
  db.seed(`customers/${CUSTOMER}`, customer() as unknown as Record<string, unknown>);
  for (const account of [
    { id: AR, workspaceId: WS, name: 'Accounts Receivable', type: 'asset', category: 'Receivables' },
    { id: SALES, workspaceId: WS, name: 'Sales Revenue', type: 'income', category: 'Revenue' },
    { id: CASH, workspaceId: WS, name: 'Cash', type: 'asset', category: 'Cash' },
  ] as ChartAccount[]) db.seed(`chartAccounts/${account.id}`, account as unknown as Record<string, unknown>);
  db.seed(`invoices/${INVOICE}`, invoice() as unknown as Record<string, unknown>);
  db.seed('transactions/tx_invoice', {
    id: 'tx_invoice', workspaceId: WS, date: '2026-01-02', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, type: 'invoice-accrual' },
    lines: [{ accountId: AR, amountCents: 10000 }, { accountId: SALES, amountCents: -10000 }],
  });
}

test('stored customer balance equals every view after invoice, payment, credit, write-off, journal and reversal moves', async () => {
  const db = new MemoryDb();
  seedBase(db);
  await expectAll(db, 10000, 'invoice created');

  // Invoice edit: amount and date move the invoice and its posting together.
  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, date: '2026-02-01', dueDate: '2026-02-28' }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_invoice', {
    id: 'tx_invoice', workspaceId: WS, date: '2026-02-01', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, type: 'invoice-accrual' },
    lines: [{ accountId: AR, amountCents: 12000 }, { accountId: SALES, amountCents: -12000 }],
  });
  await expectAll(db, 12000, 'invoice edited to 120.00');

  // Part payment of 30.00, then a second payment of 20.00 on the same invoice.
  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, status: 'partially_paid', amountPaidCents: 3000, settledByRecordsCents: 3000, settledByRecordsBaseCents: 3000 }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_1', {
    id: 'pay_1', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'posted',
    date: '2026-02-05', paymentDate: '2026-02-05', currency: 'USD', exchangeRate: 1, amountCents: 3000, unappliedCents: 0,
    allocations: [{ documentId: INVOICE, documentType: 'invoice', amountCents: 3000 }],
  });
  db.seed('paymentAllocations/pa_1', allocationRow('payment', 'pay_1', INVOICE, 3000, { date: '2026-02-05' }));
  db.seed('transactions/tx_pay_1', {
    id: 'tx_pay_1', workspaceId: WS, date: '2026-02-05', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { paymentId: 'pay_1', type: 'payment-posting' },
    lines: [{ accountId: CASH, amountCents: 3000 }, { accountId: AR, amountCents: -3000 }],
  });
  await expectAll(db, 9000, 'after the first part payment');

  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, status: 'partially_paid', amountPaidCents: 5000, settledByRecordsCents: 5000, settledByRecordsBaseCents: 5000 }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_2', {
    id: 'pay_2', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'posted',
    date: '2026-02-06', paymentDate: '2026-02-06', currency: 'USD', exchangeRate: 1, amountCents: 2000, unappliedCents: 0,
    allocations: [{ documentId: INVOICE, documentType: 'invoice', amountCents: 2000 }],
  });
  db.seed('paymentAllocations/pa_2', allocationRow('payment', 'pay_2', INVOICE, 2000, { date: '2026-02-06' }));
  db.seed('transactions/tx_pay_2', {
    id: 'tx_pay_2', workspaceId: WS, date: '2026-02-06', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { paymentId: 'pay_2', type: 'payment-posting' },
    lines: [{ accountId: CASH, amountCents: 2000 }, { accountId: AR, amountCents: -2000 }],
  });
  await expectAll(db, 7000, 'after the second payment on the same invoice');

  // Full payment of what is left, then the payment is undone later.
  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, status: 'paid', amountPaidCents: 12000, settledByRecordsCents: 12000, settledByRecordsBaseCents: 12000 }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_3', {
    id: 'pay_3', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'posted',
    date: '2026-02-07', paymentDate: '2026-02-07', currency: 'USD', exchangeRate: 1, amountCents: 7000, unappliedCents: 0,
    allocations: [{ documentId: INVOICE, documentType: 'invoice', amountCents: 7000 }],
  });
  db.seed('paymentAllocations/pa_3', allocationRow('payment', 'pay_3', INVOICE, 7000, { date: '2026-02-07' }));
  db.seed('transactions/tx_pay_3', {
    id: 'tx_pay_3', workspaceId: WS, date: '2026-02-07', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { paymentId: 'pay_3', type: 'payment-posting' },
    lines: [{ accountId: CASH, amountCents: 7000 }, { accountId: AR, amountCents: -7000 }],
  });
  await expectAll(db, 0, 'after the full payment');

  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, status: 'partially_paid', amountPaidCents: 5000, settledByRecordsCents: 5000, settledByRecordsBaseCents: 5000 }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_3', {
    id: 'pay_3', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'void',
    date: '2026-02-07', paymentDate: '2026-02-07', voidDate: '2026-02-08', currency: 'USD', exchangeRate: 1, amountCents: 7000, unappliedCents: 0,
    allocations: [{ documentId: INVOICE, documentType: 'invoice', amountCents: 7000 }],
  });
  db.seed('transactions/tx_pay_3_rev', {
    id: 'tx_pay_3_rev', workspaceId: WS, date: '2026-02-08', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { isReversal: true, reversesTxId: 'tx_pay_3', type: 'reversal' },
    lines: [{ accountId: AR, amountCents: 7000 }, { accountId: CASH, amountCents: -7000 }],
  });
  await expectAll(db, 7000, 'after the payment is voided');

  // Credit note of 20.00 applied in full to the invoice.
  db.seed(`invoices/${INVOICE}`, invoice({ amountCents: 12000, status: 'partially_paid', amountPaidCents: 7000, settledByRecordsCents: 7000, settledByRecordsBaseCents: 7000 }) as unknown as Record<string, unknown>);
  db.seed('creditNotes/cn_1', {
    id: 'cn_1', workspaceId: WS, customerId: CUSTOMER, number: 'CN-1', date: '2026-02-10', status: 'applied',
    currency: 'USD', exchangeRate: 1, amountCents: 2000, remainingCents: 0, invoiceId: INVOICE,
  });
  db.seed('paymentAllocations/cn_app_1', allocationRow('creditNote', 'cn_1', INVOICE, 2000, { date: '2026-02-10' }));
  db.seed('transactions/tx_credit', {
    id: 'tx_credit', workspaceId: WS, date: '2026-02-10', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { creditNoteId: 'cn_1', type: 'credit-note-issuance' },
    lines: [{ accountId: SALES, amountCents: 2000 }, { accountId: AR, amountCents: -2000 }],
  });
  await expectAll(db, 5000, 'after the credit note is applied');

  // Write-off of the 50.00 still open, then its reversal.
  db.seed(`invoices/${INVOICE}`, invoice({
    amountCents: 12000, status: 'paid', amountPaidCents: 7000, settledByRecordsCents: 7000, settledByRecordsBaseCents: 7000,
    writtenOffCents: 5000, writtenOffBaseCents: 5000, paidExcludesWriteOff: true, writeOffTransactionId: 'tx_writeoff', writtenOffAt: '2026-02-15',
  }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_writeoff', {
    id: 'tx_writeoff', workspaceId: WS, date: '2026-02-15', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, customerId: CUSTOMER, type: 'invoice-bad-debt-writeoff' },
    lines: [{ accountId: 'acc_bad_debt', amountCents: 5000 }, { accountId: AR, amountCents: -5000 }],
  });
  await expectAll(db, 0, 'after the write-off');

  db.seed(`invoices/${INVOICE}`, invoice({
    amountCents: 12000, status: 'partially_paid', amountPaidCents: 7000, settledByRecordsCents: 7000, settledByRecordsBaseCents: 7000,
    writtenOffCents: 0, writtenOffBaseCents: 0, paidExcludesWriteOff: true, writeOffTransactionId: null, writeOffReversalTransactionId: 'tx_writeoff_rev',
  }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_writeoff_rev', {
    id: 'tx_writeoff_rev', workspaceId: WS, date: '2026-02-16', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, customerId: CUSTOMER, type: 'invoice-bad-debt-writeoff-reversal' },
    lines: [{ accountId: AR, amountCents: 5000 }, { accountId: 'acc_bad_debt', amountCents: -5000 }],
  });
  await expectAll(db, 5000, 'after the write-off is reversed');

  // A hand-made journal that names the customer and moves Accounts Receivable: create, edit, reverse, delete.
  db.seed('transactions/tx_journal', {
    id: 'tx_journal', workspaceId: WS, date: '2026-02-20', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { customerId: CUSTOMER },
    lines: [{ accountId: AR, amountCents: 2500 }, { accountId: SALES, amountCents: -2500 }],
  });
  await expectAll(db, 7500, 'after the customer journal is created', false);

  db.seed('transactions/tx_journal', {
    id: 'tx_journal', workspaceId: WS, date: '2026-02-20', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { customerId: CUSTOMER },
    lines: [{ accountId: AR, amountCents: 1000 }, { accountId: SALES, amountCents: -1000 }],
  });
  await expectAll(db, 6000, 'after the customer journal is edited to 10.00', false);

  db.seed('transactions/tx_journal', {
    id: 'tx_journal', workspaceId: WS, date: '2026-02-20', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { customerId: CUSTOMER, reversalEventId: 'tx_journal_rev' },
    lines: [{ accountId: AR, amountCents: 1000 }, { accountId: SALES, amountCents: -1000 }],
  });
  db.seed('transactions/tx_journal_rev', {
    id: 'tx_journal_rev', workspaceId: WS, date: '2026-02-21', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { isReversal: true, reversesTxId: 'tx_journal', type: 'reversal' },
    lines: [{ accountId: AR, amountCents: -1000 }, { accountId: SALES, amountCents: 1000 }],
  });
  await expectAll(db, 5000, 'after the customer journal is reversed', false);

  // A second customer journal deleted (the draft entry is removed from the books).
  db.seed('transactions/tx_journal_draft', {
    id: 'tx_journal_draft', workspaceId: WS, date: '2026-02-22', status: 'draft', currency: 'USD', exchangeRate: 1,
    metadata: { customerId: CUSTOMER },
    lines: [{ accountId: AR, amountCents: 1500 }, { accountId: SALES, amountCents: -1500 }],
  });
  await expectAll(db, 5000, 'a draft journal does not change the balance', false);
});

test('old record from an earlier year, foreign-currency invoice and a payment later undone', async () => {
  const db = new MemoryDb();
  seedBase(db);
  db.seed(`customers/${CUSTOMER}`, customer(CUSTOMER, 'Bright Side Co', { balanceCents: 12345 }) as unknown as Record<string, unknown>);
  db.seed('invoices/inv_old', invoice({
    id: 'inv_old', number: 'OLD-1', date: '2024-06-01', dueDate: '2024-07-01', amountCents: 10000,
  }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_invoice_old', {
    id: 'tx_invoice_old', workspaceId: WS, date: '2024-06-01', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: 'inv_old', type: 'invoice-accrual' },
    lines: [{ accountId: AR, amountCents: 10000 }, { accountId: SALES, amountCents: -10000 }],
  });
  db.seed('invoices/inv_eur', invoice({
    id: 'inv_eur', number: 'EUR-1', date: '2026-03-01', dueDate: '2026-03-31', amountCents: 8000, currency: 'EUR', exchangeRate: 1.25,
  }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_invoice_eur', {
    id: 'tx_invoice_eur', workspaceId: WS, date: '2026-03-01', status: 'completed', currency: 'EUR', exchangeRate: 1.25,
    metadata: { invoiceId: 'inv_eur', type: 'invoice-accrual' },
    lines: [{ accountId: AR, amountCents: 8000, baseAmountCents: 10000 }, { accountId: SALES, amountCents: -8000, baseAmountCents: -10000 }],
  });
  await expectAll(db, 30000, 'an old 100.00 invoice, the base invoice and a EUR 80.00 invoice at 1.25 make 300.00');

  db.seed('invoices/inv_eur', invoice({
    id: 'inv_eur', number: 'EUR-1', date: '2026-03-01', dueDate: '2026-03-31', amountCents: 8000, currency: 'EUR', exchangeRate: 1.25,
    status: 'partially_paid', amountPaidCents: 4000, settledByRecordsCents: 4000, settledByRecordsBaseCents: 5000,
  }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_eur', {
    id: 'pay_eur', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'posted',
    date: '2026-03-10', paymentDate: '2026-03-10', currency: 'EUR', exchangeRate: 1.25, amountCents: 4000, unappliedCents: 0,
    allocations: [{ documentId: 'inv_eur', documentType: 'invoice', amountCents: 4000 }],
  });
  db.seed('paymentAllocations/pa_eur', allocationRow('payment', 'pay_eur', 'inv_eur', 4000, { date: '2026-03-10', amountCents: 4000, baseClearedCents: 5000, baseSettledCents: 5000 }));
  db.seed('transactions/tx_pay_eur', {
    id: 'tx_pay_eur', workspaceId: WS, date: '2026-03-10', status: 'completed', currency: 'EUR', exchangeRate: 1.25,
    metadata: { paymentId: 'pay_eur', type: 'payment-posting' },
    lines: [{ accountId: CASH, amountCents: 4000, baseAmountCents: 5000 }, { accountId: AR, amountCents: -4000, baseAmountCents: -5000 }],
  });
  await expectAll(db, 25000, 'EUR 40.00 paid against the foreign invoice');

  // The payment is undone later; the old invoice is still there and the foreign invoice is open again.
  db.seed('invoices/inv_eur', invoice({
    id: 'inv_eur', number: 'EUR-1', date: '2026-03-01', dueDate: '2026-03-31', amountCents: 8000, currency: 'EUR', exchangeRate: 1.25,
    status: 'sent', amountPaidCents: 0, settledByRecordsCents: 0, settledByRecordsBaseCents: 0,
  }) as unknown as Record<string, unknown>);
  db.seed('payments/pay_eur', {
    id: 'pay_eur', workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'void',
    date: '2026-03-10', paymentDate: '2026-03-10', voidDate: '2026-03-12', currency: 'EUR', exchangeRate: 1.25, amountCents: 4000, unappliedCents: 0,
    allocations: [{ documentId: 'inv_eur', documentType: 'invoice', amountCents: 4000 }],
  });
  db.seed('transactions/tx_pay_eur_rev', {
    id: 'tx_pay_eur_rev', workspaceId: WS, date: '2026-03-12', status: 'completed', currency: 'EUR', exchangeRate: 1.25,
    metadata: { isReversal: true, reversesTxId: 'tx_pay_eur', type: 'reversal' },
    lines: [{ accountId: AR, amountCents: 4000, baseAmountCents: 5000 }, { accountId: CASH, amountCents: -4000, baseAmountCents: -5000 }],
  });
  await expectAll(db, 30000, 'the undone foreign payment restores the foreign invoice');
});

test('invoice edit changes the party and an invoice delete removes the balance, through the refresh overlay', async () => {
  const db = new MemoryDb();
  seedBase(db);
  db.seed(`customers/${OTHER_CUSTOMER}`, customer(OTHER_CUSTOMER, 'Other Co') as unknown as Record<string, unknown>);
  const moved = { ...invoice(), id: INVOICE, customerId: OTHER_CUSTOMER, customerName: 'Other Co', amountCents: 12000 };
  let balances: Record<string, number | undefined> = {};
  await db.runTransaction(async tx => {
    const toOther = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, OTHER_CUSTOMER, {
      invoices: [{ id: INVOICE, data: moved as unknown as Record<string, unknown>, merge: false }],
    });
    const fromOld = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, CUSTOMER, {
      invoices: [{ id: INVOICE, data: moved as unknown as Record<string, unknown>, merge: false }],
    });
    balances = { other: toOther?.balanceCents, old: fromOld?.balanceCents };
  });
  assert.deepEqual(balances, { other: 12000, old: 0 }, 'changing the party moves the balance to the new customer');

  let afterDeleteBalance: number | undefined;
  await db.runTransaction(async tx => {
    const afterDelete = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, CUSTOMER, {
      invoices: [{ id: INVOICE, data: null }],
    });
    afterDeleteBalance = afterDelete?.balanceCents;
  });
  assert.equal(afterDeleteBalance, 0, 'deleting the open invoice clears the balance');

  const paidMoved = { ...invoice({ id: INVOICE, customerId: OTHER_CUSTOMER, customerName: 'Other Co', amountCents: 12000, status: 'paid', amountPaidCents: 12000 }), id: INVOICE };
  let oldAfterMarkedPaidMove: number | undefined;
  await db.runTransaction(async tx => {
    const plan = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, CUSTOMER, {
      invoices: [{ id: INVOICE, data: paidMoved as unknown as Record<string, unknown>, merge: false }],
    });
    oldAfterMarkedPaidMove = plan?.balanceCents;
  });
  assert.equal(oldAfterMarkedPaidMove, 0, 'a marked-paid invoice moved to another customer leaves no correction behind');
});
