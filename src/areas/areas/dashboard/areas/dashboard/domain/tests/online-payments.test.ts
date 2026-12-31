/**
 * Invoices paid online through the payment link (K-11, src/server/services/onlinePaymentService.ts):
 * the Stripe webhook becomes a real payment record + one ledger entry in the home currency, into a
 * Stripe Clearing account; replays do nothing; another currency is not booked; a bank debit still
 * clearing waits; paying more than is due leaves the rest unapplied. Needs LF_TEST_DATABASE_URL.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Firestore } from '../server/db/pgFirestore';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Invoices paid online', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_online_${crypto.randomBytes(4).toString('hex')}`;
  const id = (name: string) => `${ws}_${name}`;
  let db: Firestore;
  let record: typeof import('../server/services/onlinePaymentService').recordStripeInvoicePayment;
  const session = (invoice: string, fields: Record<string, unknown> = {}) => ({
    id: `cs_${invoice}`, payment_status: 'paid', amount_total: 10000, currency: 'eur', payment_intent: `pi_${invoice}`,
    metadata: { invoiceId: id(invoice), workspaceId: ws, railSelectionVersion: '1', rail: 'card', platformFeeCents: '50' }, ...fields,
  });

  before(async () => {
    process.env.DATABASE_URL = url;
    ({ recordStripeInvoicePayment: record } = await import('../server/services/onlinePaymentService'));
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: `${ws}-owner`, name: 'Online Co', currency: 'USD', timezone: 'UTC' });
    await db.collection('chartAccounts').doc(id('ar')).set({ workspaceId: ws, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1200' });
    const inv = (name: string, fields: Record<string, unknown> = {}) => db.collection('invoices').doc(id(name)).set({
      workspaceId: ws, customerId: id('c'), customerName: 'Acme', number: name, amountCents: 10000, currency: 'EUR', exchangeRate: 1.1, status: 'sent', date: '2026-09-01', ...fields,
    });
    await inv('a');
    await inv('b');
    await inv('c', { amountCents: 6000 });
    await inv('d');
    await inv('e', { currency: 'USD' });
    await inv('f');
    await inv('g');
    await inv('jpy', { currency: 'JPY', exchangeRate: 0.0067 });
    await inv('kwd', { currency: 'KWD', exchangeRate: 3.25 });
  });

  after(async () => {
    for (const table of ['transactions', 'payments', 'invoices', 'chartAccounts', 'auditLogs', 'notifications', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.pool.query(`delete from public."stripeProcessedEvents" where workspace_id = $1`, [ws]);
    await db.terminate();
  });

  test('a paid session is a payment record, the invoice is paid, the ledger gets the home-currency amount', async () => {
    const out = await record(db, `evt_${ws}_1`, 'checkout.session.completed', session('a'));
    assert.equal(out.status, 'recorded');
    const payment = (await db.collection('payments').doc((out as { paymentId: string }).paymentId).get()).data();
    assert.equal(payment?.direction, 'received');
    assert.equal(payment?.method, 'card');
    assert.equal(payment?.currency, 'EUR');
    assert.equal((await db.collection('invoices').doc(id('a')).get()).data()?.status, 'paid');
    const tx = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
    assert.equal(tx.length, 1);
    assert.deepEqual(tx[0].lines.map((l: { amountCents: number }) => l.amountCents), [11000, -11000]);
    const clearing = (await db.collection('chartAccounts').doc(`${ws}_stripe_clearing`).get()).data();
    assert.equal(clearing?.name, 'Stripe Clearing');
    assert.equal(tx[0].lines[0].accountId, `${ws}_stripe_clearing`);
    const notes = await db.collection('notifications').where('workspaceId', '==', ws).get();
    assert.equal(notes.docs.length, 1, 'the owner is told');
  });

  test('the same event again does nothing', async () => {
    assert.equal((await record(db, `evt_${ws}_1`, 'checkout.session.completed', session('a'))).status, 'already_processed');
    assert.equal((await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length, 1);
  });

  test('different event IDs for an already-paid session never create a second payment', async () => {
    const prior = await db.collection('payments').where('workspaceId', '==', ws).get();
    assert.equal((await db.collection('chartAccounts').doc(`${ws}_customer_deposits`).get()).exists, false);
    assert.equal((await record(db, `evt_${ws}_different`, 'checkout.session.async_payment_succeeded', session('a'))).status, 'already_processed');
    assert.equal((await db.collection('chartAccounts').doc(`${ws}_customer_deposits`).get()).exists, false, 'a duplicate must not create an unrelated deposits account');
    assert.equal((await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length, prior.docs.length);
    assert.equal((await db.collection('invoices').doc(id('a')).get()).data()?.amountPaidCents, 10000);
  });

  test('concurrent paid events for one session settle exactly once', async () => {
    const beforePayments = (await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length;
    const beforeEntries = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length;
    const outcomes = await Promise.all([
      record(db, `evt_${ws}_race1`, 'checkout.session.completed', session('g')),
      record(db, `evt_${ws}_race2`, 'checkout.session.async_payment_succeeded', session('g')),
    ]);
    assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), ['already_processed', 'recorded']);
    assert.equal((await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length, beforePayments + 1);
    assert.equal((await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length, beforeEntries + 1);
    assert.equal((await db.collection('invoices').doc(id('g')).get()).data()?.amountPaidCents, 10000);
  });

  test('another currency is not booked; a debit still clearing waits', async () => {
    assert.equal((await record(db, `evt_${ws}_2`, 'checkout.session.completed', session('b', { currency: 'usd' }))).status, 'currency_mismatch');
    assert.equal((await record(db, `evt_${ws}_3`, 'checkout.session.completed', session('d', { payment_status: 'unpaid' }))).status, 'pending');
    assert.equal((await db.collection('invoices').doc(id('d')).get()).data()?.paymentStatus, 'pending_settlement');
    assert.equal((await record(db, `evt_${ws}_4`, 'checkout.session.async_payment_succeeded', session('d'))).status, 'recorded', 'then the success event records it');
  });

  test('a late pending event does not regress an already settled invoice', async () => {
    const prior = (await db.collection('invoices').doc(id('d')).get()).data();
    const result = await record(db, `evt_${ws}_late_pending`, 'checkout.session.completed', session('d', { payment_status: 'unpaid' }));
    const after = (await db.collection('invoices').doc(id('d')).get()).data();
    assert.equal(result.status, 'already_processed');
    assert.equal(after?.paymentStatus, prior?.paymentStatus);
    assert.equal(after?.amountPaidCents, 10000);
  });

  test('ACH is persisted as a bank transfer, with the fee from its own single-rail session', async () => {
    const out = await record(db, `evt_${ws}_ach`, 'checkout.session.async_payment_succeeded', session('e', {
      currency: 'usd', metadata: { invoiceId: id('e'), workspaceId: ws, railSelectionVersion: '1', rail: 'us_bank_account', platformFeeCents: '25' },
    }));
    assert.equal(out.status, 'recorded');
    const payment = (await db.collection('payments').doc((out as { paymentId: string }).paymentId).get()).data();
    assert.equal(payment?.paymentMethod, 'bank_transfer');
    assert.equal(payment?.method, 'bank_transfer');
    assert.deepEqual(payment?.metadata, { stripeSessionId: 'cs_e', rail: 'us_bank_account', platformFeeCents: 25 });
  });

  test('a pre-change mixed-rail session is recorded without falsely claiming card', async () => {
    const out = await record(db, `evt_${ws}_old`, 'checkout.session.completed', session('f', {
      metadata: { invoiceId: id('f'), workspaceId: ws, rail: 'card', platformFeeCents: '50' },
    }));
    assert.equal(out.status, 'recorded');
    const payment = (await db.collection('payments').doc((out as { paymentId: string }).paymentId).get()).data();
    assert.equal(payment?.method, 'other');
    assert.equal(payment?.paymentMethod, 'other');
    assert.deepEqual(payment?.metadata, { stripeSessionId: 'cs_f', rail: 'unknown' });
  });

  test('a distinct paid session on a paid invoice remains a real payment and excess needs review', async () => {
    const before = (await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length;
    const out = await record(db, `evt_${ws}_second_session`, 'checkout.session.completed', session('a', { id: 'cs_second_a', payment_intent: 'pi_second_a' }));
    assert.equal(out.status, 'recorded');
    const payment = (await db.collection('payments').doc((out as { paymentId: string }).paymentId).get()).data();
    assert.equal(payment?.unappliedCents, 10000);
    assert.equal(payment?.refundReview?.status, 'open');
    assert.equal((await db.collection('payments').where('workspaceId', '==', ws).get()).docs.length, before + 1);
    assert.equal((await record(db, `evt_${ws}_second_session_replay`, 'checkout.session.async_payment_succeeded', session('a', { id: 'cs_second_a', payment_intent: 'pi_second_a' }))).status, 'already_processed');
  });

  test('JPY and KWD online payments preserve minor units and home-currency ledger amounts', async () => {
    // 10,000 yen × $0.0067 = $67.00; 10,000 fils = KWD 10 × $3.25 = $32.50.
    for (const [key, currency, expectedHomeMinor] of [['jpy', 'jpy', 6700], ['kwd', 'kwd', 3250]] as const) {
      const outcome = await record(db, `evt_${ws}_${key}`, 'checkout.session.completed', session(key, { currency }));
      assert.equal(outcome.status, 'recorded');
      const paymentId = (outcome as { paymentId: string }).paymentId;
      const payment = (await db.collection('payments').doc(paymentId).get()).data();
      assert.equal(payment?.currency, currency.toUpperCase());
      assert.equal(payment?.amountCents, 10000);
      assert.equal((await db.collection('invoices').doc(id(key)).get()).data()?.amountPaidCents, 10000);
      const ledger = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
      const entry = ledger.find(row => row.metadata?.paymentId === paymentId);
      assert.ok(entry, `missing ledger entry for ${key}`);
      assert.deepEqual(entry.lines.map((line: { amountCents: number }) => line.amountCents), [expectedHomeMinor, -expectedHomeMinor]);
      const event = (await db.collection('stripeProcessedEvents').doc(`evt_${ws}_${key}`).get()).data();
      assert.equal(event?.currency, currency.toUpperCase());
    }
  });

  test('every outcome is kept with its workspace, for Settings → Incoming events (K-37)', async () => {
    const event = async (n: number) => (await db.collection('stripeProcessedEvents').doc(`evt_${ws}_${n}`).get()).data() || {};
    assert.deepEqual([(await event(1)).outcome, (await event(1)).workspaceId], ['recorded', ws]);
    assert.deepEqual([(await event(2)).outcome, (await event(2)).workspaceId], ['currency_mismatch', ws]);
    assert.deepEqual([(await event(3)).outcome, (await event(3)).workspaceId], ['pending', ws]);
    assert.equal((await event(4)).outcome, 'recorded');
  });

  test('paying more than is due: the invoice is paid, the rest stays unapplied', async () => {
    const out = await record(db, `evt_${ws}_5`, 'checkout.session.completed', session('c'));
    const payment = (await db.collection('payments').doc((out as { paymentId: string }).paymentId).get()).data();
    assert.equal(payment?.unappliedCents, 4000);
    assert.equal((await db.collection('invoices').doc(id('c')).get()).data()?.amountPaidCents, 6000);
  });
});
