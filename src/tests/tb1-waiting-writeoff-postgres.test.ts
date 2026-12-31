/**
 * TB-21 waiting write-off (review P1): a write-off prepared but waiting for approval must not change
 * what settlement checks see. The posted row owns amountPaidCents, settledByRecordsCents,
 * settledByRecordsBaseCents and — since the TB-21 split — writtenOffCents, writtenOffBaseCents and
 * paidExcludesWriteOff (postedState DOCUMENT_BALANCE_FIELDS), so a payment drafted behind it still
 * sees the full posted amount open. Accepting the write-off settles AR for real; reversing it
 * restores the same open balance.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { openAmountCents } from '../lib/documentMath';
import { openBaseCents } from '../server/reports/partyReports';
import { reverseWriteOff } from '../server/services/badDebtService';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);
const date = '2026-10-01';
const tables = ['chartAccounts', 'customers', 'vendors', 'invoices', 'bills', 'creditNotes', 'payments', 'transactions', 'paymentAllocations',
  'numberingSeries', 'periodBalances', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys'];

describe('a waiting write-off does not reduce what is open (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const workspaceId = `tb1wo-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner = { uid: id('owner'), email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'TB-1 Write-off Books', members: [owner.uid],
      roles: {}, currency: 'USD', timezone: 'UTC', defaultAccountMappings: { ar: id('ar'), ap: id('ap') } });
    for (const [key, name, type, category] of [
      ['bank', 'Bank', 'asset', 'Cash'], ['ar', 'Receivables', 'asset', 'Receivables'],
      ['sales', 'Sales', 'income', 'Revenue'], ['baddebt', 'Bad Debt Expense', 'expense', 'Expense'],
      ['ap', 'Accounts Payable', 'liability', 'Payables'],
    ]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, code: key, name, type, category });
    }
    await live.doc(`numberingSeries/${workspaceId}_payment`).create({ workspaceId, type: 'payment', prefix: 'PAY-', nextNumber: 1, padding: 4 });

    const customerId = id('customer');
    await live.doc(`customers/${customerId}`).create({ id: customerId, workspaceId, name: 'Acme Design' });
    const invoiceId = id('invoice');
    await live.doc(`invoices/${invoiceId}`).create({ id: invoiceId, workspaceId, customerId, customerName: 'Acme Design',
      number: 'INV-1', date, dueDate: '2026-11-01', status: 'sent', currency: 'USD', exchangeRate: 1,
      amountCents: 10_000, amountPaidCents: 0, settledByRecordsCents: 0, settledByRecordsBaseCents: 0 });
    await live.doc(`transactions/${id('invoice-tx')}`).create({ id: id('invoice-tx'), workspaceId, date, status: 'posted',
      type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 10_000,
      lines: [{ accountId: id('ar'), amountCents: 10_000 }, { accountId: id('sales'), amountCents: -10_000 }],
      metadata: { type: 'invoice-accrual', invoiceId } });

    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const draft = live.forSandbox(sandbox.id);
    const change = (intent: SandboxReviewIntent) => reviewSandbox(request(owner), scope, intent, live);
    const add = (command: string, input: unknown) => change({ kind: 'add', command, input });
    // what the AR account holds in the posted journal, open invoices against settled ones
    const arHeld = async () => {
      const snap = await live.collection('transactions').where('workspaceId', '==', workspaceId).get();
      return snap.docs
        .filter(doc => doc.data().status !== 'void')
        .flatMap(doc => (doc.data().lines as Array<{ accountId?: string; amountCents?: number }> | undefined) || [])
        .filter(line => line.accountId === id('ar'))
        .reduce((sum, line) => sum + (Number(line.amountCents) || 0), 0);
    };
    const liveInvoice = async () => (await live.doc(`invoices/${invoiceId}`).get()).data();
    return { id, owner, draft, add, change, customerId, invoiceId, arHeld, liveInvoice };
  }

  const draftWriteOff = (f: Awaited<ReturnType<typeof setup>>) => f.add('invoice.writeoff',
    { invoiceId: f.invoiceId, badDebtAccountId: f.id('baddebt'), date: '2026-10-05', reason: 'Customer in liquidation' });

  test('a payment of the full amount is allowed while the write-off draft waits', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const written = await draftWriteOff(f);
    assert.equal(written.steps[0].state, 'pending', written.steps[0].failureReason || 'the write-off is only a draft');
    const waiting = (await f.draft.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(waiting?.writtenOffCents, 10_000, 'the waiting write-off shows in the overlay');

    const paid = await f.add('payment.receive', { customerId: f.customerId, entityName: 'Acme Design', amountCents: 10_000,
      paymentDate: '2026-10-06', cashAccountId: f.id('bank'),
      allocations: [{ documentId: f.invoiceId, documentType: 'invoice', amountCents: 10_000 }] });
    const receipt = paid.steps[1];
    assert.equal(receipt.state, 'pending', receipt.failureReason || 'the full payment is allowed behind the waiting write-off');
    assert.doesNotMatch(receipt.failureReason || '', /left to pay|nothing (is )?due/i);

    const posted = await f.liveInvoice();
    assert.equal(openAmountCents(posted as never), 10_000, 'the posted invoice still shows 100.00 open');
    assert.ok(!posted?.writtenOffCents, 'nothing was written off in the posted books');

    const accepted = await f.change({ kind: 'accept', stepIds: [receipt.id], revision: paid.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.ok(accepted.accepted.includes(receipt.id), 'the payment is accepted alone, without the waiting write-off');
    const finalInvoice = await f.liveInvoice();
    assert.equal(finalInvoice?.amountPaidCents, 10_000);
    assert.equal(finalInvoice?.status, 'paid');
    assert.ok(!finalInvoice?.writtenOffCents, 'the waiting write-off never landed');
    assert.equal(openAmountCents(finalInvoice as never), 0);
  });

  test('accepting the write-off settles AR for real; reversing it restores the open balance', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const written = await draftWriteOff(f);
    const accepted = await f.change({ kind: 'accept', stepIds: [written.steps[0].id], revision: written.revision });
    assert.equal(accepted.outcome, 'accepted');

    const settled = await f.liveInvoice();
    assert.equal(settled?.writtenOffCents, 10_000, 'the accepted write-off stands in the posted books');
    assert.equal(settled?.paidExcludesWriteOff, true, 'the TB-21 split marker is stored with it');
    assert.equal(openAmountCents(settled as never), 0, 'nothing is open on the document');
    assert.equal(openBaseCents(settled as never, 'USD'), 0, 'nothing is open in the reports either');
    assert.equal(await f.arHeld(), 0, 'AR no longer holds the written-off charge');

    await reverseWriteOff(live, { workspaceId: settled!.workspaceId as string, invoiceId: f.invoiceId, uid: f.owner.uid, email: f.owner.email, date: '2026-10-20' });
    const reopened = await f.liveInvoice();
    assert.equal(Number(reopened?.writtenOffCents) || 0, 0, 'the reversal clears the write-off');
    assert.equal(openAmountCents(reopened as never), 10_000, 'the full amount is due again');
    assert.equal(await f.arHeld(), 10_000, 'AR holds the charge again');
  });
});
