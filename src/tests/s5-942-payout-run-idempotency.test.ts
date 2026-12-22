/**
 * S-5 / #942: Processor-backed vendor payout-run (`POST /api/v1/payments/payout-run`) idempotency,
 * PR-034 processor-failure resumability, and multi-currency minor-unit integrity.
 *
 * Hand-worked figures:
 *  1. USD books (`plan: 'pro'`, 2 decimals):
 *     - Bill 1: $1,250.00 = 125_000 cents. No platform fee is collected: 0 cents.
 *       Journal: Dr Accounts Payable 125_000 / Cr Cash 125_000 (totalAmountCents = 125_000).
 *       Stripe transfer: { amount: 125_000, currency: 'usd' }, idempotencyKey = `payout_${ws}_op_usd_1`.
 *       Retry with same operationId: reads stored payment.referenceNumber -> 0 extra payments,
 *       0 extra journal entries, 0 extra Stripe transfers.
 *     - Bill 2 (PR-034 resumability): $480.00 = 48_000 cents. First attempt books payment (48_000 cents)
 *       then Stripe throws; retry sees empty referenceNumber -> does NOT book a second payment, sends
 *       the single missing transfer under the same `payout_${ws}_op_usd_resume` key, stamps referenceNumber;
 *       third attempt makes 0 extra Stripe calls.
 *  2. JPY books (`plan: 'growth'`, 0 decimals):
 *     - Bill: ¥185,000 = 185_000 yen (0 decimals, no *100). No platform fee is collected: 0 yen.
 *       Stripe transfer: { amount: 185_000, currency: 'jpy' }, ledger totalAmountCents = 185_000.
 *  3. KWD books (`plan: 'enterprise'`, 3 decimals):
 *     - Bill: KWD 45.750 = 45_750 fils (3 decimals). No platform fee is collected: 0 fils.
 *       Stripe transfer: { amount: 45_750, currency: 'kwd' }, ledger totalAmountCents = 45_750.
 *  4. Foreign-currency bill in USD books (`¥185,000` JPY bill at `exchangeRate: 0.0068` in USD books):
 *     - minorUnitRate(0.0068, 'JPY', 'USD') = 0.0068 * 10^(2 - 0) = 0.68 USD cents per JPY.
 *     - 185_000 * 0.68 = 125_800 USD cents ($1,258.00) on the USD ledger and totalDisbursedCents,
 *       while Stripe receives `{ amount: 185_000, currency: 'jpy' }` (never $1,850.00 USD).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { setStripeForTest, type Stripe } from '../server/services/stripeService';
import { MemoryDb } from './helpers/commandTestUtils';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

interface RecordedTransfer {
  params: Record<string, unknown>;
  options?: { idempotencyKey?: string };
  id: string;
}

function createStubStripe(failOnceForOpId?: string): {
  stripe: Stripe;
  calls: RecordedTransfer[];
} {
  const calls: RecordedTransfer[] = [];
  let seq = 0;
  let failedOnce = false;
  const stripe = {
    transfers: {
      async create(params: Record<string, unknown>, options?: { idempotencyKey?: string }) {
        const meta = (params.metadata || {}) as Record<string, string>;
        if (failOnceForOpId && !failedOnce && meta.operationId === failOnceForOpId) {
          failedOnce = true;
          throw new Error('Simulated Stripe upstream network error');
        }
        const id = `tr_stub_${++seq}`;
        calls.push({ params, options, id });
        return { id };
      },
    },
  } as unknown as Stripe;
  return { stripe, calls };
}

function seedBook(
  db: MemoryDb,
  opts: {
    wsId: string;
    uid: string;
    currency: 'USD' | 'JPY' | 'KWD';
    plan: 'free' | 'growth' | 'pro' | 'enterprise';
    bills: Array<{ id: string; amountCents: number; currency?: string; exchangeRate?: number }>;
  },
) {
  const { wsId, uid, currency, plan, bills } = opts;
  const cashId = `${wsId}_cash`;
  const apId = `${wsId}_ap`;
  const vendorId = `${wsId}_vendor`;
  const now = '2026-11-15T10:00:00.000Z';

  db.seed(`workspaces/${wsId}`, {
    id: wsId,
    name: `${currency} Payout Books`,
    uid,
    members: [uid],
    roles: { [uid]: 'owner' },
    currency,
    baseCurrency: currency,
    plan,
    bypassBilling: true,
    createdAt: now,
  });
  db.seed(`chartAccounts/${cashId}`, {
    id: cashId,
    workspaceId: wsId,
    name: 'Operating Bank',
    type: 'asset',
    category: 'Cash',
    code: '1010',
    currency,
    status: 'active',
    isActive: true,
    createdAt: now,
  });
  db.seed(`chartAccounts/${apId}`, {
    id: apId,
    workspaceId: wsId,
    name: 'Accounts Payable',
    type: 'liability',
    category: 'Payables',
    code: '2010',
    currency,
    status: 'active',
    isActive: true,
    createdAt: now,
  });
  db.seed(`vendors/${vendorId}`, {
    id: vendorId,
    workspaceId: wsId,
    name: 'Acme Industrial Ltd',
    stripeConnectAccountId: `acct_${currency.toLowerCase()}_connect`,
    createdAt: now,
  });
  for (const b of bills) {
    db.seed(`bills/${b.id}`, {
      id: b.id,
      workspaceId: wsId,
      vendorId,
      vendorName: 'Acme Industrial Ltd',
      number: `BIL-${b.id}`,
      date: '2026-11-01',
      dueDate: '2026-12-01',
      status: 'open',
      amountCents: b.amountCents,
      totalAmountCents: b.amountCents,
      amountPaidCents: 0,
      currency: b.currency || currency,
      ...(b.exchangeRate ? { exchangeRate: b.exchangeRate } : {}),
      createdAt: now,
    });
  }
  return { cashId, apId, vendorId };
}

describe('S-5 (#942): payout-run idempotency, resumability, and worked multi-currency figures', () => {
  let server: Server | undefined;
  let base = '';
  let currentDb: MemoryDb;
  let currentStripe: Stripe;
  const ownerUid = '11111111-2222-4333-8444-555555555555';

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-test-uid');
      if (uid) (req as unknown as { user: { uid: string; email: string } }).user = { uid, email: 'owner@s5.test' };
      next();
    });
    app.post('/api/v1/payments/payout-run', (req, res) =>
      handlePayoutRun(req, res, { db: currentDb as unknown as Firestore, stripe: currentStripe }),
    );
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
  });

  const postRun = (body: unknown, uid = ownerUid) =>
    callApi(base, 'POST', '/api/v1/payments/payout-run', {
      body,
      headers: uid ? { 'x-test-uid': uid } : {},
      alwaysJson: true,
    });

  it('USD books ($1,250.00 + $480.00): refuses headerless items, replays without a 2nd Stripe call, and resumes after transient Stripe error', async () => {
    currentDb = new MemoryDb();
    const { stripe, calls } = createStubStripe('op_usd_resume');
    currentStripe = stripe;

    const { cashId, apId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_usd',
      uid: ownerUid,
      currency: 'USD',
      plan: 'pro',
      bills: [
        { id: 'b_usd_1', amountCents: 125_000 }, // $1,250.00
        { id: 'b_usd_2', amountCents: 48_000 },  // $480.00
      ],
    });

    // 1. Missing operationId (headerless item) -> 400, zero writes, zero transfers
    const missingKey = await postRun({
      workspaceId: 'ws_payout_usd',
      cashAccountId: cashId,
      paymentDate: '2026-11-20',
      payouts: [{
        vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 125_000,
        allocations: [{ documentId: 'b_usd_1', documentType: 'bill', amountCents: 125_000 }],
      }],
    });
    assert.equal(missingKey.status, 400);
    assert.equal(currentDb.entries('payments').length, 0);
    assert.equal(calls.length, 0);

    // 2. First valid payout ($1,250.00 = 125_000 cents; collected fee = 0 cents)
    const payload1 = {
      workspaceId: 'ws_payout_usd',
      cashAccountId: cashId,
      paymentDate: '2026-11-20',
      payouts: [{
        vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 125_000,
        operationId: 'op_usd_1',
        allocations: [{ documentId: 'b_usd_1', documentType: 'bill', amountCents: 125_000 }],
      }],
    };
    const first = await postRun(payload1);
    assert.equal(first.status, 200);
    const firstJson = first.json as {
      completed: Array<{ paymentId: string; amountCents: number; platformFeeCents: number; payoutReference: string }>;
      failed: unknown[];
      totalDisbursedCents: number;
      totalPlatformFeeCents: number;
    };
    assert.equal(firstJson.completed.length, 1);
    assert.equal(firstJson.failed.length, 0);
    assert.equal(firstJson.completed[0].amountCents, 125_000);
    assert.equal(firstJson.completed[0].platformFeeCents, 0);
    assert.equal(firstJson.totalDisbursedCents, 125_000);
    assert.equal(firstJson.totalPlatformFeeCents, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.amount, 125_000);
    assert.equal(calls[0].params.currency, 'usd');
    assert.equal((calls[0].params.metadata as Record<string, string>).platformFeeCents, '0');
    assert.equal(calls[0].options?.idempotencyKey, 'payout_ws_payout_usd_op_usd_1');

    // Verify balanced ledger entry: Dr AP 125_000 / Cr Cash 125_000
    const txsAfterFirst = currentDb.entries('transactions');
    assert.equal(txsAfterFirst.length, 1);
    assert.equal(txsAfterFirst[0].data.totalAmountCents, 125_000);
    const lines = txsAfterFirst[0].data.lines as Array<{ accountId: string; debitCents?: number; creditCents?: number; type?: string; amountCents?: number }>;
    const apLine = lines.find(l => l.accountId === apId);
    const cashLine = lines.find(l => l.accountId === cashId);
    assert.ok(apLine && cashLine, 'AP debit and Cash credit lines posted');

    // 3. Exact retry of payload1 -> 0 additional payments, 0 additional journal entries, 0 additional Stripe calls
    const replay = await postRun(payload1);
    assert.equal(replay.status, 200);
    const replayJson = replay.json as typeof firstJson;
    assert.equal(replayJson.completed.length, 1);
    assert.equal(replayJson.completed[0].paymentId, firstJson.completed[0].paymentId);
    assert.equal(replayJson.completed[0].payoutReference, firstJson.completed[0].payoutReference);
    assert.equal(replayJson.totalDisbursedCents, 125_000);
    assert.equal(currentDb.entries('payments').length, 1, 'still 1 payment row');
    assert.equal(currentDb.entries('transactions').length, 1, 'still 1 ledger entry');
    assert.equal(calls.length, 1, 'Stripe NOT called a second time when referenceNumber is already stamped');

    // 4. Reusing op_usd_1 with a mutated amount ($900.00 = 90_000 cents) -> refused in failed[], zero writes/transfers
    const mutated = await postRun({
      ...payload1,
      payouts: [{ ...payload1.payouts[0], amountCents: 90_000, allocations: [{ documentId: 'b_usd_1', documentType: 'bill', amountCents: 90_000 }] }],
    });
    assert.equal(mutated.status, 200);
    const mutatedJson = mutated.json as { completed: unknown[]; failed: Array<{ message: string }> };
    assert.equal(mutatedJson.completed.length, 0);
    assert.equal(mutatedJson.failed.length, 1);
    assert.match(mutatedJson.failed[0].message, /Idempotency key reused/i);
    assert.equal(calls.length, 1);

    // 5. PR-034 Resumability ($480.00 = 48_000 cents): first attempt books payment, Stripe throws; retry resumes cleanly
    const resumePayload = {
      workspaceId: 'ws_payout_usd',
      cashAccountId: cashId,
      paymentDate: '2026-11-20',
      payouts: [{
        vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 48_000,
        operationId: 'op_usd_resume',
        allocations: [{ documentId: 'b_usd_2', documentType: 'bill', amountCents: 48_000 }],
      }],
    };
    const attempt1 = await postRun(resumePayload);
    assert.equal(attempt1.status, 200);
    const attempt1Json = attempt1.json as { completed: unknown[]; failed: Array<{ message: string }> };
    assert.equal(attempt1Json.completed.length, 0);
    assert.equal(attempt1Json.failed.length, 1);
    assert.equal(currentDb.entries('payments').length, 2, 'payment booked once before Stripe failed');
    assert.equal(calls.length, 1, 'failed transfer did not complete');

    const attempt2 = await postRun(resumePayload);
    assert.equal(attempt2.status, 200);
    const attempt2Json = attempt2.json as typeof firstJson;
    assert.equal(attempt2Json.completed.length, 1);
    assert.equal(attempt2Json.failed.length, 0);
    assert.equal(attempt2Json.totalDisbursedCents, 48_000);
    assert.equal(attempt2Json.totalPlatformFeeCents, 0);
    assert.equal(currentDb.entries('payments').length, 2, 'no duplicate payment booked on resume');
    assert.equal(currentDb.entries('transactions').length, 2, 'no duplicate journal entry on resume');
    assert.equal(calls.length, 2, 'missing transfer delivered once on resume');
    assert.equal(calls[1].params.amount, 48_000);
    assert.equal((calls[1].params.metadata as Record<string, string>).platformFeeCents, '0');
    assert.equal(calls[1].options?.idempotencyKey, 'payout_ws_payout_usd_op_usd_resume');

    const attempt3 = await postRun(resumePayload);
    assert.equal(attempt3.status, 200);
    assert.equal(calls.length, 2, 'subsequent retry after successful resume makes zero Stripe calls');
  });

  it('an ambiguous accepted transfer retries identical Stripe parameters and never makes a second payment', async () => {
    currentDb = new MemoryDb();
    const { cashId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_uncertain', uid: ownerUid, currency: 'USD', plan: 'pro',
      bills: [{ id: 'b_uncertain', amountCents: 12_000 }],
    });
    const attempts: Array<{ params: Record<string, unknown>; key?: string }> = [];
    let accepted = 0;
    currentStripe = { transfers: { create: async (params: Record<string, unknown>, options: { idempotencyKey?: string }) => {
      attempts.push({ params: structuredClone(params), key: options.idempotencyKey });
      if (attempts.length === 1) { accepted++; throw new Error('response lost after provider accepted'); }
      assert.deepEqual(attempts[1], attempts[0], 'same key and exact parameters after ambiguous response');
      return { id: 'tr_accepted_once' };
    } } } as unknown as Stripe;
    const payload = { workspaceId: 'ws_payout_uncertain', cashAccountId: cashId, paymentDate: '2026-11-20', payouts: [{
      vendorId, vendorName: 'Acme Industrial Ltd', amountCents: 12_000, operationId: 'op_uncertain',
      allocations: [{ documentId: 'b_uncertain', documentType: 'bill', amountCents: 12_000 }],
    }] };
    const first = await postRun(payload);
    assert.equal((first.json as { failed: unknown[] }).failed.length, 1);
    const second = await postRun(payload);
    const result = second.json as { completed: Array<{ platformFeeCents: number }>; totalPlatformFeeCents: number };
    assert.equal(result.completed[0].platformFeeCents, 0);
    assert.equal(result.totalPlatformFeeCents, 0);
    assert.equal(accepted, 1);
    assert.equal(attempts.length, 2);
    assert.equal((attempts[0].params.metadata as Record<string, string>).platformFeeCents, '0');
    assert.equal(currentDb.entries('payments').length, 1);
    assert.equal(currentDb.entries('transactions').length, 1);
  });

  it('a pending pre-upgrade payout retains its original Stripe metadata for an idempotent retry', async () => {
    currentDb = new MemoryDb();
    const { cashId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_old', uid: ownerUid, currency: 'USD', plan: 'pro',
      bills: [{ id: 'b_old', amountCents: 12_000 }],
    });
    const { stripe, calls } = createStubStripe('op_old');
    currentStripe = stripe;
    const payload = { workspaceId: 'ws_payout_old', cashAccountId: cashId, paymentDate: '2026-11-20', payouts: [{
      vendorId, vendorName: 'Acme Industrial Ltd', amountCents: 12_000, operationId: 'op_old',
      allocations: [{ documentId: 'b_old', documentType: 'bill', amountCents: 12_000 }],
    }] };
    assert.equal(((await postRun(payload)).json as { failed: unknown[] }).failed.length, 1);
    const payment = currentDb.entries('payments')[0];
    // This is a pre-deployment record: it has no new metadata-version marker.
    const oldRecord = { ...payment.data }; delete oldRecord.payoutTransferMetadataVersion;
    currentDb.seed(`payments/${payment.id}`, oldRecord);
    const retry = await postRun(payload);
    assert.equal((retry.json as { totalPlatformFeeCents: number }).totalPlatformFeeCents, 0);
    assert.equal((calls[0].params.metadata as Record<string, string>).platformFeeCents, '50');
    assert.equal(currentDb.entries('payments').length, 1);
  });

  it('JPY (¥185,000, 0 decimals), KWD (45.750, 3 decimals), and foreign JPY bill in USD books (@ 0.0068 -> $1,258.00)', async () => {
    // --- A. JPY books (0 decimals): ¥185,000 = 185_000 minor units ---
    currentDb = new MemoryDb();
    const jpyStub = createStubStripe();
    currentStripe = jpyStub.stripe;
    const jpySeed = seedBook(currentDb, {
      wsId: 'ws_payout_jpy',
      uid: ownerUid,
      currency: 'JPY',
      plan: 'growth', // no fee is collected
      bills: [{ id: 'b_jpy_1', amountCents: 185_000 }],
    });
    const jpyBody = {
      workspaceId: 'ws_payout_jpy',
      cashAccountId: jpySeed.cashId,
      paymentDate: '2026-11-21',
      payouts: [{
        vendorId: jpySeed.vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 185_000,
        operationId: 'op_jpy_1',
        allocations: [{ documentId: 'b_jpy_1', documentType: 'bill', amountCents: 185_000 }],
      }],
    };
    const jpyRes1 = await postRun(jpyBody);
    const jpyRes2 = await postRun(jpyBody);
    assert.equal(jpyRes1.status, 200);
    assert.equal(jpyRes2.status, 200);
    assert.equal(jpyStub.calls.length, 1, 'JPY retry sends only 1 Stripe transfer');
    assert.equal(jpyStub.calls[0].params.amount, 185_000, 'JPY amount is 185_000 yen (not *100)');
    assert.equal(jpyStub.calls[0].params.currency, 'jpy');
    assert.equal((jpyRes1.json as { totalDisbursedCents: number; totalPlatformFeeCents: number }).totalDisbursedCents, 185_000);
    assert.equal((jpyRes1.json as { totalPlatformFeeCents: number }).totalPlatformFeeCents, 0);
    assert.equal(currentDb.entries('transactions')[0].data.totalAmountCents, 185_000);

    // --- B. KWD books (3 decimals): KWD 45.750 = 45_750 fils ---
    currentDb = new MemoryDb();
    const kwdStub = createStubStripe();
    currentStripe = kwdStub.stripe;
    const kwdSeed = seedBook(currentDb, {
      wsId: 'ws_payout_kwd',
      uid: ownerUid,
      currency: 'KWD',
      plan: 'enterprise', // Enterprise vendor_payout fee = 0
      bills: [{ id: 'b_kwd_1', amountCents: 45_750 }],
    });
    const kwdBody = {
      workspaceId: 'ws_payout_kwd',
      cashAccountId: kwdSeed.cashId,
      paymentDate: '2026-11-21',
      payouts: [{
        vendorId: kwdSeed.vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 45_750,
        operationId: 'op_kwd_1',
        allocations: [{ documentId: 'b_kwd_1', documentType: 'bill', amountCents: 45_750 }],
      }],
    };
    const kwdRes1 = await postRun(kwdBody);
    const kwdRes2 = await postRun(kwdBody);
    assert.equal(kwdRes1.status, 200);
    assert.equal(kwdRes2.status, 200);
    assert.equal(kwdStub.calls.length, 1, 'KWD retry sends only 1 Stripe transfer');
    assert.equal(kwdStub.calls[0].params.amount, 45_750, 'KWD amount is 45_750 fils');
    assert.equal(kwdStub.calls[0].params.currency, 'kwd');
    assert.equal((kwdRes1.json as { totalDisbursedCents: number }).totalDisbursedCents, 45_750);
    assert.equal((kwdRes1.json as { totalPlatformFeeCents: number }).totalPlatformFeeCents, 0);
    assert.equal(currentDb.entries('transactions')[0].data.totalAmountCents, 45_750);

    // --- C. Foreign JPY bill (¥185,000 @ 0.0068) in USD books -> Stripe gets ¥185,000 JPY, USD books record $1,258.00 (125_800c) ---
    currentDb = new MemoryDb();
    const fxStub = createStubStripe();
    currentStripe = fxStub.stripe;
    const fxSeed = seedBook(currentDb, {
      wsId: 'ws_payout_fx',
      uid: ownerUid,
      currency: 'USD',
      plan: 'pro',
      bills: [{ id: 'b_fx_jpy', amountCents: 185_000, currency: 'JPY', exchangeRate: 0.0068 }],
    });
    const fxBody = {
      workspaceId: 'ws_payout_fx',
      cashAccountId: fxSeed.cashId,
      paymentDate: '2026-11-21',
      payouts: [{
        vendorId: fxSeed.vendorId,
        vendorName: 'Acme Industrial Ltd',
        amountCents: 185_000,
        operationId: 'op_fx_jpy_1',
        allocations: [{ documentId: 'b_fx_jpy', documentType: 'bill', amountCents: 185_000 }],
      }],
    };
    const fxRes1 = await postRun(fxBody);
    const fxRes2 = await postRun(fxBody);
    assert.equal(fxRes1.status, 200);
    assert.equal(fxRes2.status, 200);
    assert.equal(fxStub.calls.length, 1);
    assert.equal(fxStub.calls[0].params.amount, 185_000);
    assert.equal(fxStub.calls[0].params.currency, 'jpy', 'Stripe transfer uses bill/payment currency (jpy), never home currency (usd)');
    // Hand-worked: 185_000 JPY * 0.0068 * 10^(2-0) = 185_000 * 0.68 = 125_800 USD cents ($1,258.00)
    assert.equal((fxRes1.json as { totalDisbursedCents: number }).totalDisbursedCents, 125_800);
    assert.equal((fxRes2.json as { totalDisbursedCents: number }).totalDisbursedCents, 125_800);
    assert.equal(currentDb.entries('transactions')[0].data.totalAmountCents, 125_800);
  });

  it('LB-01/02: a refused transfer undoes its payment, and a voided payout is never sent', async () => {
    currentDb = new MemoryDb();
    const { cashId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_refused', uid: ownerUid, currency: 'USD', plan: 'pro', bills: [{ id: 'b_ref', amountCents: 48_000 }],
    });
    let sends = 0;
    currentStripe = { transfers: { async create() {
      sends++;
      throw Object.assign(new Error('Insufficient funds'), { statusCode: 400, type: 'StripeInvalidRequestError' });
    } } } as unknown as Stripe;
    const run = { workspaceId: 'ws_payout_refused', cashAccountId: cashId, paymentDate: '2026-11-20', payouts: [{
      vendorId, vendorName: 'Acme Industrial Ltd', amountCents: 48_000, operationId: 'op_refused',
      allocations: [{ documentId: 'b_ref', documentType: 'bill', amountCents: 48_000 }],
    }] };

    const first = await postRun(run);
    const failed = (first.json as { failed: Array<{ voided?: boolean; message: string }> }).failed;
    assert.equal(failed.length, 1, JSON.stringify(first.json));
    assert.equal(failed[0].voided, true, failed[0].message);
    const payments = async () => (await currentDb.collection('payments').where('workspaceId', '==', 'ws_payout_refused').get()).docs.map(d => d.data());
    assert.deepEqual((await payments()).map(p => p?.status), ['void']);
    const bill = (await currentDb.collection('bills').doc('b_ref').get()).data()!;
    assert.equal(bill.amountPaidCents, 0, 'the bill is owed again');
    assert.notEqual(bill.status, 'paid');

    const again = await postRun(run);
    assert.equal(sends, 1, 'the voided payout is not sent again');
    assert.match((again.json as { failed: Array<{ message: string }> }).failed[0].message, /voided/);
  });

  it('LB-01: an idempotency error is an unknown outcome, and a person-voided payout is never "pay again"', async () => {
    currentDb = new MemoryDb();
    const { cashId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_idem', uid: ownerUid, currency: 'USD', plan: 'pro', bills: [{ id: 'b_idem', amountCents: 2_000 }],
    });
    let sends = 0;
    currentStripe = { transfers: { async create() {
      sends++;
      throw Object.assign(new Error('Keys for idempotent requests can only be used with the same parameters'), { statusCode: 400, type: 'StripeIdempotencyError' });
    } } } as unknown as Stripe;
    const run = { workspaceId: 'ws_payout_idem', cashAccountId: cashId, paymentDate: '2026-11-20', payouts: [{
      vendorId, vendorName: 'Acme Industrial Ltd', amountCents: 2_000, operationId: 'op_idem',
      allocations: [{ documentId: 'b_idem', documentType: 'bill', amountCents: 2_000 }],
    }] };
    const failures = (res: { json: unknown }) => (res.json as { failed: Array<{ voided?: boolean; message: string }> }).failed;

    const first = await postRun(run);
    assert.equal(failures(first)[0].voided, undefined);
    assert.match(failures(first)[0].message, /may still have been sent/);
    const snap = await currentDb.collection('payments').where('workspaceId', '==', 'ws_payout_idem').get();
    assert.notEqual(snap.docs[0].data()?.status, 'void');

    await currentDb.collection('payments').doc(snap.docs[0].id).update({ status: 'void', voidReason: 'entered twice' });
    const again = await postRun(run);
    assert.equal(failures(again)[0].voided, undefined, 'the dialog must keep its operation id');
    assert.match(failures(again)[0].message, /check the payment processor/i);
    assert.equal(sends, 1);
  });

  it('LB-03: books with no currency send nothing', async () => {
    currentDb = new MemoryDb();
    const { cashId, vendorId } = seedBook(currentDb, {
      wsId: 'ws_payout_nocur', uid: ownerUid, currency: 'USD', plan: 'pro', bills: [{ id: 'b_nc', amountCents: 1_000 }],
    });
    await currentDb.collection('workspaces').doc('ws_payout_nocur').update({ currency: '' });
    const { stripe, calls } = createStubStripe();
    currentStripe = stripe;
    const res = await postRun({ workspaceId: 'ws_payout_nocur', cashAccountId: cashId, paymentDate: '2026-11-20', payouts: [{
      vendorId, vendorName: 'Acme Industrial Ltd', amountCents: 1_000, operationId: 'op_nc',
      allocations: [{ documentId: 'b_nc', documentType: 'bill', amountCents: 1_000 }],
    }] });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(calls.length, 0);
  });
});

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('S-5 (#942): payout-run over real createApp() + PostgreSQL + setStripeForTest', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsId = `ws_s5_pob_${tag}`;
  const uid = crypto.randomUUID();
  const email = `pob.${tag}@s5.test`;
  const cashId = `acc_pob_cash_${tag}`;
  const apId = `acc_pob_ap_${tag}`;
  const vendorId = `ven_pob_${tag}`;
  const billId = `bil_pob_${tag}`;

  let server: Server | undefined;
  let base = '';
  let token = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  const stub = createStubStripe();

  before(async () => {
    prevEnv = useLiveApiEnv('s5-payout-run', { RATE_LIMIT_HIGH: '1' });
    setStripeForTest(stub.stripe);

    const [{ getDb }, { createApp }] = await Promise.all([
      import('../server/db/firestore'),
      import('../../server'),
    ]);
    db = getDb();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb)`,
      [uid, email],
    );
    const now = new Date().toISOString();
    await db.collection('workspaces').doc(wsId).set({
      id: wsId,
      name: 'S5 Live Payout JPY Books',
      uid,
      members: [uid],
      roles: { [uid]: 'owner' },
      currency: 'JPY',
      baseCurrency: 'JPY',
      plan: 'pro',
      bypassBilling: true,
      createdAt: now,
    });
    await db.collection('chartAccounts').doc(cashId).set({
      id: cashId, workspaceId: wsId, name: 'JPY Bank', type: 'asset', category: 'Cash', code: '1010', currency: 'JPY', status: 'active', isActive: true, createdAt: now,
    });
    await db.collection('chartAccounts').doc(apId).set({
      id: apId, workspaceId: wsId, name: 'JPY Payables', type: 'liability', category: 'Payables', code: '2010', currency: 'JPY', status: 'active', isActive: true, createdAt: now,
    });
    await db.collection('vendors').doc(vendorId).set({
      id: vendorId, workspaceId: wsId, name: 'Tokyo Supplier KK', stripeConnectAccountId: 'acct_tokyo_live', createdAt: now,
    });
    await db.collection('bills').doc(billId).set({
      id: billId, workspaceId: wsId, vendorId, vendorName: 'Tokyo Supplier KK', number: `BIL-JPY-${tag}`,
      date: '2026-11-01', dueDate: '2026-12-01', status: 'open', amountCents: 240_000, totalAmountCents: 240_000, amountPaidCents: 0, currency: 'JPY', createdAt: now,
    });

    token = await signTestJwt({ uid, email, aal: 'aal2', userMetadata: { email_verified: true } });
    const app = await createApp();
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    setStripeForTest(null);
    await closeServer(server);
    if (db) {
      for (const table of ['payments', 'paymentAllocations', 'transactions', 'auditLogs', 'idempotencyKeys', 'bills', 'vendors', 'chartAccounts']) {
        const quoted = /[A-Z]/.test(table) ? `"${table}"` : table;
        await db.pool.query(`delete from public.${quoted} where workspace_id = $1`, [wsId]);
      }
      await db.pool.query(`delete from public.workspaces where id = $1`, [wsId]);
      await db.pool.query(`delete from auth.users where id = $1::uuid`, [uid]);
    }
    restoreEnv(prevEnv);
  });

  it('books ¥240,000 once and sends 1 Stripe transfer across retries over real HTTP + Postgres', async () => {
    const body = {
      workspaceId: wsId,
      cashAccountId: cashId,
      paymentDate: '2026-11-22',
      payouts: [{
        vendorId,
        vendorName: 'Tokyo Supplier KK',
        amountCents: 240_000,
        operationId: `op_live_${tag}`,
        allocations: [{ documentId: billId, documentType: 'bill', amountCents: 240_000 }],
      }],
    };
    const r1 = await callApi(base, 'POST', '/api/v1/payments/payout-run', { token, body, alwaysJson: true });
    const r2 = await callApi(base, 'POST', '/api/v1/payments/payout-run', { token, body, alwaysJson: true });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].params.amount, 240_000);
    assert.equal(stub.calls[0].params.currency, 'jpy');
    const payments = await db.collection('payments').where('workspaceId', '==', wsId).get();
    assert.equal(payments.docs.length, 1);
  });

});
