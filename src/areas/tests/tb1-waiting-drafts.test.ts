/**
 * TB-1 (#2086): a credit prepared but waiting for approval must not reduce what is open.
 *
 * Invoice 452.99 open, a credit note of 108.86 waiting as a draft to be applied, then a payment of 452.99.
 * The payment is allowed and the invoice screen and payment check both show 452.99 open. With the same
 * waiting draft, refunding the 108.86 credit is also allowed because the credit is still open on the books.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { openSandbox, previewSandboxSelection, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { openAmountCents } from '../lib/documentMath';

const url = process.env.LF_TEST_DATABASE_URL;
const request = (user: RequestUser): UserRequest => ({ user } as UserRequest);
const date = '2026-10-01';
const tables = ['chartAccounts', 'customers', 'vendors', 'invoices', 'bills', 'creditNotes', 'payments', 'transactions', 'paymentAllocations',
  'numberingSeries', 'periodBalances', 'documents', 'notifications', 'auditLogs', 'idempotencyKeys'];

test('invoice screen and settlement checks share one open amount function', () => {
  const invoice = { amountCents: 45_299, amountPaidCents: 0 };
  assert.equal(openAmountCents(invoice), 45_299, 'the live invoice shows 452.99 open');
  const screen = readFileSync('src/components/sales/InvoiceRecordPage.tsx', 'utf8');
  assert.match(screen, /import \{[^}]*\bopenAmountCents\b[^}]*\} from '\.\.\/\.\.\/lib\/documentMath'/);
  assert.match(screen, /openAmountCents\(invoice\)/);
  const checks = ['src/server/services/paymentService.ts', 'src/server/services/paymentApplyService.ts', 'src/server/services/creditService.ts']
    .map(path => readFileSync(path, 'utf8'));
  for (const source of checks) assert.match(source, /openAmountCents\(/);
});

describe('TB-1 waiting drafts do not reduce what is open (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext, opts: { invoiceStatus?: 'sent' | 'draft' } = {}) {
    const workspaceId = `tb1-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner = { uid: id('owner'), email: 'owner@example.test' };
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner.uid, name: 'TB-1 Books', members: [owner.uid],
      roles: {}, currency: 'USD', timezone: 'UTC', defaultAccountMappings: { ar: id('ar'), ap: id('ap') } });
    for (const [key, name, type, category] of [
      ['bank', 'Bank', 'asset', 'Cash'], ['ar', 'Receivables', 'asset', 'Receivables'],
      ['sales', 'Sales', 'income', 'Revenue'], ['returns', 'Sales Returns', 'income', 'Returns'],
      ['ap', 'Accounts Payable', 'liability', 'Payables'], ['expense', 'Supplies', 'expense', 'Expenses'],
    ]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, code: key, name, type, category });
    }
    await live.doc(`numberingSeries/${workspaceId}_payment`).create({ workspaceId, type: 'payment', prefix: 'PAY-', nextNumber: 1, padding: 4 });

    const customerId = id('customer');
    await live.doc(`customers/${customerId}`).create({ id: customerId, workspaceId, name: 'Acme Design' });
    const invoiceId = id('invoice');
    await live.doc(`invoices/${invoiceId}`).create({ id: invoiceId, workspaceId, customerId, customerName: 'Acme Design',
      number: 'INV-1', date, dueDate: '2026-11-01', status: opts.invoiceStatus || 'sent', currency: 'USD', exchangeRate: 1,
      amountCents: 45_299, amountPaidCents: 0, settledByRecordsCents: 0, settledByRecordsBaseCents: 0 });
    if ((opts.invoiceStatus || 'sent') !== 'draft') {
      await live.doc(`transactions/${id('invoice-tx')}`).create({ id: id('invoice-tx'), workspaceId, date, status: 'posted',
        type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 45_299,
        lines: [{ accountId: id('ar'), amountCents: 45_299 }, { accountId: id('sales'), amountCents: -45_299 }],
        metadata: { type: 'invoice-accrual', invoiceId } });
    }

    const vendorId = id('vendor');
    await live.doc(`vendors/${vendorId}`).create({ id: vendorId, workspaceId, name: 'Paper Co' });
    const billId = id('bill');
    await live.doc(`bills/${billId}`).create({ id: billId, workspaceId, vendorId, vendorName: 'Paper Co',
      number: 'B-1', date, dueDate: '2026-11-01', status: 'pending', currency: 'USD', exchangeRate: 1,
      amountCents: 600_000, amountPaidCents: 0, splits: [{ accountId: id('expense'), amountCents: 600_000 }],
      metadata: { approval: { state: 'awaiting', thresholdCents: 500_000, requestedBy: owner.uid, requestedAt: '2026-10-01T00:00:00.000Z' } } });

    const creditId = id('credit');
    await live.doc(`creditNotes/${creditId}`).create({ id: creditId, workspaceId, customerId, customerName: 'Acme Design',
      invoiceId, number: 'CN-1', date, status: 'open', currency: 'USD', exchangeRate: 1,
      amountCents: 10_886, remainingCents: 10_886, refundedCents: 0 });
    await live.doc(`transactions/${id('credit-tx')}`).create({ id: id('credit-tx'), workspaceId, date, status: 'posted',
      type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 10_886,
      lines: [{ accountId: id('ar'), amountCents: -10_886 }, { accountId: id('returns'), amountCents: 10_886 }],
      metadata: { type: 'credit-note-issuance', creditNoteId: creditId } });

    const sandbox = await openSandbox(request(owner), workspaceId, live);
    const scope = { workspaceId, sandboxId: sandbox.id };
    const draft = live.forSandbox(sandbox.id);
    const change = (intent: SandboxReviewIntent) => reviewSandbox(request(owner), scope, intent, live);
    const add = (command: string, input: unknown) => change({ kind: 'add', command, input });
    return { id, scope, owner, draft, add, change, customerId, invoiceId, creditId, vendorId, billId };
  }

  const draftCreditApply = (f: Awaited<ReturnType<typeof setup>>) => f.add('payment.creditapply',
    { kind: 'customer', creditId: f.creditId, documentId: f.invoiceId, amountCents: 10_886, date: '2026-10-05' });

  test('a payment of 452.99 is allowed while the credit draft waits; the draft does not reduce what is open', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const applied = await draftCreditApply(f);
    assert.equal(applied.steps[0].state, 'pending', applied.steps[0].failureReason || 'the credit application is only a draft');
    const waiting = (await f.draft.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(waiting?.amountPaidCents, 10_886, 'the waiting draft shows in the overlay, but not in what is open');

    const paid = await f.add('payment.receive', { customerId: f.customerId, entityName: 'Acme Design', amountCents: 45_299,
      paymentDate: '2026-10-06', cashAccountId: f.id('bank'),
      allocations: [{ documentId: f.invoiceId, documentType: 'invoice', amountCents: 45_299 }] });
    const receipt = paid.steps[1];
    assert.equal(receipt.state, 'pending', receipt.failureReason || 'the full payment 452.99 is allowed');
    assert.doesNotMatch(receipt.failureReason || '', /344\.13|left to pay/);

    const liveInvoice = (await live.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(openAmountCents(liveInvoice as never), 45_299, 'the invoice screen still shows 452.99 open');

    const accepted = await f.change({ kind: 'accept', stepIds: [receipt.id], revision: paid.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.ok(accepted.accepted.includes(receipt.id), 'the full payment is accepted alone, without the waiting credit step');
    const finalInvoice = (await live.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(finalInvoice?.amountPaidCents, 45_299);
    assert.equal(finalInvoice?.status, 'paid');
    assert.equal(openAmountCents(finalInvoice as never), 0);
  });

  test('refunding 108.86 on the credit is allowed while a credit-application draft waits', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const applied = await draftCreditApply(f);
    assert.equal(applied.steps[0].state, 'pending', applied.steps[0].failureReason || 'the credit application is only a draft');
    const refunded = await f.add('payment.creditrefund',
      { kind: 'customer', creditId: f.creditId, amountCents: 10_886, cashAccountId: f.id('bank'), date: '2026-10-06' });
    const refund = refunded.steps[1];
    assert.equal(refund.state, 'pending', refund.failureReason || 'the credit is still open on the books while the application waits');

    const accepted = await f.change({ kind: 'accept', stepIds: [refund.id], revision: refunded.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.ok(accepted.accepted.includes(refund.id), 'the refund is accepted alone, without the waiting application step');
    const finalCredit = (await live.doc(`creditNotes/${f.creditId}`).get()).data();
    assert.equal(finalCredit?.remainingCents, 0);
    assert.equal(finalCredit?.refundedCents, 10_886);
  });

  test('an apply of a payment a waiting receive creates needs the receive; it is not accepted alone', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const received = await f.add('payment.receive', { customerId: f.customerId, entityName: 'Acme Design', amountCents: 20_000,
      paymentDate: '2026-10-06', cashAccountId: f.id('bank'), allocations: [] });
    const receive = received.steps[0];
    assert.equal(receive.state, 'pending', receive.failureReason || 'the unapplied receipt is only a draft');
    const paymentId = receive.preview.allocatedIds['payments:0'];
    assert.ok(paymentId, 'the draft receipt names the payment it creates');

    const applied = await f.add('payment.apply', { paymentId, date: '2026-10-07',
      allocations: [{ documentId: f.invoiceId, documentType: 'invoice', amountCents: 20_000 }] });
    const apply = applied.steps.find(step => step.command === 'payment.apply')!;
    assert.equal(apply.state, 'pending', apply.failureReason || 'the apply sees the draft payment');

    const selection = await previewSandboxSelection(request(f.owner), f.scope, { stepIds: [apply.id] }, live);
    assert.deepEqual(selection.plan?.selected?.stepIds, [receive.id, apply.id], 'selecting the apply includes the receipt that creates its payment');
    assert.deepEqual(selection.plan?.selected?.prerequisiteIds, [receive.id]);

    const accepted = await f.change({ kind: 'accept', stepIds: [apply.id], revision: applied.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.ok(accepted.accepted.includes(apply.id));
    assert.ok(accepted.accepted.includes(receive.id), 'the apply cannot be accepted without the receipt');
    const savedPayment = (await live.doc(`payments/${paymentId}`).get()).data();
    assert.equal(savedPayment?.amountCents, 20_000);
    const savedInvoice = (await live.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(savedInvoice?.amountPaidCents, 20_000);
  });

  test('an invoice update from draft to sent stays in the overlay for the payment behind it', { timeout: 20_000 }, async t => {
    const f = await setup(t, { invoiceStatus: 'draft' });
    const updated = await f.add('invoice.update', { id: f.invoiceId, data: { status: 'sent' } });
    assert.equal(updated.steps[0].state, 'pending', updated.steps[0].failureReason || 'the draft invoice can be sent');
    const sent = (await f.draft.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(sent?.status, 'sent', 'the waiting invoice update shows the invoice as sent');

    const paid = await f.add('payment.receive', { customerId: f.customerId, entityName: 'Acme Design', amountCents: 45_299,
      paymentDate: '2026-10-06', cashAccountId: f.id('bank'),
      allocations: [{ documentId: f.invoiceId, documentType: 'invoice', amountCents: 45_299 }] });
    const receipt = paid.steps.find(step => step.command === 'payment.receive')!;
    assert.equal(receipt.state, 'pending', receipt.failureReason || 'the payment sees the invoice as sent, not the posted draft');

    const accepted = await f.change({ kind: 'accept', stepIds: [updated.steps[0].id, receipt.id], revision: paid.revision });
    assert.equal(accepted.outcome, 'accepted');
    const finalInvoice = (await live.doc(`invoices/${f.invoiceId}`).get()).data();
    assert.equal(finalInvoice?.status, 'paid');
    assert.equal(finalInvoice?.amountPaidCents, 45_299);
  });

  test('a bill approval stays in the overlay for the payment behind it', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    const approved = await f.add('bill.update', { id: f.billId, data: { status: 'approved' } });
    assert.equal(approved.steps[0].state, 'pending', approved.steps[0].failureReason || 'the held bill can be approved');
    const held = (await f.draft.doc(`bills/${f.billId}`).get()).data();
    assert.equal(held?.status, 'approved', 'the waiting bill update shows the bill as approved');

    const paid = await f.add('payment.receive', { vendorId: f.vendorId, entityName: 'Paper Co', amountCents: 600_000,
      paymentDate: '2026-10-06', cashAccountId: f.id('bank'),
      allocations: [{ documentId: f.billId, documentType: 'bill', amountCents: 600_000 }] });
    const receipt = paid.steps.find(step => step.command === 'payment.receive')!;
    assert.equal(receipt.state, 'pending', receipt.failureReason || 'the payment sees the approved bill, not the posted held bill');

    const accepted = await f.change({ kind: 'accept', stepIds: [approved.steps[0].id, receipt.id], revision: paid.revision });
    assert.equal(accepted.outcome, 'accepted');
    const finalBill = (await live.doc(`bills/${f.billId}`).get()).data();
    assert.equal(finalBill?.status, 'paid');
    assert.equal(finalBill?.amountPaidCents, 600_000);
  });
});
