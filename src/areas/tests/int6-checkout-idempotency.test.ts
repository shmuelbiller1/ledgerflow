/**
 * INT-6: a Stripe Checkout session is opened with one idempotency key per invoice + amount still due (the public
 * pay link) and per workspace + plan + price (the subscription checkout), so a double click cannot open two payable
 * sessions. Stripe is mocked: it records every call's key and, as Stripe does, gives the same session back for a key
 * it has seen. Runs when LF_TEST_DATABASE_URL is set.
 *
 * Worked figures (cents): invoice INV-7 for 100,000, nothing paid → two clicks → 2 calls, 1 key, 1 session, each for
 * 100,000. Then 40,000 is paid → due 100,000 − 40,000 = 60,000 → a new key and a session for 60,000.
 * Subscription: Pro twice → 1 key, 1 session; Enterprise → another key; after a subscription id is recorded, Pro again
 * → another key (a new subscription, not the old session).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { checkoutIdempotencyKey, checkoutParamsFingerprint, isIdempotencyInFlight } from '../server/services/stripeService';

test('the key: the same parts give the same key, any other amount another; unsafe characters are replaced; at most 255', () => {
  assert.equal(checkoutIdempotencyKey('inv1', 100_000, 'tok'), checkoutIdempotencyKey('inv1', 100_000, 'tok'));
  assert.notEqual(checkoutIdempotencyKey('inv1', 100_000, 'tok'), checkoutIdempotencyKey('inv1', 60_000, 'tok'));
  assert.equal(checkoutIdempotencyKey('a b', 'c/d'), 'checkout_a-b_c-d');
  assert.equal(checkoutIdempotencyKey('x'.repeat(400)).length, 255);
  // the same parameters, the same fingerprint; a renamed invoice at the same amount gets another one (no 24-hour lock-out)
  const params = { line_items: [{ price_data: { unit_amount: 100_000, product_data: { name: 'Invoice INV-1' } } }] };
  assert.equal(checkoutParamsFingerprint(params), checkoutParamsFingerprint(structuredClone(params)));
  assert.notEqual(checkoutParamsFingerprint(params), checkoutParamsFingerprint({ line_items: [{ price_data: { unit_amount: 100_000, product_data: { name: 'Invoice INV-1A' } } }] }));
  assert.equal(isIdempotencyInFlight({ type: 'StripeIdempotencyError' }), true);
  assert.equal(isIdempotencyInFlight(new Error('card declined')), false);
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('Checkout sessions with a mocked Stripe', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_int6_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = 'owner-1';
  const invoiceId = `${ws}_inv7`;
  const token = `pay_${crypto.randomBytes(12).toString('hex')}`;
  const calls: Array<{ params: Record<string, any>; key?: string; stripeAccount?: string }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const sessions = new Map<string, string>();
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const saved = { key: process.env.STRIPE_SECRET_KEY, app: process.env.APP_URL };
  const post = async (path: string, body: unknown = {}) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, string> };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    process.env.STRIPE_SECRET_KEY = 'sk_test_int6_mock';
    process.env.APP_URL = 'https://books.example.test';
    const { getStripe } = await import('../server/services/stripeService');
    const stripe = getStripe();
    // the mock: records the key; a key it has seen gets the same session back (Stripe's idempotency)
    (stripe.checkout.sessions as unknown as { create: unknown }).create = async (params: Record<string, unknown>, options?: { idempotencyKey?: string; stripeAccount?: string }) => {
      calls.push({ params, key: options?.idempotencyKey, stripeAccount: options?.stripeAccount });
      const k = options?.idempotencyKey || crypto.randomUUID();
      if (!sessions.has(k)) sessions.set(k, `cs_test_${sessions.size + 1}`);
      return { id: sessions.get(k), url: `https://checkout.stripe.test/${sessions.get(k)}` };
    };
    const express = (await import('express')).default;
    const { publicInvoiceRouter } = await import('../server/routes/publicInvoiceRoutes');
    const { billingRouter } = await import('../server/routes/billingRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'Pay links', currency: 'USD', members: [OWNER] });
    const now = new Date().toISOString();
    await db.collection('integrationConnections').doc(`${ws}_stripe`).set({ id: `${ws}_stripe`, workspaceId: ws, provider: 'stripe', displayName: 'Stripe', externalAccountId: 'acct_test_business', status: 'connected',
      scopes: [], credentialsEncrypted: null, credentialLastFour: null, tokenExpiresAt: null, syncCursor: null, lastSyncedAt: null, lastError: null, metadata: { chargesEnabled: true, feesPayer: 'account', usBankAccountAchPayments: 'active' }, createdBy: OWNER, createdAt: now, updatedAt: now });
    await db.collection('invoices').doc(invoiceId).set({
      workspaceId: ws, uid: OWNER, number: 'INV-7', customerName: 'Tenant', status: 'sent', currency: 'USD', paymentToken: token,
      amountCents: 100_000, amountPaidCents: 0, date: '2026-10-01', dueDate: '2026-10-31',
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: OWNER, email: 'owner@pay.test' }; next(); });
    app.use('/api/v1/invoices/public', publicInvoiceRouter);
    app.use('/api/v1/billing', billingRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    process.env.STRIPE_SECRET_KEY = saved.key;
    process.env.APP_URL = saved.app;
    for (const table of ['integrationConnections', 'invoices', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    const { getSupabase } = await import('../lib/db/client');
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
    await db.terminate();
  });

  test('a double click on the pay link: one key, one session for 100,000; after 40,000 paid, a new key for 60,000', async () => {
    const [first, second] = await Promise.all([post(`/api/v1/invoices/public/${token}/pay`), post(`/api/v1/invoices/public/${token}/pay`)]);
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal(first.body.url, second.body.url, 'the same session both times');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].key, calls[1].key, 'a double click sends the same key');
    assert.ok(calls[0].key?.startsWith(checkoutIdempotencyKey(invoiceId, 100_000, token.slice(-16))), 'keyed by invoice and amount');
    assert.deepEqual(calls.map(c => c.params.line_items[0].price_data.unit_amount), [100_000, 100_000]);

    await db.collection('invoices').doc(invoiceId).update({ amountPaidCents: 40_000, status: 'sent' });
    const third = await post(`/api/v1/invoices/public/${token}/pay`);
    assert.equal(third.status, 200);
    assert.notEqual(third.body.url, first.body.url);
    assert.ok(calls[2].key?.startsWith(checkoutIdempotencyKey(invoiceId, 60_000, token.slice(-16))), '100,000 − 40,000');
    assert.notEqual(calls[2].key, calls[0].key);
    assert.equal(calls[2].params.line_items[0].price_data.unit_amount, 60_000);
  });

  test('the selected rail, quoted fee and Stripe application fee agree; invalid rails never open a session', async () => {
    calls.length = 0;
    const card = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'card' });
    const bank = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'us_bank_account' });
    assert.equal(card.status, 200);
    assert.equal(bank.status, 200);
    // Remaining USD 600.00 = 60,000 cents, free plan: card 50bp = 300 cents; ACH 25bp = 150 cents.
    assert.deepEqual(calls.map(c => c.params.payment_method_types), [['card'], ['us_bank_account']]);
    assert.deepEqual(calls.map(c => c.params.metadata.rail), ['card', 'us_bank_account']);
    assert.deepEqual(calls.map(c => c.params.metadata.railSelectionVersion), ['1', '1']);
    assert.deepEqual(calls.map(c => c.params.payment_intent_data.application_fee_amount), [300, 150]);
    assert.deepEqual(calls.map(c => c.params.metadata.platformFeeCents), ['300', '150']);
    assert.notEqual(calls[0].key, calls[1].key);
    assert.equal((await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'other' })).status, 400);
    assert.equal(calls.length, 2);
  });

  test('the ACH option is hidden and refused in plain words until the connected account capability is active; card still works', async () => {
    calls.length = 0;
    const connRef = db.collection('integrationConnections').doc(`${ws}_stripe`);
    const original = (await connRef.get()).data()!;
    try {
      await connRef.set({ ...original, metadata: { ...original.metadata, usBankAccountAchPayments: 'pending' } });
      const hidden = await fetch(`${base}/api/v1/invoices/public/${token}`).then(r => r.json()) as { invoice: { payOnline: boolean; bankPayOnline?: boolean } };
      assert.equal(hidden.invoice.payOnline, true, 'card payments stay offered');
      assert.equal(hidden.invoice.bankPayOnline, false, 'bank transfer is hidden until active');
      const refused = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'us_bank_account' });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'US_BANK_PAYMENTS_NOT_AVAILABLE');
      assert.match(refused.body.error, /cannot take US bank transfer payments yet/);
      assert.equal(calls.length, 0, 'Stripe is not asked to open an invalid bank session');
      const card = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'card' });
      assert.equal(card.status, 200, JSON.stringify(card.body));
      assert.equal(calls.length, 1);
      await connRef.set({ ...original, metadata: { ...original.metadata, usBankAccountAchPayments: 'active' } });
      const offered = await fetch(`${base}/api/v1/invoices/public/${token}`).then(r => r.json()) as { invoice: { payOnline: boolean; bankPayOnline?: boolean } };
      assert.equal(offered.invoice.bankPayOnline, true);
      const bank = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'us_bank_account' });
      assert.equal(bank.status, 200, JSON.stringify(bank.body));
      assert.deepEqual(calls.at(-1)?.params.payment_method_types, ['us_bank_account']);
    } finally {
      await connRef.set(original);
    }
  });

  test('a JPY invoice refuses US bank transfer before Stripe and still permits a card session', async () => {
    calls.length = 0;
    await db.collection('invoices').doc(invoiceId).update({ currency: 'JPY' });
    try {
      const bank = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'us_bank_account' });
      assert.equal(bank.status, 400);
      assert.equal(calls.length, 0);
      const card = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'card' });
      assert.equal(card.status, 200, JSON.stringify(card.body));
      assert.deepEqual(calls[0].params.payment_method_types, ['card']);
      assert.equal(calls[0].params.line_items[0].price_data.currency, 'jpy');
    } finally {
      await db.collection('invoices').doc(invoiceId).update({ currency: 'USD' });
    }
  });

  test('the charge is a direct charge on the business\'s own Stripe account, with only the platform fee kept', () => {
    const intent = calls[0].params.payment_intent_data as { transfer_data?: { destination?: string } };
    assert.equal(calls[0].stripeAccount, 'acct_test_business');
    assert.equal(intent?.transfer_data, undefined, 'the business pays Stripe\'s processing fee, not the platform');
  });

  test('CA-30: a part that was asked for is what Stripe charges, with the fee of that part; two equal parts are two sessions; all of it on request', async () => {
    const id = `${ws}_part`;
    const code = `pay_${crypto.randomBytes(12).toString('hex')}`;
    const ref = db.collection('invoices').doc(id);
    await ref.set({ workspaceId: ws, uid: OWNER, number: 'INV-P', customerName: 'Tenant', status: 'sent', currency: 'USD', paymentToken: code,
      amountCents: 100_000, amountPaidCents: 0, date: '2026-10-01', dueDate: '2026-10-31', metadata: { askedUntilCents: 30_000 } });
    const from = calls.length;
    const pay = (body: unknown = {}) => post(`/api/v1/invoices/public/${code}/pay`, body);
    const shown = async () => ((await (await fetch(`${base}/api/v1/invoices/public/${code}`)).json()) as { invoice: Record<string, number> }).invoice;
    assert.deepEqual([(await shown()).payNowCents, (await shown()).remainingBalanceCents], [30_000, 100_000]);
    const first = await pay();
    const whole = await pay({ whole: true });
    await ref.update({ amountPaidCents: 30_000, status: 'partially_paid', metadata: { askedUntilCents: 60_000 } });
    const second = await pay();
    await ref.update({ amountPaidCents: 60_000, retainageCents: 10_000 });
    const rest = await pay();
    assert.deepEqual([first, whole, second, rest].map(r => r.status), [200, 200, 200, 200]);
    assert.deepEqual(calls.slice(from).map(c => c.params.line_items[0].price_data.unit_amount), [30_000, 100_000, 30_000, 30_000], 'the last: 40,000 due less 10,000 held back');
    assert.equal(new Set(calls.slice(from).map(c => c.key)).size, 4, 'each its own session');
    for (const call of calls.slice(from)) assert.ok((call.params.payment_intent_data.application_fee_amount ?? 0) < call.params.line_items[0].price_data.unit_amount);
  });

  test('LB-14: an invoice that names no currency is charged in its books\', not in dollars', async () => {
    calls.length = 0;
    await db.collection('workspaces').doc(ws).update({ currency: 'ILS' });
    await db.collection('invoices').doc(invoiceId).update({ currency: null });
    try {
      const card = await post(`/api/v1/invoices/public/${token}/pay`, { paymentMethod: 'card' });
      assert.equal(card.status, 200, JSON.stringify(card.body));
      assert.equal(calls[0].params.line_items[0].price_data.currency, 'ils');
      const page = await (await fetch(`${base}/api/v1/invoices/public/${token}`)).json() as { invoice: { currency: string } };
      assert.equal(page.invoice.currency, 'ILS', 'the page shows what is charged');
    } finally {
      await db.collection('workspaces').doc(ws).update({ currency: 'USD' });
      await db.collection('invoices').doc(invoiceId).update({ currency: 'USD' });
    }
  });

  test('LB-14: forints are sent to Stripe in hundredths, and books with no currency take no payment', async () => {
    calls.length = 0;
    await db.collection('invoices').doc(invoiceId).update({ currency: 'HUF' });
    try {
      assert.equal((await post(`/api/v1/invoices/public/${token}/pay`)).status, 200);
      assert.equal(calls[0].params.line_items[0].price_data.unit_amount, 6_000_000, '60,000 forints still due');
      await db.collection('workspaces').doc(ws).update({ currency: null });
      await db.collection('invoices').doc(invoiceId).update({ currency: null });
      const refused = await post(`/api/v1/invoices/public/${token}/pay`);
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'BOOKS_CURRENCY_MISSING');
      const page = await (await fetch(`${base}/api/v1/invoices/public/${token}`)).json() as { invoice: { payOnline: boolean } };
      assert.equal(page.invoice.payOnline, false, 'and the page shows no pay button');
      assert.equal(calls.length, 1);
    } finally {
      await db.collection('workspaces').doc(ws).update({ currency: 'USD' });
      await db.collection('invoices').doc(invoiceId).update({ currency: 'USD' });
    }
  });

  test('LB-14: when the books cannot be read nothing is charged or shown in a guessed currency', async () => {
    calls.length = 0;
    await db.collection('invoices').doc(invoiceId).update({ currency: null });
    const collection = db.collection;
    db.collection = ((name: string) => { if (name === 'workspaces') throw new Error('read failed'); return collection.call(db, name); }) as typeof db.collection;
    try {
      assert.equal((await post(`/api/v1/invoices/public/${token}/pay`)).status, 500);
      assert.equal((await fetch(`${base}/api/v1/invoices/public/${token}`)).status, 500);
      assert.equal(calls.length, 0);
    } finally {
      db.collection = collection;
      await db.collection('invoices').doc(invoiceId).update({ currency: 'USD' });
    }
  });

  test('a business with no connected Stripe account: refused before any Stripe call (the money would land with the platform)', async () => {
    const before = calls.length;
    const otherWs = `${ws}_noconnect`, otherToken = `${token}nc`;
    await db.collection('workspaces').doc(otherWs).set({ uid: OWNER, name: 'Not connected', currency: 'USD', members: [OWNER] });
    await db.collection('invoices').doc(`${invoiceId}_nc`).set({
      workspaceId: otherWs, uid: OWNER, number: 'INV-8', customerName: 'Tenant', status: 'sent', currency: 'USD', paymentToken: otherToken,
      amountCents: 50_000, amountPaidCents: 0, date: '2026-10-01', dueDate: '2026-10-31',
    });
    try {
      const res = await post(`/api/v1/invoices/public/${otherToken}/pay`);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(res.body.code, 'ONLINE_PAYMENTS_NOT_SET_UP');
      assert.equal(calls.length, before, 'no checkout session was opened');
      const view = await fetch(`${base}/api/v1/invoices/public/${otherToken}`).then(r => r.json()) as { invoice: { payOnline: boolean } };
      assert.equal(view.invoice.payOnline, false, 'the page is told not to offer online payment');
      const connected = await fetch(`${base}/api/v1/invoices/public/${token}`).then(r => r.json()) as { invoice: { payOnline: boolean } };
      assert.equal(connected.invoice.payOnline, true);
      // a dinar invoice of 10.000 asked for 5.001, which the card company cannot take exactly: the whole can still be paid
      await db.collection('invoices').doc(`${invoiceId}_nc`).set({
        workspaceId: ws, uid: OWNER, number: 'INV-9', customerName: 'Tenant', status: 'sent', currency: 'KWD', exchangeRate: 3, paymentToken: otherToken,
        amountCents: 10_000, amountPaidCents: 0, date: '2026-10-01', dueDate: '2026-10-31', metadata: { askedUntilCents: 5_001 },
      });
      const part = await fetch(`${base}/api/v1/invoices/public/${otherToken}`).then(r => r.json()) as { invoice: Record<string, unknown> };
      assert.deepEqual([part.invoice.payOnline, part.invoice.payPartOnline, part.invoice.payNowCents], [true, false, 5_001]);
    } finally {
      await db.pool.query('delete from public.invoices where id = $1', [`${invoiceId}_nc`]).catch(() => {});
      await db.pool.query('delete from public.workspaces where id = $1', [otherWs]).catch(() => {});
    }
  });

  test('before the card-payment key is added: the billing status says so and a checkout is refused in plain words', async () => {
    const { getStripe, setStripeForTest } = await import('../server/services/stripeService');
    const client = getStripe(), key = process.env.STRIPE_SECRET_KEY;
    const ready = async () => (await fetch(`${base}/api/v1/billing/status?workspaceId=${ws}`).then(r => r.json()) as { checkoutReady?: boolean }).checkoutReady;
    assert.equal(await ready(), true);
    setStripeForTest(null);
    delete process.env.STRIPE_SECRET_KEY;
    try {
      assert.equal(await ready(), false);
      for (const [path, body] of [['checkout', { plan: 'pro' }], ['portal', {}], ['verify-session', { session_id: 'cs_1' }]] as const) {
        const res = await post(`/api/v1/billing/${path}`, { workspaceId: ws, ...body });
        assert.equal(res.status, 503, `${path}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'PAYMENTS_NOT_SET_UP');
        assert.doesNotMatch(res.body.message, /STRIPE|KEY/, 'no setting name reaches the person');
      }
    } finally {
      process.env.STRIPE_SECRET_KEY = key;
      setStripeForTest(client);
    }
  });

  test('the subscription checkout: Pro twice is one key and one session; Enterprise or a new subscription is another', async () => {
    calls.length = 0;
    const a = await post('/api/v1/billing/checkout', { workspaceId: ws, plan: 'pro' });
    const b = await post('/api/v1/billing/checkout', { workspaceId: ws, plan: 'pro' });
    assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify(a.body));
    assert.equal(a.body.url, b.body.url);
    assert.ok(calls[0].key?.startsWith(`checkout_subscription_${ws}_pro_`), calls[0].key);
    assert.equal(calls[0].key, calls[1].key);
    const enterprise = await post('/api/v1/billing/checkout', { workspaceId: ws, plan: 'enterprise' });
    assert.equal(enterprise.status, 200, JSON.stringify(enterprise.body));
    assert.notEqual(calls[2].key, calls[0].key);
    // a workspace that already pays opens no second checkout (it would start a second subscription);
    // the key still carries the subscription (src/server/routes/billingRoutes.ts) for when one has ended
    await db.collection('workspaces').doc(ws).update({ stripeSubscriptionId: 'sub_old' });
    const second = await post('/api/v1/billing/checkout', { workspaceId: ws, plan: 'pro' });
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(calls.length, 3, 'Stripe was not asked for a second subscription');
  });
});
