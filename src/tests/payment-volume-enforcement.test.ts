/**
 * CR6 (#1423): payment-volume admission, multi-currency conversion, reservations and payout retry.
 * Owner policy: refusal. Over-limit payments and payouts are refused.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { paymentRequestHash } from '../server/services/paymentService';
import { getDateInTimezoneISO } from '../lib/calendarDate';
import { deriveScopedOperationKey } from '../server/utils/idempotency';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import {
  assertPaymentVolumeCapacity,
  monthlyPaymentVolumeCents,
  paymentVolumeReservationId,
  PaymentVolumeRateError,
  PlanLimitError,
  releasePaymentVolumeReservation,
  reservePaymentVolumeCapacity,
} from '../server/services/paymentVolumeEnforcement';

interface PayoutFixtureOptions {
  wsCurrency?: string;
  maxMonthlyPaymentVolumeCents?: number;
  billCurrency?: string;
  billExchangeRate?: number;
  billAmountCents?: number;
}

function payoutRunFixture(db: MemoryDb, ws: string, operationId: string, paymentDate?: string, options: PayoutFixtureOptions = {}) {
  const wsCurrency = options.wsCurrency ?? 'USD';
  const billAmountCents = options.billAmountCents ?? 200_000;
  seedWorkspace(db, ws, {
    uid: owner.uid, plan: 'free', currency: wsCurrency,
    ...(options.maxMonthlyPaymentVolumeCents ? { maxMonthlyPaymentVolumeCents: options.maxMonthlyPaymentVolumeCents } : {}),
  });
  db.seed('vendors/v1', { id: 'v1', workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_connect_1', createdAt: '2026-12-01T00:00:00.000Z' });
  db.seed('chartAccounts/cash-1', { id: 'cash-1', workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1010', currency: wsCurrency, status: 'active', isActive: true });
  db.seed('chartAccounts/ap-1', { id: 'ap-1', workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency: wsCurrency, status: 'active', isActive: true });
  db.seed('bills/bill-1', {
    id: 'bill-1', workspaceId: ws, vendorId: 'v1', vendorName: 'Vendor', number: 'BIL-1', date: paymentDate || '2026-12-01', dueDate: '2027-01-01',
    status: 'open', amountCents: billAmountCents, totalAmountCents: billAmountCents, amountPaidCents: 0,
    currency: options.billCurrency ?? 'USD', ...(options.billExchangeRate ? { exchangeRate: options.billExchangeRate } : {}),
  });
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: billAmountCents }];
  const call = async (stripe: { transfers: { create: () => Promise<{ id: string }> } }, operation = operationId) => {
    const req = {
      user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
      body: {
        workspaceId: ws, cashAccountId: 'cash-1', ...(paymentDate ? { paymentDate } : {}),
        payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: billAmountCents, operationId: operation, allocations }],
      },
    } as never;
    let status = 0;
    let payload: Record<string, unknown> = {};
    const res = { status(code: number) { status = code; return this; }, json(data: Record<string, unknown>) { status = status || 200; payload = data; return this; } } as never;
    await handlePayoutRun(req, res, { db: db as never, stripe: stripe as never });
    return { status, payload };
  };
  return { allocations, call };
}

test('CR6 payment volume: sums current UTC month non-void payments inside the existing plan allowance', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_cr6';
  seedWorkspace(db, ws, { plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  const previous = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10)).toISOString().slice(0, 10);
  db.seed('payments/p1', { workspaceId: ws, status: 'posted', amountCents: 400_000, paymentDate: `${month}-10`, metadata: { stripeSessionId: 'cs_test_cr6' } });
  db.seed('payments/p2', { workspaceId: ws, status: 'void', amountCents: 900_000, paymentDate: `${month}-11`, paymentMethod: 'vendor_payout' });
  db.seed('payments/p3', { workspaceId: ws, status: 'failed', amountCents: 100_000, paymentDate: `${month}-12`, paymentMethod: 'vendor_payout' });
  db.seed('payments/p4', { workspaceId: ws, status: 'posted', amountCents: 500_000, paymentDate: previous, paymentMethod: 'vendor_payout' });
  // Ordinary accounting payments (cash, checks, manual cards) do not use the online allowance.
  db.seed('payments/p5', { workspaceId: ws, status: 'posted', amountCents: 900_000, paymentDate: `${month}-13`, paymentMethod: 'cash' });
  // A manual payment cannot borrow the payout method label without server provenance and a transfer reference.
  db.seed('payments/p6', { workspaceId: ws, status: 'posted', amountCents: 900_000, paymentDate: `${month}-14`, paymentMethod: 'vendor_payout' });

  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 400_000);
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 600_000));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 600_001),
    (err: unknown) => err instanceof PlanLimitError
      && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED'
      && /Monthly payment volume limit reached/.test(err.message)
      && /USD/.test(err.message),
  );
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD', bypassBilling: true }, 999_999_999));
});

test('CR6 payment volume: converts mixed-currency payments to the workspace currency and refuses a missing rate', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_fx_cr6';
  const month = new Date().toISOString().slice(0, 7);
  seedWorkspace(db, ws, { plan: 'free', currency: 'USD' });
  db.seed('payments/p_usd', { workspaceId: ws, status: 'posted', currency: 'USD', amountCents: 400_000, paymentDate: `${month}-05`, metadata: { stripeSessionId: 'cs_fx_usd' } });
  // ¥10,000 × 0.0067 USD/JPY = $67.00 = 6,700 cents.
  db.seed('payments/p_jpy', { workspaceId: ws, status: 'posted', currency: 'JPY', amountCents: 10_000, exchangeRate: 0.0067, paymentDate: `${month}-06`, metadata: { stripeSessionId: 'cs_fx_jpy' } });
  // KWD 12.345 × 3.25 USD/KWD = $40.12125 → 4,012 cents (half away from zero).
  db.seed('payments/p_kwd', { workspaceId: ws, status: 'posted', currency: 'KWD', amountCents: 12_345, exchangeRate: 3.25, paymentDate: `${month}-07`, metadata: { stripeSessionId: 'cs_fx_kwd' } });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 410_712, 'USD 4,000.00 + USD 67.00 + USD 40.12');
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 589_288));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 589_289),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED' && /USD/.test(err.message),
  );

  // Missing rate: never guess 1 or today's rate; both the meter and admission refuse with a stable code.
  db.seed('payments/p_eur', { workspaceId: ws, status: 'posted', currency: 'EUR', amountCents: 10_000, paymentDate: `${month}-08`, metadata: { stripeSessionId: 'cs_fx_eur' } });
  await assert.rejects(
    () => monthlyPaymentVolumeCents(db as never, ws),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.status === 409 && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
  await assert.rejects(
    () => reservePaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, [{ key: 'checkout:fx', amountCents: 1_000 }]),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
});

test('CR6 payment volume: a JPY workspace converts the USD plan allowance at the month rate for admission', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_jpy_cap_cr6';
  const now = new Date('2026-12-15T12:00:00Z');
  const month = '2026-12';
  seedWorkspace(db, ws, { plan: 'free', currency: 'JPY' });
  db.seed('payments/p_jpy', { workspaceId: ws, status: 'posted', currency: 'JPY', amountCents: 1_400_000, paymentDate: '2026-12-10', metadata: { stripeSessionId: 'cs_jpy' } });
  // Free $10,000 × 150 JPY/USD = ¥1,500,000 (whole yen).
  const lookup = async (from: string, to: string, date: string) => {
    assert.deepEqual([from, to, date], ['USD', 'JPY', '2026-12-01']);
    return 150;
  };
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 100_000, now, month, lookup));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 100_001, now, month, lookup),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && /1500000 JPY/.test(err.message),
  );
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 1, now, month, async () => undefined),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
});

test('CR6 payment volume: vendor payout run refuses with 402 before calling Stripe when the allowance is reached', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  db.seed('payments/spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent', amountCents: 900_000, paymentDate: `${month}-02` });
  db.seed('bills/bill-1', {
    id: 'bill-1', workspaceId: ws, vendorId: 'v1', vendorName: 'Vendor', number: 'BIL-1', date: `${month}-01`, dueDate: '2027-01-01',
    status: 'open', amountCents: 200_000, totalAmountCents: 200_000, amountPaidCents: 0, currency: 'USD',
  });
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body: {
      workspaceId: ws, cashAccountId: 'cash-1',
      payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: 'op-1', allocations: [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }] }],
    },
  } as never;
  let status = 0;
  let body: Record<string, unknown> = {};
  const res = { status(code: number) { status = code; return this; }, json(payload: Record<string, unknown>) { body = payload; return this; } } as never;
  await handlePayoutRun(req, res, { db: db as never, stripe: {} as never });
  assert.equal(status, 402);
  assert.equal(body.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.match(String(body.message), /Monthly payment volume limit reached/);
});

test('CR6 payment volume: retrying a committed payout operation does not count it as new volume', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_retry_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  const op = 'op-retry';
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }];
  db.seed('payments/spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent', amountCents: 700_000, paymentDate: `${month}-02`, currency: 'USD' });
  db.seed('payments/p_committed', {
    id: 'p_committed', workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, amountCents: 200_000,
    paymentDate: `${month}-03`, currency: 'USD', referenceNumber: 'tr_existing',
  });
  const effectiveDate = getDateInTimezoneISO(new Date(), undefined);
  const fp = { workspaceId: ws, uid: owner.uid, vendorId: 'v1', amountCents: 200_000, paymentDate: effectiveDate, cashAccountId: 'cash-1', allocations };
  const key = deriveScopedOperationKey(ws, 'PAYMENT_CREATE', op);
  db.seed(`idempotencyKeys/${key}`, {
    id: key, workspaceId: ws, actor: owner.uid, operationType: 'PAYMENT_CREATE', status: 'success',
    payloadHash: paymentRequestHash(fp),
    result: { paymentId: 'p_committed', payment: { currency: 'USD' }, ledgerTransaction: { totalAmountCents: 200_000 } },
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body: {
      workspaceId: ws, cashAccountId: 'cash-1',
      payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: op, allocations }],
    },
  } as never;
  let status = 0;
  let body: Record<string, unknown> = {};
  let transferCalls = 0;
  const stripe = { transfers: { create: async () => { transferCalls += 1; throw new Error('must not send a second transfer'); } } };
  const res = { status(code: number) { status = code; return this; }, json(payload: Record<string, unknown>) { status = status || 200; body = payload; return this; } } as never;
  await handlePayoutRun(req, res, { db: db as never, stripe: stripe as never });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.status, 'success');
  assert.equal((body.completed as Array<unknown>).length, 1);
  assert.equal((body.failed as Array<unknown>).length, 0);
  assert.equal(transferCalls, 0, 'the committed transfer is replayed, not sent again');
});

test('CR6 payment volume: a confirmed failed payout transfer is not counted until its transfer reference exists', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_fail_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-fail');
  const rejected = Object.assign(new Error('Transfer rejected by processor'), { type: 'StripeInvalidRequestError', statusCode: 400 });
  const first = await call({ transfers: { create: async () => { throw rejected; } } });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  assert.equal((first.payload.failed as Array<{ message: string }>)[0]?.message.includes('Transfer rejected'), true);
  const failedStored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal((failedStored?.data.payoutTransfer as { state?: string })?.state, 'refused', 'a confirmed Stripe 4xx is stored as refused');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 0, 'a confirmed failed payout is not counted');

});

test('CR6 payment volume: a confirmed failed payout retry must pass the capacity check again', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_retry_cap_cr6';
  const month = new Date().toISOString().slice(0, 7);
  const { call } = payoutRunFixture(db, ws, 'op-retry-cap');
  const rejected = Object.assign(new Error('Transfer rejected by processor'), { type: 'StripeInvalidRequestError', statusCode: 400 });
  const first = await call({ transfers: { create: async () => { throw rejected; } } });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  assert.equal((first.payload.failed as Array<unknown>).length, 1);
  const recorded = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal((recorded?.data.payoutTransfer as { state?: string })?.state, 'refused');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 0, 'the confirmed failure is not counted yet');

  // Other volume consumes the remaining allowance before the confirmed failure is retried.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 900_000, paymentDate: `${month}-02` });
  let transferCalls = 0;
  const retry = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_must_not_send' }; } } });
  assert.equal(retry.status, 402, JSON.stringify(retry.payload));
  assert.equal(retry.payload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.equal(transferCalls, 0, 'the confirmed-failure retry is refused before Stripe is called');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 900_000, 'only the other volume is counted');
});

test('CR6 payment volume: an unknown payout outcome is counted and its retry is not refused as new volume', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_unknown_cr6';
  const month = new Date().toISOString().slice(0, 7);
  const { call } = payoutRunFixture(db, ws, 'op-unknown');
  const lostResponse = { transfers: { create: async () => { throw new Error('socket hang up'); } } };
  const first = await call(lostResponse);
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  const stored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal((stored?.data.payoutTransfer as { state?: string })?.state, 'sending', 'a lost processor response stays in sending');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'an unknown outcome counts against the limit');

  // Other volume consumes the remaining allowance after the unknown outcome was already counted.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 900_000, paymentDate: `${month}-02` });
  let transferCalls = 0;
  const retry = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_unknown_retry' }; } } });
  assert.equal(retry.status, 200, JSON.stringify(retry.payload));
  assert.equal(transferCalls, 1, 'the retry is allowed because the operation is already counted, not new volume');
  assert.equal((retry.payload.completed as Array<unknown>).length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 1_100_000, 'the retried payout is counted once, not twice');
});

test('CR6 payment volume: a payout whose reference write fails is counted as unknown and recovers on retry', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_ref_write_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-ref-write');

  const originalCollection = db.collection.bind(db);
  let failReferenceWrite = true;
  db.collection = ((name: string) => {
    const collection = originalCollection(name);
    if (name !== 'payments') return collection;
    const originalDoc = collection.doc.bind(collection);
    collection.doc = (id: string) => {
      const ref = originalDoc(id);
      const originalUpdate = ref.update.bind(ref);
      ref.update = async (patch: Record<string, unknown>) => {
        if (failReferenceWrite && 'reference' in patch) {
          failReferenceWrite = false;
          throw new Error('reference write failed');
        }
        return originalUpdate(patch);
      };
      return ref;
    };
    return collection;
  }) as typeof db.collection;

  try {
    const first = await call({ transfers: { create: async () => ({ id: 'tr_issued_before_write_failed' }) } });
    assert.equal(first.status, 200, JSON.stringify(first.payload));
    assert.equal((first.payload.failed as Array<unknown>).length, 1);
    const stored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
    assert.equal((stored?.data.payoutTransfer as { state?: string })?.state, 'sending', 'a lost reference write leaves an unknown outcome');
    assert.equal(Boolean(stored?.data.reference), false, 'the failed reference write left no reference');
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'the possibly successful transfer is still counted');

    const retry = await call({ transfers: { create: async () => ({ id: 'tr_issued_before_write_failed' }) } });
    assert.equal(retry.status, 200, JSON.stringify(retry.payload));
    assert.equal((retry.payload.completed as Array<unknown>).length, 1);
    const recovered = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
    assert.equal((recovered?.data.payoutTransfer as { state?: string })?.state, 'sent');
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'recovery does not double count the transfer');
  } finally {
    db.collection = originalCollection;
  }
});

test('CR6 payment volume: checkout and payout reservations share one allowance, stay idempotent and expire', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payment_reservation_cr6';
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const wsData = { plan: 'free', currency: 'USD', maxMonthlyPaymentVolumeCents: 1_000_000 };
  seedWorkspace(db, ws, wsData);
  // An expired hold is released automatically and does not consume the allowance.
  const expiredId = paymentVolumeReservationId(ws, 'checkout:expired');
  db.seed(`paymentVolumeReservations/${expiredId}`, {
    id: expiredId, workspaceId: ws, month, key: 'checkout:expired', kind: 'checkout', amountCents: 900_000,
    expiresAt: new Date(now.getTime() - 1_000).toISOString(), createdAt: new Date(now.getTime() - 60_000).toISOString(),
  });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 0);

  const checkout = await reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'checkout:inv-1', amountCents: 600_000 },
  ], { now, month, kind: 'checkout' });
  assert.equal(checkout.length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 600_000, 'the active hold counts as used volume');

  // The same key and amount is an idempotent replay: it does not reserve twice.
  await reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'checkout:inv-1', amountCents: 600_000 },
  ], { now, month, kind: 'checkout' });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 600_000);

  // A payout spending the remaining headroom on top of the checkout hold is refused.
  await assert.rejects(
    () => reservePaymentVolumeCapacity(db as never, ws, wsData, [
      { key: 'payout:op-1', amountCents: 500_000 },
    ], { now, month, kind: 'payout' }),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
  );
  await releasePaymentVolumeReservation(db as never, checkout[0].id);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 0, 'releasing the hold gives the headroom back');
  await assert.doesNotReject(() => reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'payout:op-1', amountCents: 500_000 },
  ], { now, month, kind: 'payout' }));
});

test('CR6 payment volume: a payout reserves in its bills currency and rate, not workspace minor units', async () => {
  const month = new Date().toISOString().slice(0, 7);

  // USD books: a KWD 100.000 bill at 3.25 USD/KWD is $325.00 = 32,500 USD cents.
  // Old behaviour counted 100,000 minor units as $1,000.00, refusing this valid payout.
  const allowedDb = new MemoryDb();
  const allowedWs = 'ws_payout_kwd_allowed_cr6';
  allowedDb.seed('payments/spent', {
    workspaceId: allowedWs, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent_kwd',
    amountCents: 960_000, paymentDate: `${month}-02`, currency: 'USD',
  });
  const allowed = payoutRunFixture(allowedDb, allowedWs, 'op-kwd-ok', undefined, {
    maxMonthlyPaymentVolumeCents: 1_000_000, billCurrency: 'KWD', billExchangeRate: 3.25, billAmountCents: 100_000,
  });
  let allowedTransfers = 0;
  const ok = await allowed.call({ transfers: { create: async () => { allowedTransfers += 1; return { id: 'tr_kwd' }; } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.payload));
  assert.equal(allowedTransfers, 1);
  assert.equal(await monthlyPaymentVolumeCents(allowedDb as never, allowedWs), 992_500, '960,000 + 32,500 USD cents');

  // The same KWD bill over the remaining headroom is refused before any Stripe call.
  const refusedDb = new MemoryDb();
  const refusedWs = 'ws_payout_kwd_refused_cr6';
  refusedDb.seed('payments/spent', {
    workspaceId: refusedWs, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent_kwd_refused',
    amountCents: 968_000, paymentDate: `${month}-02`, currency: 'USD',
  });
  const refused = payoutRunFixture(refusedDb, refusedWs, 'op-kwd-no', undefined, {
    maxMonthlyPaymentVolumeCents: 1_000_000, billCurrency: 'KWD', billExchangeRate: 3.25, billAmountCents: 100_000,
  });
  let refusedTransfers = 0;
  const no = await refused.call({ transfers: { create: async () => { refusedTransfers += 1; return { id: 'tr_must_not_send_kwd' }; } } });
  assert.equal(no.status, 402, JSON.stringify(no.payload));
  assert.equal(no.payload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.equal(refusedTransfers, 0, 'the over-limit foreign-currency payout is refused before Stripe');

  // JPY books: a $2,000.00 (200,000 USD cents) bill at 150 JPY/USD is ¥300,000, not ¥200,000.
  const jpyDb = new MemoryDb();
  const jpyWs = 'ws_payout_jpy_cap_cr6';
  const jpy = payoutRunFixture(jpyDb, jpyWs, 'op-jpy-no', undefined, {
    wsCurrency: 'JPY', maxMonthlyPaymentVolumeCents: 250_000, billCurrency: 'USD', billExchangeRate: 150, billAmountCents: 200_000,
  });
  let jpyTransfers = 0;
  const jpyRefused = await jpy.call({ transfers: { create: async () => { jpyTransfers += 1; return { id: 'tr_jpy_must_not_send' }; } } });
  assert.equal(jpyRefused.status, 402, JSON.stringify(jpyRefused.payload));
  assert.equal(jpyTransfers, 0, 'the USD bill converts to its JPY value before admission');
});

test('CR6 payment volume: verified legacy payouts and voided processed payments keep their volume', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_legacy_void_cr6';
  const month = new Date().toISOString().slice(0, 7);
  seedWorkspace(db, ws, { plan: 'free', currency: 'USD', maxMonthlyPaymentVolumeCents: 2_000_000 });
  // Verified legacy payout: older metadata (no version marker), stored reference and sent state.
  db.seed('payments/p_legacy_sent', {
    workspaceId: ws, status: 'posted', paymentMethod: 'vendor_payout', currency: 'USD', amountCents: 200_000,
    paymentDate: `${month}-02`, reference: 'tr_legacy_sent', payoutTransfer: { state: 'sent', operationId: 'op-legacy' },
  });
  // Legacy unmarked payout with no reference is not proven processed.
  db.seed('payments/p_legacy_pending', {
    workspaceId: ws, status: 'posted', paymentMethod: 'vendor_payout', currency: 'USD', amountCents: 300_000,
    paymentDate: `${month}-03`, payoutTransfer: { state: 'pending', operationId: 'op-legacy-pending' },
  });
  // A voided online checkout was still charged: a void must not give the allowance back.
  db.seed('payments/p_checkout_void', {
    workspaceId: ws, status: 'void', currency: 'USD', amountCents: 500_000, paymentDate: `${month}-04`,
    metadata: { stripeSessionId: 'cs_void_kept' },
  });
  // A voided payout whose transfer was sent stays counted.
  db.seed('payments/p_payout_void_sent', {
    workspaceId: ws, status: 'void', paymentMethod: 'vendor_payout', currency: 'USD', amountCents: 400_000,
    paymentDate: `${month}-05`, payoutTransferMetadataVersion: 1, reference: 'tr_void_sent', payoutTransfer: { state: 'sent', operationId: 'op-void-sent' },
  });
  // A confirmed processor refusal (no reference, refused state) stays outside usage.
  db.seed('payments/p_payout_refused', {
    workspaceId: ws, status: 'void', paymentMethod: 'vendor_payout', currency: 'USD', amountCents: 700_000,
    paymentDate: `${month}-06`, payoutTransferMetadataVersion: 1, payoutTransfer: { state: 'refused', operationId: 'op-refused' },
  });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 1_100_000, 'legacy 200,000 + voided checkout 500,000 + voided sent payout 400,000');
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD', maxMonthlyPaymentVolumeCents: 2_000_000 }, 900_000));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD', maxMonthlyPaymentVolumeCents: 2_000_000 }, 900_001),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
  );
});

test('CR6 payment volume: payout admission uses the accounting month of the chosen payment date', async () => {
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  const previousDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const previousDate = previousDay.toISOString().slice(0, 10);
  const previousMonth = previousDate.slice(0, 7);

  // Current-month volume is at the cap, but a payout dated in the previous open month fits that month.
  const db = new MemoryDb();
  const ws = 'ws_payout_month_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-prev-month', previousDate);
  db.seed('payments/current_spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_current', amountCents: 900_000, paymentDate: `${currentMonth}-02` });
  const allowed = await call({ transfers: { create: async () => ({ id: 'tr_prev_month' }) } });
  assert.equal(allowed.status, 200, JSON.stringify(allowed.payload));
  assert.equal((allowed.payload.completed as Array<unknown>).length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now, currentMonth), 900_000, 'current month unchanged');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now, previousMonth), 200_000, 'accounted in the payment date month');

  // Previous-month volume is at the cap: the same chosen date is refused by admission.
  const blockedDb = new MemoryDb();
  const blockedWs = 'ws_payout_month_blocked_cr6';
  const blocked = payoutRunFixture(blockedDb, blockedWs, 'op-prev-month-blocked', previousDate);
  blockedDb.seed('payments/prev_spent', { workspaceId: blockedWs, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_prev_spent', amountCents: 900_000, paymentDate: `${previousMonth}-02` });
  const refused = await blocked.call({ transfers: { create: async () => ({ id: 'tr_must_not_send' }) } });
  assert.equal(refused.status, 402, JSON.stringify(refused.payload));
  assert.equal(refused.payload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
});
