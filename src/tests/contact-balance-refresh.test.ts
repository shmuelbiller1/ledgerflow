import assert from 'node:assert/strict';
import test from 'node:test';
import {
  paymentApplyCommand,
  paymentCreditApplyCommand,
  paymentCreditRefundCommand,
  paymentCreditsAutoApplyCommand,
  paymentReceiveCommand,
  paymentReceiveInput,
  paymentVoidCommand,
} from '../server/commands/payments';
import { journalEditCommand } from '../server/commands/journalEdit';
import { journalReverseCommand as reverseJournalCommand } from '../server/commands/journalReverse';
import { computeCustomerBalanceSummary } from '../server/reports/partyReports';
import type { AnyCommandDefinition } from '../server/commands/types';
import { prepareCustomerBalanceRefresh } from '../areas/accounting/server/contactBalanceRefresh';
import { executeCommand } from '../server/utils/commandExecutor';
import { setCredit } from './helpers/creditFixtures';
import {
  captureResponse,
  fakeRequest,
  MemoryDb,
  owner,
  runnerDependencies,
  seedBooks,
  workspaceId,
} from './helpers/commandTestUtils';

const customerId = `${workspaceId}_c1`;

function seedInvoice(db: MemoryDb, id: string): void {
  db.seed(`invoices/${id}`, {
    id, workspaceId, customerId, customerName: 'Bright Side Co', number: id,
    date: '2026-11-01', dueDate: '2026-11-30', status: 'sent', currency: 'USD',
    amountCents: 10000, totalAmountCents: 10000, amountPaidCents: 0,
    items: [{ id: `${id}-line`, description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: `${workspaceId}_sales` }],
    createdAt: '2026-11-01T10:00:00.000Z',
  });
}

function seedCustomer(db: MemoryDb): void {
  db.seed(`customers/${customerId}`, { id: customerId, workspaceId, name: 'Bright Side Co', balanceCents: 10000 });
}

async function run(db: MemoryDb, definition: AnyCommandDefinition, input: Record<string, unknown>) {
  return executeCommand(
    fakeRequest(owner, { workspaceId, input }),
    captureResponse().response,
    { definition, workspaceId, input },
    runnerDependencies(db),
  );
}

async function issueCredit(db: MemoryDb, id: string, amountCents = 4000): Promise<void> {
  await setCredit(db as unknown as Parameters<typeof setCredit>[0], 'creditNotes', id, {
    id, workspaceId, uid: owner.uid, customerId, number: id,
    amountCents, remainingCents: amountCents, date: '2026-11-01', status: 'open', currency: 'USD',
  });
}

test('applying a legacy unapplied payment refreshes the contact named by its document', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  seedCustomer(db);
  seedInvoice(db, 'inv-apply');
  // Older advances can have no direct customerId. The application itself names the invoice.
  db.seed('payments/advance', {
    id: 'advance', workspaceId, direction: 'received', status: 'posted', currency: 'USD',
    amountCents: 10000, unappliedCents: 10000, unappliedBaseCents: 10000,
    date: '2026-11-15', paymentDate: '2026-11-15', allocations: [],
  });

  const outcome = await run(db, paymentApplyCommand, {
    paymentId: 'advance', date: '2026-11-20',
    allocations: [{ documentId: 'inv-apply', documentType: 'invoice', amountCents: 4000 }],
  });

  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.read('invoices/inv-apply')?.amountPaidCents, 4000);
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 6000);
});

test('applying a credit refreshes the customer balance after commit', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  seedCustomer(db);
  seedInvoice(db, 'inv-credit');
  await issueCredit(db, 'cn-apply');

  const outcome = await run(db, paymentCreditApplyCommand, {
    kind: 'customer', creditId: 'cn-apply', documentId: 'inv-credit', amountCents: 4000, date: '2026-11-20',
  });

  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.read('invoices/inv-credit')?.amountPaidCents, 4000);
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 6000);
});

test('automatically applying credits refreshes every affected customer balance', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  seedCustomer(db);
  seedInvoice(db, 'inv-auto');
  await issueCredit(db, 'cn-auto');

  const outcome = await run(db, paymentCreditsAutoApplyCommand, { kind: 'customer', partyId: customerId });

  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.read('invoices/inv-auto')?.amountPaidCents, 4000);
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 6000);
});

test('a partial journal edit moving metadata.customerId moves the stored balance between customers', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const otherId = `${workspaceId}_c2`;
  db.seed(`customers/${customerId}`, { id: customerId, workspaceId, uid: owner.uid, name: 'Bright Side Co', balanceCents: 0 });
  db.seed(`customers/${otherId}`, { id: otherId, workspaceId, uid: owner.uid, name: 'Other Co', balanceCents: 0 });
  db.seed('transactions/journal-move', {
    id: 'journal-move', workspaceId, uid: owner.uid, date: '2026-11-10', description: 'Customer adjustment',
    currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual', totalAmountCents: 3000,
    metadata: { customerId },
    lines: [
      { accountId: `${workspaceId}_ar`, amountCents: 3000 },
      { accountId: `${workspaceId}_sales`, amountCents: -3000 },
    ],
  });

  const outcome = await run(db, journalEditCommand, { id: 'journal-move', partialUpdate: { 'metadata.customerId': otherId } });

  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 0, 'the old customer is cleared');
  assert.equal(db.read(`customers/${otherId}`)?.balanceCents, 3000, 'the new customer carries the journal');
});

