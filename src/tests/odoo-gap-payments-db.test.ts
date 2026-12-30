/**
 * Odoo-inspired payment/reconciliation gaps, proven against real PostgreSQL.
 *
 * Odoo references (concepts only; no Odoo code copied):
 * - `test_account_move_reconcile.py` — reconcile atomicity, FX on partial/full
 *   payments, residual assertions.
 * - `test_account_payment_register.py` — grouped payment with credit note and
 *   write-off; overpayment keep-open.
 * - `test_account_payment.py` — payment move sync (ledger + event agreement).
 * - `test_account_lock_exception.py` — hard lock date cannot be bypassed.
 * - `test_company_branch.py` — multi-company isolation.
 * - `test_account_payment_duplicate.py` — duplicate payment prevention.
 *
 * LedgerFlow differences from Odoo, pinned here rather than "fixed":
 * - A per-document overpayment is refused; the excess of a payment over its
 *   allocations waits as an unapplied advance (Customer Deposits).
 * - Write-off is a separate operation (`writeOffInvoice`), not a payment
 *   difference-handling mode.
 *
 * Hand-worked figures (USD books unless stated):
 * - T1: invoice 10,000.00; two racing payments of 6,000.00 → one commits,
 *   the other is refused (remaining 4,000.00); paid = 6,000.00.
 * - T3: invoice 10,000.00 = payment 5,000.00 + credit 2,000.00 + write-off
 *   3,000.00; Σ allocation rows = 10,000.00 = amountPaidCents + writtenOffCents; status paid.
 * - T4: INV-A €100.01 and INV-B €200.02 at 1.10, paid together at 1.1234.
 *   Cleared = round(100.01 x 1.10) + round(200.02 x 1.10) = 110.01 + 220.02
 *   = 330.03; settled = round(300.03 x 1.1234) = round(337.053702) = 337.05;
 *   FX = +7.02 (receivable gain). Largest-remainder split must keep
 *   sum(rows) = totals exactly (234 + 468 = 702).
 * - T6: payment 15,000.00 on a 10,000.00 invoice → 5,000.00 unapplied;
 *   applied to a second 5,000.00 invoice → deposits net 0.
 *
 * Isolation: all tests share one workspace (accounts are seeded once), but
 * each test creates and asserts only on its own invoices/credits/payments.
 * No test depends on another test's data or on execution order.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { setCredit } from './helpers/creditFixtures';
import { fakeRequest } from './helpers/commandTestUtils';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Odoo gap: payment integrity on real PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_gap_${suffix}`;
  const wsOther = `ws_gapother_${suffix}`;
  let db: import('../server/db/pgFirestore').Firestore;
  let svc: typeof import('../server/services/paymentService');
  let credits: typeof import('../server/services/creditService');
  let badDebt: typeof import('../server/services/badDebtService');
  let voids: typeof import('../server/services/paymentVoidService');
  let ledger: typeof import('../server/services/allocationLedger');
  const id = (s: string) => `${ws}_${s}`;
  const idO = (s: string) => `${wsOther}_${s}`;

  const account = (key: string, name: string, type: string, category = '') =>
    db.collection('chartAccounts').doc(id(key)).set({ workspaceId: ws, uid: 'owner-1', name, type, category });
  const invoice = (key: string, amountCents: number, extra: Record<string, unknown> = {}) =>
    db.collection('invoices').doc(id(key)).set({
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', customerName: 'Acme', number: key,
      date: '2026-10-01', dueDate: '2026-10-31', status: 'sent', currency: 'USD',
      amountCents, amountPaidCents: 0, arAccountId: id('ar'), ...extra,
    });
  const receive = (amountCents: number, allocations: Array<[string, number]>, extra: Record<string, unknown> = {}) => ({
    workspaceId: ws, uid: 'owner-1', paymentDate: '2026-10-15', amountCents,
    cashAccountId: id('bank'), customerId: 'acme', entityName: 'Acme',
    allocations: allocations.map(([doc, cents]) => ({ documentId: id(doc), documentType: 'invoice' as const, amountCents: cents })),
    ...extra,
  });
  const doc = async (key: string) => (await db.collection('invoices').doc(id(key)).get()).data()!;
  const rowsOf = async (key: string) => ledger.allocationsOf(db, null, ws, id(key));
  const txsIn = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data());

  before(async () => {
    process.env.DATABASE_URL = url;
    svc = await import('../server/services/paymentService');
    credits = await import('../server/services/creditService');
    badDebt = await import('../server/services/badDebtService');
    voids = await import('../server/services/paymentVoidService');
    ledger = await import('../server/services/allocationLedger');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Gap', currency: 'USD', members: ['owner-1'], timezone: 'UTC' });
    await db.collection('workspaces').doc(wsOther).set({ uid: 'owner-2', name: 'Other', currency: 'USD', members: ['owner-2'], timezone: 'UTC' });
    await account('bank', 'Bank', 'asset', 'Cash');
    await account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    await account('fx', 'Exchange gain/loss', 'income', 'Rounding Differences');
    await account('bad', 'Bad Debt Expense', 'expense', 'Operating Expenses');
    await account('deposits', 'Customer Deposits', 'liability', 'Customer Deposits');
    await db.collection('chartAccounts').doc(idO('bank')).set({ workspaceId: wsOther, uid: 'owner-2', name: 'Bank', type: 'asset', category: 'Cash' });
    await db.collection('chartAccounts').doc(idO('ar')).set({ workspaceId: wsOther, uid: 'owner-2', name: 'A/R', type: 'asset', category: 'Receivables' });
    await db.collection('invoices').doc(idO('INV-O')).set({
      workspaceId: wsOther, uid: 'owner-2', customerId: 'acme', customerName: 'Acme', number: 'INV-O',
      date: '2026-10-01', dueDate: '2026-10-31', status: 'sent', currency: 'USD',
      amountCents: 10000, amountPaidCents: 0, arAccountId: idO('ar'),
    });
    await invoice('INV-RACE', 10000);
    await invoice('INV-COMB', 10000);
    await invoice('INV-LOCK', 5000);
    await invoice('INV-OVER', 10000);
    await invoice('INV-OVER2', 5000);
    await invoice('INV-A', 10001, { currency: 'EUR', exchangeRate: 1.1 });
    await invoice('INV-B', 20002, { currency: 'EUR', exchangeRate: 1.1 });
    await invoice('INV-C', 10001, { currency: 'EUR', exchangeRate: 1.1 });
    await invoice('INV-D', 3333, { currency: 'EUR', exchangeRate: 1.1 });
    await invoice('INV-E', 3333, { currency: 'EUR', exchangeRate: 1.1 });
    await invoice('INV-F', 3333, { currency: 'EUR', exchangeRate: 1.1 });
    await setCredit(db, 'creditNotes', id('CN-COMB'), {
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', number: 'CN-COMB', date: '2026-10-05',
      status: 'open', currency: 'USD', amountCents: 2000, remainingCents: 2000,
    });
  });

  after(async () => {
    for (const table of ['paymentAllocations', 'allocationOperations', 'idempotencyKeys', 'transactions', 'payments', 'invoices', 'creditNotes', 'chartAccounts', 'auditLogs', 'numberingSeries', 'outboxEvents', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id in ($1, $2) or id in ($1, $2)`, [ws, wsOther]).catch(() => undefined);
    }
    await db.terminate();
  });

  test('T1: two racing payments on one invoice — exactly one commits, no overpayment', async () => {
    const results = await Promise.allSettled([
      svc.createPaymentAtomic(db, receive(6000, [['INV-RACE', 6000]])),
      svc.createPaymentAtomic(db, receive(6000, [['INV-RACE', 6000]])),
    ]);
    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, JSON.stringify(results.map(r => r.status)));
    assert.equal(rejected.length, 1);
    assert.match(String((rejected[0] as PromiseRejectedResult).reason.message), /Overpayment not allowed/);
    const inv = await doc('INV-RACE');
    assert.equal(inv.amountPaidCents, 6000, 'paid is exactly one payment, not 12,000');
    assert.equal(inv.status, 'partially_paid');
    const rows = await rowsOf('INV-RACE');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amountCents, 6000);
    // the losing payment left no payment record and no journal entry
    const payments = await db.collection('payments').where('workspaceId', '==', ws).get();
    const racePayments = payments.docs.filter(d => ((d.data() as { allocations?: Array<{ documentId: string }> }).allocations || []).some(a => a.documentId === id('INV-RACE')));
    assert.equal(racePayments.length, 1, 'exactly one payment record for the race');
    const winner = (fulfilled[0] as PromiseFulfilledResult<{ transactionId: string }>).value;
    const winnerEntry = (await db.collection('transactions').doc(winner.transactionId).get()).data()!;
    assert.equal((winnerEntry.lines as Array<{ amountCents: number }>).reduce((s, l) => s + l.amountCents, 0), 0, 'the winning entry is balanced');
    assert.equal((await rowsOf('INV-RACE')).length, 1, 'exactly one allocation row for the race');
  });

  test('T2: cross-workspace settlement is refused and writes nothing in either workspace', async () => {
    // this test's own credit, so it does not depend on T3's CN-COMB state
    await setCredit(db, 'creditNotes', id('CN-XWS'), {
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', number: 'CN-XWS', date: '2026-10-05',
      status: 'open', currency: 'USD', amountCents: 1000, remainingCents: 1000,
    });
    const beforeOther = (await db.collection('invoices').doc(idO('INV-O')).get()).data()!;
    await assert.rejects(
      svc.createPaymentAtomic(db, {
        workspaceId: ws, uid: 'owner-1', paymentDate: '2026-10-15', amountCents: 1000,
        cashAccountId: id('bank'), customerId: 'acme', entityName: 'Acme',
        allocations: [{ documentId: idO('INV-O'), documentType: 'invoice', amountCents: 1000 }],
      }),
      /not found/i,
    );
    await assert.rejects(
      credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: 'owner-1', creditId: id('CN-XWS'), documentId: idO('INV-O'), amountCents: 1000, date: '2026-10-15' }),
      (err: Error & { status?: number }) => err.status === 404,
    );
    await assert.rejects(
      badDebt.writeOffInvoice(db, { workspaceId: ws, uid: 'owner-1', invoiceId: idO('INV-O'), date: '2026-10-15' }),
      (err: Error & { status?: number }) => err.status === 404,
    );
    const afterOther = (await db.collection('invoices').doc(idO('INV-O')).get()).data()!;
    assert.equal(afterOther.amountPaidCents, beforeOther.amountPaidCents, 'the other workspace is untouched');
    const otherRows = await ledger.allocationsOf(db, null, wsOther, idO('INV-O'));
    assert.equal(otherRows.length, 0, 'no allocation rows in the other workspace');
    // and no payment record in this workspace allocates the other workspace's invoice
    const payments = await db.collection('payments').where('workspaceId', '==', ws).get();
    const stray = payments.docs.filter(d => ((d.data() as { allocations?: Array<{ documentId: string }> }).allocations || []).some(a => a.documentId === idO('INV-O')));
    assert.equal(stray.length, 0, 'no stray payment records');
  });

  test('T3: payment + credit + write-off on one invoice — Σ rows = amountPaidCents + writtenOffCents, status paid', async () => {
    await svc.createPaymentAtomic(db, receive(5000, [['INV-COMB', 5000]]));
    await credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: 'owner-1', creditId: id('CN-COMB'), documentId: id('INV-COMB'), amountCents: 2000, date: '2026-10-12' });
    let inv = await doc('INV-COMB');
    assert.equal(inv.amountPaidCents, 7000);
    assert.equal(inv.status, 'partially_paid');
    await badDebt.writeOffInvoice(db, { workspaceId: ws, uid: 'owner-1', invoiceId: id('INV-COMB'), date: '2026-10-15' });
    inv = await doc('INV-COMB');
    assert.equal(inv.amountPaidCents, 7000, '5,000 + 2,000 paid; the 3,000 written off is separate');
    assert.equal(inv.writtenOffCents, 3000);
    assert.equal(inv.status, 'paid');
    const rows = await rowsOf('INV-COMB');
    // rows are in date order (credit 10-12, payment 10-15, write-off 10-15)
    assert.deepEqual(rows.map(r => [r.kind, r.amountCents]).sort(), [
      ['credit', 2000], ['payment', 5000], ['write_off', 3000],
    ]);
    assert.equal(rows.reduce((s, r) => s + r.amountCents, 0), inv.amountPaidCents + inv.writtenOffCents, 'the ledger rows agree with paid plus written off');
    // every journal entry in the workspace is balanced
    for (const t of await txsIn()) {
      assert.equal((t.lines as Array<{ amountCents: number }>).reduce((s, l) => s + l.amountCents, 0), 0, `entry ${t.id} is balanced`);
    }
  });

  test('T4: multi-invoice FX payment — journal balanced, Σ row FX = entry FX line', async () => {
    // €300.03 at 1.10 cleared = 330.03; settled at 1.1234 = 337.05; FX +7.02
    const result = await svc.createPaymentAtomic(db, receive(30003, [['INV-A', 10001], ['INV-B', 20002]], { paymentExchangeRate: 1.1234 }));
    const entry = (await db.collection('transactions').doc(result.transactionId).get()).data()!;
    const lines = entry.lines as Array<{ accountId: string; amountCents: number }>;
    assert.equal(lines.reduce((s, l) => s + l.amountCents, 0), 0, 'the payment entry is balanced');
    const byAccount = new Map<string, number>();
    for (const l of lines) byAccount.set(l.accountId, (byAccount.get(l.accountId) || 0) + l.amountCents);
    assert.equal(byAccount.get(id('bank')), 33705, 'cash in at the settlement rate');
    const fxLine = lines.find(l => l.accountId === id('fx'));
    assert.ok(fxLine, 'an FX line is posted');
    assert.equal(Math.abs(fxLine.amountCents), 702, 'FX gain 7.02');
    const rowsA = await rowsOf('INV-A');
    const rowsB = await rowsOf('INV-B');
    assert.equal(rowsA.length, 1);
    assert.equal(rowsB.length, 1);
    assert.equal(rowsA[0].baseClearedCents + rowsB[0].baseClearedCents, 33003, 'cleared splits to the total exactly');
    assert.equal(rowsA[0].baseSettledCents + rowsB[0].baseSettledCents, 33705, 'settled splits to the total exactly');
    assert.equal(rowsA[0].realizedFxCents + rowsB[0].realizedFxCents, 702, 'sum row FX = the entry FX line');
    assert.equal((await doc('INV-A')).amountPaidCents, 10001);
    assert.equal((await doc('INV-B')).amountPaidCents, 20002);
  });

  test('T4b: three-invoice FX split — largest remainder keeps sum(rows) = the cash line', async () => {
    // EUR 99.99 at 1.10 cleared = 3 x round(33.33 x 1.10) = 3 x 36.66 = 109.98; settled at 1.1234 =
    // round(99.99 x 1.1234) = round(112.328766) = 112.33. Exact settled shares are
    // 37.443 each: floors sum to 112.32, one cent short — largest remainder gives the
    // extra cent to one row (37.45 / 37.45 / 37.44). A floor split would leave
    // sum(rows) = 112.32 against a 112.33 cash line.
    const result = await svc.createPaymentAtomic(db, receive(9999, [['INV-D', 3333], ['INV-E', 3333], ['INV-F', 3333]], { paymentExchangeRate: 1.1234 }));
    const entry = (await db.collection('transactions').doc(result.transactionId).get()).data()!;
    const lines = entry.lines as Array<{ accountId: string; amountCents: number }>;
    assert.equal(lines.reduce((s, l) => s + l.amountCents, 0), 0, 'the payment entry is balanced');
    const cash = lines.find(l => l.accountId === id('bank'))!.amountCents;
    assert.equal(cash, 11233, 'cash in at the settlement rate');
    const settled = (await rowsOf('INV-D'))[0].baseSettledCents
      + (await rowsOf('INV-E'))[0].baseSettledCents
      + (await rowsOf('INV-F'))[0].baseSettledCents;
    assert.equal(settled, cash, 'sum of settled rows = the cash line, to the cent');
    const cleared = (await rowsOf('INV-D'))[0].baseClearedCents
      + (await rowsOf('INV-E'))[0].baseClearedCents
      + (await rowsOf('INV-F'))[0].baseClearedCents;
    assert.equal(cleared, 10998, 'sum of cleared rows = 3 x round(33.33 x 1.10)');
  });

  test('T5: a locked period refuses payment, apply, credit, write-off and void — with zero writes', async () => {
    // this test's own fixtures: a 2,000 credit and a second invoice, so the lock
    // assertions cannot pass because of another test's exhausted credit
    await invoice('INV-LOCK2', 5000);
    await setCredit(db, 'creditNotes', id('CN-LOCK'), {
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', number: 'CN-LOCK', date: '2026-10-05',
      status: 'open', currency: 'USD', amountCents: 2000, remainingCents: 2000,
    });
    // the credit is valid: 1,000 applies while the period is open
    await credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: 'owner-1', creditId: id('CN-LOCK'), documentId: id('INV-LOCK2'), amountCents: 1000, date: '2026-10-12' });
    assert.equal((await doc('INV-LOCK2')).amountPaidCents, 1000, 'the credit applies when the period is open');
    // a live payment to void later (dated before the lock)
    const live = await svc.createPaymentAtomic(db, receive(1000, [['INV-LOCK', 1000]]));
    const lockRowsBefore = (await rowsOf('INV-LOCK')).length;
    const lock2RowsBefore = (await rowsOf('INV-LOCK2')).length;
    await db.collection('workspaces').doc(ws).update({ lockDate: '2026-10-31' });
    const locked = (err: unknown) => /locked|closed/i.test(err instanceof Error ? err.message : String(err));
    await assert.rejects(svc.createPaymentAtomic(db, receive(1000, [['INV-LOCK', 1000]])), locked);
    await assert.rejects(
      svc.applyUnappliedPayment(db, { workspaceId: ws, uid: 'owner-1', paymentId: live.paymentId, allocations: [{ documentId: id('INV-LOCK'), documentType: 'invoice', amountCents: 1000 }], date: '2026-10-20' }),
      locked,
    );
    // the remaining 1,000 of CN-LOCK is still valid — only the lock can refuse it
    await assert.rejects(
      credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: 'owner-1', creditId: id('CN-LOCK'), documentId: id('INV-LOCK2'), amountCents: 1000, date: '2026-10-20' }),
      (err: Error & { status?: number }) => err.status === 409 && /locked|closed/i.test(err.message),
    );
    await assert.rejects(badDebt.writeOffInvoice(db, { workspaceId: ws, uid: 'owner-1', invoiceId: id('INV-LOCK'), date: '2026-10-20' }), locked);
    await assert.rejects(voids.voidPayment(db, { workspaceId: ws, uid: 'owner-1', paymentId: live.paymentId, date: '2026-10-20' }), locked);
    // per-document proof that nothing was written (order-independent)
    assert.equal((await doc('INV-LOCK')).amountPaidCents, 1000, 'the invoice is unchanged');
    assert.equal((await doc('INV-LOCK2')).amountPaidCents, 1000, 'the second invoice is unchanged');
    assert.equal((await rowsOf('INV-LOCK')).length, lockRowsBefore, 'no new rows for INV-LOCK');
    assert.equal((await rowsOf('INV-LOCK2')).length, lock2RowsBefore, 'no new rows for INV-LOCK2');
    const payment = (await db.collection('payments').doc(live.paymentId).get()).data()!;
    assert.notEqual(payment.status, 'void', 'the payment is not voided');
    await db.collection('workspaces').doc(ws).update({ lockDate: null });
  });

  test('T6: overpayment waits unapplied, then applies; deposits net to zero', async () => {
    const result = await svc.createPaymentAtomic(db, receive(15000, [['INV-OVER', 10000]]));
    assert.equal(result.payment.unappliedCents, 5000, '5,000.00 waits unapplied');
    assert.equal((await doc('INV-OVER')).status, 'paid');
    const applied = await svc.applyUnappliedPayment(db, {
      workspaceId: ws, uid: 'owner-1', paymentId: result.paymentId,
      allocations: [{ documentId: id('INV-OVER2'), documentType: 'invoice', amountCents: 5000 }],
      date: '2026-10-20',
    });
    assert.equal(applied.appliedCents, 5000);
    assert.equal(applied.unappliedCents, 0);
    assert.equal((await doc('INV-OVER2')).status, 'paid');
    const rows = await rowsOf('INV-OVER2');
    assert.deepEqual(rows.map(r => [r.kind, r.amountCents]), [['advance_application', 5000]]);
    // the deposits account: −5,000 on receipt, +5,000 on application → 0
    const depositsBalance = (await txsIn())
      .flatMap(t => (t.lines as Array<{ accountId: string; amountCents: number }>))
      .filter(l => l.accountId === id('deposits'))
      .reduce((s, l) => s + l.amountCents, 0);
    assert.equal(depositsBalance, 0, 'Customer Deposits nets to zero after application');
  });

  test('T7: payment command stages exactly one outbox event; a failing outbox writer rolls the ledger back', async () => {
    const { paymentReceiveCommand } = await import('../server/commands/payments');
    const { runRegisteredCommand } = await import('../server/utils/commandExecutor');
    await invoice('INV-EVT', 4000);
    const input = {
      workspaceId: ws, amountCents: 4000, paymentDate: '2026-10-15',
      cashAccountId: id('bank'), customerId: 'acme', entityName: 'Acme',
      allocations: [{ documentId: id('INV-EVT'), documentType: 'invoice', amountCents: 4000 }],
    };
    const aborted = await runRegisteredCommand(
      fakeRequest({ uid: 'owner-1', email: 'owner@example.test' }, input, `idem_abort_${suffix}`),
      { definition: paymentReceiveCommand, workspaceId: ws, input },
      { getDb: () => db as never, checkCapacity: async () => {}, outboxWriter: () => { throw new Error('abort-after-ledger-write'); } },
    );
    assert.equal(aborted.ok, false);
    assert.equal((await doc('INV-EVT')).amountPaidCents, 0, 'the invoice is unpaid after the abort');
    assert.equal((await rowsOf('INV-EVT')).length, 0, 'no allocation rows after the abort');
    assert.equal((await db.collection('outboxEvents').where('workspaceId', '==', ws).where('type', '==', 'payment.received').get()).docs.length, 0, 'no event staged');

    const committed = await runRegisteredCommand(
      fakeRequest({ uid: 'owner-1', email: 'owner@example.test' }, input, `idem_ok_${suffix}`),
      { definition: paymentReceiveCommand, workspaceId: ws, input },
      { getDb: () => db as never, checkCapacity: async () => {} },
    );
    assert.equal(committed.ok, true, JSON.stringify(committed));
    assert.equal((await doc('INV-EVT')).amountPaidCents, 4000);
    const events = await db.collection('outboxEvents').where('workspaceId', '==', ws).where('type', '==', 'payment.received').get();
    assert.equal(events.docs.length, 1, 'exactly one payment.received event');
    assert.equal(events.docs[0].data().envelope.entityId, (committed.data as { paymentId: string }).paymentId, 'the event names the committed payment');
  });
});
