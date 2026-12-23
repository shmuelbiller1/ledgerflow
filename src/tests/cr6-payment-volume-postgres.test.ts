/**
 * CR6 follow-up: monthly payment-volume holds and recovery paths against real PostgreSQL.
 * Runs only when LF_TEST_DATABASE_URL points at the CI test database.
 */
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { publicInvoiceRouter } from '../server/routes/publicInvoiceRoutes';
import { monthlyPaymentVolumeCents } from '../server/services/paymentVolumeEnforcement';
import { setStripeForTest } from '../server/services/stripeService';
import { closeServer, listenOnRandomPort, restoreEnv, useLiveApiEnv } from './helpers/liveApiServer';
import { owner } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';
import type { Firestore } from '../server/db/pgFirestore';

const databaseUrl = process.env.LF_TEST_DATABASE_URL;

describe('CR6 payment volume enforced against real PostgreSQL', { skip: !databaseUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const createdWorkspaces: string[] = [];
  let db: Firestore;
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let currentStripe: {
    checkout: { sessions: { create: () => Promise<{ id: string; url: string }> } };
    transfers: { create: () => Promise<{ id: string }> };
  };

  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const userFor = (uid: string): RequestUser => ({ ...owner, uid, email: `${uid}@example.test` });

  const seedWorkspace = async (ws: string, uid: string) => {
    createdWorkspaces.push(ws);
    const now = new Date().toISOString();
    await db.collection('workspaces').doc(ws).set({
      id: ws, uid, name: 'CR6 Payments', currency: 'USD', plan: 'free',
      maxMonthlyPaymentVolumeCents: 1_000_000, members: [uid], roles: { [uid]: 'owner' },
      stripeConnectAccountId: 'acct_cr6_connect', createdAt: now,
    });
    await db.collection('vendors').doc(`${ws}_v`).set({
      id: `${ws}_v`, workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_vendor_connect', createdAt: now,
    });
    await db.collection('chartAccounts').doc(`${ws}_cash`).set({
      id: `${ws}_cash`, workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1010',
      currency: 'USD', status: 'active', isActive: true, createdAt: now,
    });
    await db.collection('chartAccounts').doc(`${ws}_ap`).set({
      id: `${ws}_ap`, workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010',
      currency: 'USD', status: 'active', isActive: true, createdAt: now,
    });
    await db.collection('bills').doc(`${ws}_bill`).set({
      id: `${ws}_bill`, workspaceId: ws, vendorId: `${ws}_v`, vendorName: 'Vendor', number: `BIL-${ws}`,
      date: '2026-12-01', dueDate: '2027-01-01', status: 'open', amountCents: 100_000, totalAmountCents: 100_000,
      amountPaidCents: 0, currency: 'USD', createdAt: now,
    });
  };

  before(async () => {
    prevEnv = useLiveApiEnv('cr6-payment-volume');
    const { getDb } = await import('../server/db/firestore');
    db = getDb() as Firestore;
    const app = express();
    app.use(express.json());
    app.post('/api/v1/payments/payout-run', (req, res) => {
      const uid = String(req.header('x-test-uid') || '');
      (req as unknown as { user: RequestUser }).user = userFor(uid);
      void handlePayoutRun(req, res, { db, stripe: currentStripe as never });
    });
    app.use('/api/v1/invoices/public', publicInvoiceRouter);
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
    setStripeForTest(null);
    if (db) {
      try {
        for (const table of ['paymentVolumeReservations', 'payments', 'paymentAllocations', 'transactions', 'auditLogs',
          'idempotencyKeys', 'numberingSeries', 'invoices', 'bills', 'vendors', 'chartAccounts']) {
          const quoted = /[A-Z]/.test(table) ? `"${table}"` : table;
          await db.pool.query(`delete from public.${quoted} where workspace_id = any($1::text[])`, [createdWorkspaces]).catch(() => undefined);
        }
        await db.pool.query('delete from public.workspaces where id = any($1::text[])', [createdWorkspaces]).catch(() => undefined);
      } finally {
        await db.terminate();
      }
    }
    restoreEnv(prevEnv);
  });

  it('keeps an unknown payout outcome counted and recovers the same recorded operation on retry', async () => {
    const ws = `ws_cr6_pg_unknown_${tag}`;
    const uid = crypto.randomUUID();
    await seedWorkspace(ws, uid);
    let transfers = 0;
    const stripe = {
      checkout: { sessions: { create: async () => ({ id: 'cs_unused', url: 'https://checkout.test/unused' }) } },
      transfers: { create: async () => { transfers += 1; if (transfers === 1) throw new Error('socket hang up'); return { id: 'tr_recovered_pg' }; } },
    };
    currentStripe = stripe;
    setStripeForTest(stripe as never);
    const body = {
      workspaceId: ws, cashAccountId: `${ws}_cash`,
      payouts: [{
        vendorId: `${ws}_v`, vendorName: 'Vendor', amountCents: 100_000, operationId: `op_unknown_${tag}`,
        allocations: [{ documentId: `${ws}_bill`, documentType: 'bill', amountCents: 100_000 }],
      }],
    };
    const first = await post('/api/v1/payments/payout-run', body, { 'x-test-uid': uid });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((first.body.failed as unknown[]).length, 1);
    const rows = await db.collection('payments').where('workspaceId', '==', ws).get();
    const unknown = rows.docs.map(doc => doc.data()).find(data => data.payoutTransferMetadataVersion === 1);
    assert.equal((unknown?.payoutTransfer as { state?: string })?.state, 'sending', 'a lost processor response stays in sending');
    assert.equal(Boolean(unknown?.reference), false, 'the unknown outcome left no transfer reference');
    assert.equal(await monthlyPaymentVolumeCents(db, ws), 100_000, 'the unknown outcome counts against the limit');

    const month = new Date().toISOString().slice(0, 7);
    await db.collection('payments').doc(`${ws}_other`).set({
      id: `${ws}_other`, workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1,
      reference: 'tr_other_pg', amountCents: 900_000, paymentDate: `${month}-02`, currency: 'USD',
    });
    const retry = await post('/api/v1/payments/payout-run', body, { 'x-test-uid': uid });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal((retry.body.completed as Array<{ payoutReference: string }>)[0]?.payoutReference, 'tr_recovered_pg');
    assert.equal(transfers, 2, 'the same operation retries the transfer once and does not create a new payment');
    const recovered = await db.collection('payments').doc(String(unknown?.id || '')).get();
    assert.equal((recovered.data()?.payoutTransfer as { state?: string })?.state, 'sent');
    assert.equal(recovered.data()?.reference, 'tr_recovered_pg', 'the recovered transfer reference is stored');
    assert.equal(recovered.data()?.referenceNumber, 'tr_recovered_pg', 'the recovered transfer reference number is stored');
    assert.equal(await monthlyPaymentVolumeCents(db, ws), 1_000_000, 'the recovered payout is counted once');
    const holds = await db.collection('paymentVolumeReservations').where('workspaceId', '==', ws).get();
    assert.equal(holds.size, 0, 'the hold is released after the recorded payout settles');

    // A second retry replays the recorded transfer and sends no duplicate Stripe transfer.
    const replay = await post('/api/v1/payments/payout-run', body, { 'x-test-uid': uid });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal((replay.body.completed as Array<{ payoutReference: string }>)[0]?.payoutReference, 'tr_recovered_pg');
    assert.equal(transfers, 2, 'the replay sends no duplicate transfer');
    assert.equal(await monthlyPaymentVolumeCents(db, ws), 1_000_000, 'the replay does not count the payout again');
  });

  it('lets only one of two invoices and a payout spend the last monthly payment-volume headroom', async () => {
    const ws = `ws_cr6_pg_race_${tag}`;
    const uid = crypto.randomUUID();
    await seedWorkspace(ws, uid);
    const month = new Date().toISOString().slice(0, 7);
    await db.collection('payments').doc(`${ws}_spent`).set({
      id: `${ws}_spent`, workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1,
      reference: 'tr_spent_pg', amountCents: 900_000, paymentDate: `${month}-02`, currency: 'USD',
    });
    const tokens = [0, 1].map(() => `pay_${crypto.randomBytes(12).toString('hex')}`);
    for (let i = 0; i < tokens.length; i += 1) {
      await db.collection('invoices').doc(`${ws}_inv_${i}`).set({
        id: `${ws}_inv_${i}`, workspaceId: ws, uid, number: `INV-${i}`, customerName: 'Customer',
        status: 'sent', currency: 'USD', paymentToken: tokens[i], amountCents: 100_000, amountPaidCents: 0,
        date: '2026-12-01', dueDate: '2027-01-01',
      });
    }
    let sessionCalls = 0;
    let transferCalls = 0;
    const stripe = {
      checkout: { sessions: { create: async () => ({ id: `cs_pg_${++sessionCalls}`, url: `https://checkout.test/${sessionCalls}` }) } },
      transfers: { create: async () => ({ id: `tr_pg_${++transferCalls}` }) },
    };
    currentStripe = stripe;
    setStripeForTest(stripe as never);
    const payout = {
      workspaceId: ws, cashAccountId: `${ws}_cash`,
      payouts: [{
        vendorId: `${ws}_v`, vendorName: 'Vendor', amountCents: 100_000, operationId: `op_race_${tag}`,
        allocations: [{ documentId: `${ws}_bill`, documentType: 'bill', amountCents: 100_000 }],
      }],
    };
    const results = await Promise.all([
      post(`/api/v1/invoices/public/${tokens[0]}/pay`, {}),
      post(`/api/v1/invoices/public/${tokens[1]}/pay`, {}),
      post('/api/v1/payments/payout-run', payout, { 'x-test-uid': uid }),
    ]);
    const statuses = results.map(result => result.status);
    assert.equal(statuses.filter(status => status === 200).length, 1, `exactly one admission must succeed: ${JSON.stringify(results)}`);
    assert.equal(statuses.filter(status => status === 402).length, 2, 'the other two admissions are refused');
    for (const checkout of [results[0], results[1]]) {
      if (checkout.status !== 402) continue;
      assert.equal(checkout.body.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
      assert.equal(checkout.body.error, 'Online payment is not available for this invoice right now.');
      assert.equal('cap' in checkout.body, false, 'public refusal does not expose the workspace cap');
      assert.equal('current' in checkout.body, false, 'public refusal does not expose workspace usage');
    }
    if (results[2].status === 402) assert.equal(results[2].body.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
    assert.equal(await monthlyPaymentVolumeCents(db, ws), 1_000_000, 'the month stays at the allowance, never over it');
    const holds = await db.collection('paymentVolumeReservations').where('workspaceId', '==', ws).get();
    assert.ok(holds.size <= 1, 'only the admitted checkout keeps a hold');
    const invoiceRows = await db.collection('invoices').where('workspaceId', '==', ws).get();
    for (const doc of invoiceRows.docs) {
      assert.ok([0, 100_000].includes(Number(doc.data().amountPaidCents || 0)));
    }
  });

  it('keeps a checkout hold when Stripe session creation has an unknown outcome and releases it only on a definite refusal', async () => {
    const ws = `ws_cr6_pg_hold_${tag}`;
    const uid = crypto.randomUUID();
    await seedWorkspace(ws, uid);
    const token = `pay_${crypto.randomBytes(12).toString('hex')}`;
    const invoiceId = `${ws}_inv_hold`;
    await db.collection('invoices').doc(invoiceId).set({
      id: invoiceId, workspaceId: ws, uid, number: 'INV-HOLD', customerName: 'Customer',
      status: 'sent', currency: 'USD', paymentToken: token, amountCents: 100_000, amountPaidCents: 0,
      date: '2026-12-01', dueDate: '2027-01-01',
    });
    let outcome: 'unknown' | 'refuse' = 'unknown';
    let sessionCalls = 0;
    const stripe = {
      checkout: {
        sessions: {
          create: async () => {
            sessionCalls += 1;
            if (outcome === 'unknown') throw new Error('socket hang up');
            throw Object.assign(new Error('Invalid checkout parameters'), { type: 'StripeInvalidRequestError', statusCode: 400 });
          },
        },
      },
      transfers: { create: async () => ({ id: 'tr_unused_hold' }) },
    };
    currentStripe = stripe;
    setStripeForTest(stripe as never);
    const holds = async () => (await db.collection('paymentVolumeReservations').where('workspaceId', '==', ws).get()).size;

    const unknown = await post(`/api/v1/invoices/public/${token}/pay`, {});
    assert.equal(unknown.status, 500, JSON.stringify(unknown.body));
    assert.equal(sessionCalls, 1);
    assert.equal(await holds(), 1, 'the hold stays when the session may have been created');

    // The same attempt is replayed (same hold), then Stripe definitely refuses it: release the hold.
    outcome = 'refuse';
    const refused = await post(`/api/v1/invoices/public/${token}/pay`, {});
    assert.equal(refused.status, 500, JSON.stringify(refused.body));
    assert.equal(sessionCalls, 2);
    assert.equal(await holds(), 0, 'a definite creation refusal releases the hold');
  });

  it('keys checkout reservations to the checkout parameter fingerprint so a renamed invoice gets its own hold', async () => {
    const ws = `ws_cr6_pg_identity_${tag}`;
    const uid = crypto.randomUUID();
    await seedWorkspace(ws, uid);
    const token = `pay_${crypto.randomBytes(12).toString('hex')}`;
    const invoiceId = `${ws}_inv_identity`;
    await db.collection('invoices').doc(invoiceId).set({
      id: invoiceId, workspaceId: ws, uid, number: 'INV-ORIGINAL', customerName: 'Original Customer',
      status: 'sent', currency: 'USD', paymentToken: token, amountCents: 100_000, amountPaidCents: 0,
      date: '2026-12-01', dueDate: '2027-01-01',
    });
    const calls: Array<{ key?: string; reservationId?: string }> = [];
    const stripe = {
      checkout: {
        sessions: {
          create: async (params: { metadata?: { volumeReservationId?: string } }, options?: { idempotencyKey?: string }) => {
            calls.push({ key: options?.idempotencyKey, reservationId: params.metadata?.volumeReservationId });
            return { id: `cs_identity_${calls.length}`, url: `https://checkout.test/identity/${calls.length}` };
          },
        },
      },
      transfers: { create: async () => ({ id: 'tr_unused_identity' }) },
    };
    currentStripe = stripe as never;
    setStripeForTest(stripe as never);

    const first = await post(`/api/v1/invoices/public/${token}/pay`, {});
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await db.collection('invoices').doc(invoiceId).update({ number: 'INV-RENAMED', customerName: 'Renamed Customer' });
    const second = await post(`/api/v1/invoices/public/${token}/pay`, {});
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0].key, calls[1].key, 'a renamed invoice gets a new Stripe idempotency key');
    assert.notEqual(calls[0].reservationId, calls[1].reservationId, 'and its own reservation identity');
    assert.match(String(calls[0].reservationId), /^pvr_[0-9a-f]{32}$/);
    assert.match(String(calls[1].reservationId), /^pvr_[0-9a-f]{32}$/);
    const holds = await db.collection('paymentVolumeReservations').where('workspaceId', '==', ws).get();
    assert.equal(holds.size, 2, 'two independently payable sessions keep two separate holds');
  });
});