test('a foreign payment with part unapplied values the unapplied part at the payment day rate in the stored balance and summary', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed(`customers/${customerId}`, { id: customerId, workspaceId, name: 'Bright Side Co', balanceCents: 0 });
  db.seed(`chartAccounts/${workspaceId}_fx`, {
    id: `${workspaceId}_fx`, workspaceId, uid: owner.uid, name: 'Exchange Gain/Loss', type: 'income', category: 'Rounding Differences', code: '7990', balanceCents: 0,
  });
  db.seed('invoices/inv-eur', {
    id: 'inv-eur', workspaceId, customerId, customerName: 'Bright Side Co', number: 'EUR-1',
    date: '2024-06-01', dueDate: '2024-07-01', status: 'sent', currency: 'EUR', exchangeRate: 1.25,
    amountCents: 10000, totalAmountCents: 10000, amountPaidCents: 0,
    items: [{ id: 'inv-eur-line', description: 'Old work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: `${workspaceId}_sales` }],
    createdAt: '2024-06-01T10:00:00.000Z',
  });
  db.seed('transactions/tx-inv-eur', {
    id: 'tx-inv-eur', workspaceId, uid: owner.uid, date: '2024-06-01', status: 'completed', currency: 'EUR', exchangeRate: 1.25,
    metadata: { invoiceId: 'inv-eur', type: 'invoice-accrual' },
    lines: [{ accountId: `${workspaceId}_ar`, amountCents: 12500, baseAmountCents: 12500 }, { accountId: `${workspaceId}_sales`, amountCents: -12500, baseAmountCents: -12500 }],
  });

  const input = paymentReceiveInput.parse({
    amountCents: 15000, paymentDate: '2026-11-15', paymentExchangeRate: 1.12, paymentRateSource: 'typed',
    cashAccountId: `${workspaceId}_cash`, paymentMethod: 'bank_transfer',
    customerId, entityName: 'Bright Side Co',
    allocations: [{ documentId: 'inv-eur', documentType: 'invoice', amountCents: 10000 }],
  });
  const outcome = await run(db, paymentReceiveCommand, input);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));

  // EUR 100.00 cleared at the invoice rate 1.25 = 125.00; EUR 50.00 unapplied at the day rate 1.12 = 56.00.
  const customers = db.entries('customers').map(e => ({ ...e.data, id: e.id })) as Array<{ id: string; name: string }>;
  const invoices = db.entries('invoices').map(e => ({ ...e.data, id: e.id })) as never[];
  const payments = db.entries('payments').map(e => ({ ...e.data, id: e.id })) as never[];
  const [summary] = computeCustomerBalanceSummary(customers as never, invoices, payments, [], 'USD', '2026-12-31');
  const ledgerAr = db.entries('transactions')
    .filter(e => e.data.status === 'completed' && e.data.workspaceId === workspaceId)
    .flatMap(e => Array.isArray(e.data.lines) ? e.data.lines as Array<{ accountId?: string; amountCents?: number; baseAmountCents?: number }> : [])
    .filter(line => line.accountId === `${workspaceId}_ar`)
    .reduce((sum, line) => sum + (Number(line.baseAmountCents ?? line.amountCents) || 0), 0);
  let stored = 0;
  await db.runTransaction(async tx => {
    stored = (await prepareCustomerBalanceRefresh(db as never, tx as never, workspaceId, customerId))?.balanceCents ?? 0;
  });
  assert.deepEqual({ stored, summary: summary.balanceCents, ledgerAr }, { stored: -5600, summary: -5600, ledgerAr: -5600 });

  const paymentId = String((outcome as unknown as { data?: { paymentId?: string } }).data?.paymentId ?? '');
  assert.ok(paymentId, JSON.stringify(outcome));
  const voided = await run(db, paymentVoidCommand, { paymentId, date: '2026-11-16', reason: 'Undo the payment' });
  assert.equal(voided.ok, true, JSON.stringify(voided));
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 12500, 'undoing the payment restores the old foreign invoice');
});

test('reversing a credit refund restores the credit overlay and the stored customer balance', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  seedCustomer(db);
  seedInvoice(db, 'inv-refund');
  await issueCredit(db, 'cn-refund', 4000);

  const refund = await run(db, paymentCreditRefundCommand, {
    kind: 'customer', creditId: 'cn-refund', amountCents: 1500, cashAccountId: `${workspaceId}_cash`, date: '2026-11-20',
  });
  assert.equal(refund.ok, true, JSON.stringify(refund));
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 7500, 'the refunded credit reduces less');

  const transactionId = String((refund as unknown as { data?: { transactionId?: string } }).data?.transactionId ?? '');
  assert.ok(transactionId, JSON.stringify(refund));
  const reversed = await run(db, reverseJournalCommand, { id: transactionId, reversalDate: '2026-11-21' });
  assert.equal(reversed.ok, true, JSON.stringify(reversed));
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 6000, 'the credit is open for its full amount again');
});
