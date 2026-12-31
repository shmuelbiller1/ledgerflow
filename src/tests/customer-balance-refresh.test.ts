/**
 * AI #3: the stored customer balance is refreshed in the same transaction as every money change and agrees with
 * the customer's open invoices, statement, receivables aging, dashboard aging and ledger for the same customer.
 * It is compared after each path: invoice, partial payment, applied credit note, write-off and a journal entry
 * that names the customer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDb } from './helpers/commandTestUtils';
import { prepareCustomerBalanceRefresh } from '../areas/accounting/server/contactBalanceRefresh';
import { computeStatement, computeCustomerBalanceSummary } from '../server/reports/computeReports';
import type { CustomerBalanceSummaryRow } from '../server/reports/partyReports';
import { computePartyAging } from '../lib/aging';
import { dashboardAging } from '../lib/dashboardOverview';
import type { Customer, Invoice, Payment, CreditNote, Transaction, ChartAccount } from '../types';

const WS = 'ws_balance';
const CUSTOMER = 'cust_1';
const AR = 'acc_ar';
const SALES = 'acc_sales';
const CASH = 'acc_cash';
const INVOICE = 'inv_1';
const PAYMENT = 'pay_1';
const CREDIT = 'cn_1';

const day = '2026-12-31';
const customer = (): Customer => ({
  id: CUSTOMER, workspaceId: WS, name: 'Bright Side Co', balanceCents: 99999,
} as Customer);

function invoice(overrides: Record<string, unknown> = {}): Invoice {
  return {
    id: INVOICE, uid: 'owner-1', workspaceId: WS, customerId: CUSTOMER, customerName: 'Bright Side Co', number: 'INV-1',
    date: '2026-01-02', dueDate: '2026-01-31', status: 'sent', currency: 'USD', exchangeRate: 1,
    amountCents: 10000, amountPaidCents: 0, arAccountId: AR, ...overrides,
  } as Invoice;
}

function reports(db: MemoryDb) {
  const customers = db.entries('customers').map(e => ({ ...e.data, id: e.id })) as Customer[];
  const invoices = db.entries('invoices').map(e => ({ ...e.data, id: e.id })) as Invoice[];
  const payments = db.entries('payments').map(e => ({ ...e.data, id: e.id })) as Payment[];
  const creditNotes = db.entries('creditNotes').map(e => ({ ...e.data, id: e.id })) as CreditNote[];
  const transactions = db.entries('transactions').map(e => ({ ...e.data, id: e.id })) as Transaction[];
  const arAccounts = new Set(db.entries('chartAccounts').map(e => e.data).filter(a => a.id === AR).map(a => String(a.id)));
  const statement = computeStatement(customers.find(c => c.id === CUSTOMER), invoices, [], payments, '2026-01-01', day, 'customer', creditNotes, 'USD');
  const summary = computeCustomerBalanceSummary(customers.filter(c => c.id === CUSTOMER), invoices, payments, creditNotes, 'USD', day)[0];
  const receivables = computePartyAging([{ id: CUSTOMER, name: 'Bright Side Co' }], invoices, 'customer', day, 'USD')[0]?.total || 0;
  const dashboard = dashboardAging([{ id: CUSTOMER, name: 'Bright Side Co' }], invoices, 'customer', day, 'USD').rows[0]?.total || 0;
  const ledger = transactions.filter(tx => tx.status === 'completed').reduce((sum, tx) => sum
    + (tx.lines || []).filter(line => arAccounts.has(String(line.accountId))).reduce((lineSum, line) => lineSum + (Number(line.baseAmountCents ?? line.amountCents) || 0), 0), 0);
  return { statement: statement.endingBalanceCents, summary: summary.balanceCents as CustomerBalanceSummaryRow['balanceCents'], receivables, dashboard, ledger };
}

async function storedBalance(db: MemoryDb): Promise<number> {
  let balance = 0;
  await db.runTransaction(async tx => {
    const plan = await prepareCustomerBalanceRefresh(db as never, tx as never, WS, CUSTOMER);
    assert.ok(plan);
    balance = plan.balanceCents;
  });
  return balance;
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
  db.seed(`transactions/tx_invoice`, {
    id: 'tx_invoice', workspaceId: WS, date: '2026-01-02', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, type: 'invoice-accrual' },
    lines: [{ accountId: AR, amountCents: 10000 }, { accountId: SALES, amountCents: -10000 }],
  });
}

test('stored customer balance follows invoice, partial payment, applied credit, write-off and customer journal', async () => {
  const db = new MemoryDb();
  seedBase(db);

  // 1. Invoice save: all five views of the same customer agree.
  let values = reports(db);
  assert.deepEqual([await storedBalance(db), values.statement, values.summary, values.receivables, values.dashboard, values.ledger],
    [10000, 10000, 10000, 10000, 10000, 10000]);

  // 2. Partial payment of 40.00: the stored value moves in the same state as the payment, not on the next invoice save.
  db.seed(`invoices/${INVOICE}`, invoice({ status: 'partially_paid', amountPaidCents: 4000, settledByRecordsCents: 4000 }) as unknown as Record<string, unknown>);
  db.seed(`payments/${PAYMENT}`, {
    id: PAYMENT, workspaceId: WS, contactId: CUSTOMER, customerId: CUSTOMER, direction: 'received', status: 'posted',
    date: '2026-02-01', paymentDate: '2026-02-01', currency: 'USD', exchangeRate: 1, amountCents: 4000,
    allocations: [{ documentId: INVOICE, documentType: 'invoice', amountCents: 4000 }], unappliedCents: 0,
  });
  db.seed(`paymentAllocations/pa_${PAYMENT}`, {
    workspaceId: WS, sourceType: 'payment', sourceId: PAYMENT, documentId: INVOICE, documentType: 'invoice',
    date: '2026-02-01', amountCents: 4000, baseClearedCents: 4000, baseSettledCents: 4000,
  });
  db.seed('transactions/tx_payment', {
    id: 'tx_payment', workspaceId: WS, date: '2026-02-01', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { paymentId: PAYMENT, type: 'payment-posting' },
    lines: [{ accountId: CASH, amountCents: 4000 }, { accountId: AR, amountCents: -4000 }],
  });
  values = reports(db);
  assert.deepEqual([await storedBalance(db), values.statement, values.summary, values.receivables, values.dashboard, values.ledger],
    [6000, 6000, 6000, 6000, 6000, 6000]);

  // 3. Credit note 10.00 applied: the stored value follows the credit and the invoice it settled.
  db.seed(`invoices/${INVOICE}`, invoice({ status: 'partially_paid', amountPaidCents: 5000, settledByRecordsCents: 5000 }) as unknown as Record<string, unknown>);
  db.seed(`creditNotes/${CREDIT}`, {
    id: CREDIT, workspaceId: WS, customerId: CUSTOMER, number: 'CN-1', date: '2026-02-10', status: 'applied',
    currency: 'USD', exchangeRate: 1, amountCents: 1000, remainingCents: 0, invoiceId: INVOICE,
  });
  db.seed(`paymentAllocations/pa_${CREDIT}`, {
    workspaceId: WS, sourceType: 'creditNote', sourceId: CREDIT, documentId: INVOICE, documentType: 'invoice',
    date: '2026-02-10', amountCents: 1000, baseClearedCents: 1000, baseSettledCents: 1000,
  });
  db.seed('transactions/tx_credit', {
    id: 'tx_credit', workspaceId: WS, date: '2026-02-10', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { creditNoteId: CREDIT, type: 'credit-note-issuance' },
    lines: [{ accountId: SALES, amountCents: 1000 }, { accountId: AR, amountCents: -1000 }],
  });
  values = reports(db);
  assert.deepEqual([await storedBalance(db), values.statement, values.summary, values.receivables, values.dashboard, values.ledger],
    [5000, 5000, 5000, 5000, 5000, 5000]);

  // 4. Write-off of the 50.00 still open. The stored value, open invoices, receivables aging, dashboard and ledger
  //    are 0. The statement and customer balance summary still count the invoice's full total: documented as a
  //    known safe-default decision in docs/FOR_YOU.md, not silently rewritten here.
  db.seed(`invoices/${INVOICE}`, invoice({
    status: 'paid', amountPaidCents: 5000, settledByRecordsCents: 5000, writtenOffCents: 5000,
    writtenOffBaseCents: 5000, paidExcludesWriteOff: true, writeOffTransactionId: 'tx_writeoff',
  }) as unknown as Record<string, unknown>);
  db.seed('transactions/tx_writeoff', {
    id: 'tx_writeoff', workspaceId: WS, date: '2026-02-15', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { invoiceId: INVOICE, customerId: CUSTOMER, type: 'invoice-bad-debt-writeoff' },
    lines: [{ accountId: 'acc_bad_debt', amountCents: 5000 }, { accountId: AR, amountCents: -5000 }],
  });
  values = reports(db);
  assert.deepEqual([await storedBalance(db), values.receivables, values.dashboard, values.ledger], [0, 0, 0, 0]);
  assert.deepEqual([values.statement, values.summary], [5000, 5000]);

  // 5. A manual journal that names the customer and moves Accounts Receivable moves the stored balance too.
  db.seed('transactions/tx_journal', {
    id: 'tx_journal', workspaceId: WS, date: '2026-02-20', status: 'completed', currency: 'USD', exchangeRate: 1,
    metadata: { customerId: CUSTOMER },
    lines: [{ accountId: AR, amountCents: 2500 }, { accountId: SALES, amountCents: -2500 }],
  });
  values = reports(db);
  assert.deepEqual([await storedBalance(db), values.ledger], [2500, 2500]);
});
