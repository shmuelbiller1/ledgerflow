/**
 * CR-D1: online invoice payments are direct charges on the business's own connected Stripe account, whose Stripe
 * fees are paid by that account, not by LedgerFlow. The business's books book the real fee Stripe took from the
 * charge, never a fee estimated from a rate. The Stripe fee below is made up, like a Stripe test object would give.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStripeConnectStartCommand } from '../server/commands/integrations';
import { createStripeConnectSyncAdapter, createStripeConnectWebhookProcessor, refreshStripeConnectStatus, registerStripeConnectWebhookProcessor, setStripeConnectClientForTests, startStripeConnectOnboarding, type StripeConnectClientLike } from '../server/integrations/stripeConnectService';
import { handleInboundProviderWebhook, signInboundWebhookPayload } from '../server/integrations/inboundWebhookGateway';
import { registerIntegrationSyncAdapter, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { clearingAccountId } from '../server/services/onlinePaymentService';
import { connectedPaymentAccount, connectedPaymentRails } from '../server/services/onlinePaymentAccount';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { live, registerStripeTestCleanup, StripeTestDb, type Row } from './helpers/stripeConnectTestUtils';

registerStripeTestCleanup();

/** MemoryDb stages a set() then update() on the same payment as only the update; act like Firestore for that merge. */
class SettlingTestDb extends StripeTestDb {
  override runTransaction<T>(handler: (tx: never) => Promise<T>): Promise<T> {
    return super.runTransaction(async tx => {
      const staged = new Map<string, Record<string, unknown>>();
      const wrapped = new Proxy(tx as unknown as Record<PropertyKey, unknown>, {
        get(target, prop) {
          if (prop === 'set') return (ref: { path?: string }, data: Record<string, unknown>, options?: { merge?: boolean }) => {
            const path = String(ref?.path || '');
            staged.set(path, { ...(staged.get(path) || {}), ...(data || {}) });
            return tx.set(ref, data, options);
          };
          if (prop === 'update') return (ref: { path?: string }, data: Record<string, unknown>) => {
            const path = String(ref?.path || '');
            const prior = staged.get(path);
            if (prior) {
              const merged = { ...prior, ...(data || {}) };
              staged.set(path, merged);
              return tx.set(ref, merged);
            }
            return tx.update(ref, data);
          };
          const value = target[prop];
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(tx) : value;
        },
      });
      return handler(wrapped as never);
    });
  }
}

/** 100.00 invoice payment by direct charge: Stripe took 3.20 (made-up test fee), plus the platform's 1.50 application fee. */
const directRows: Row[] = [
  { id: 'txn_direct', amount: 10_000, fee: 320, net: 9_680, currency: 'usd', created: 1764400000, type: 'charge', status: 'available', description: 'Invoice INV-D1',
    source: { id: 'ch_direct', payment_intent: 'pi_direct', metadata: { invoiceId: 'inv_direct', workspaceId } } },
  { id: 'txn_app_fee', amount: -150, fee: 0, net: -150, currency: 'usd', created: 1764400001, type: 'application_fee', status: 'available', description: 'Application fee', source: null },
];

function fakeStripe(rows: Row[], created: Array<Record<string, unknown>> = [], accountOverrides: Record<string, unknown> = {}): StripeConnectClientLike {
  const account = { id: 'acct_direct', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', business_profile: { name: 'Harbor Supply' }, controller: { fees: { payer: 'account' } }, ...accountOverrides };
  return {
    accounts: {
      async create(params) { created.push(params as unknown as Record<string, unknown>); return account; },
      async retrieve() { return { ...account, requirements: { disabled_reason: null } }; },
    },
    accountLinks: { async create() { return { url: 'https://connect.stripe.com/setup/s/acct_direct/test', expires_at: 1800000000 }; } },
    balanceTransactions: { async list() { return { data: rows, has_more: false }; } },
    charges: { async retrieve(id, _params, options) { assert.equal(options?.stripeAccount, 'acct_direct'); return { id, source_transfer: null }; } },
  };
}

async function connect(db: StripeTestDb, rows: Row[], created: Array<Record<string, unknown>> = [], accountOverrides: Record<string, unknown> = {}) {
  seedWorkspace(db, workspaceId, { twoStepVerified: true, currency: 'USD' });
  const account = (id: string, name: string, type: string, extra = {}) => db.collection('chartAccounts').doc(id).set({ workspaceId, name, type, code: id, ...extra });
  await account('rev', 'Sales', 'income'); await account('fees', 'Bank fees', 'expense'); await account('bank', 'Checking', 'asset', { role: 'cash' }); await account('receivable', 'Accounts Receivable', 'asset', { category: 'Receivables' });
  setStripeConnectClientForTests(fakeStripe(rows, created, accountOverrides));
  const input = { returnUrl: 'https://app.example/?stripe=return', refreshUrl: 'https://app.example/?stripe=refresh', country: 'US', payoutBankAccountId: 'bank', feeAccountId: 'fees', revenueAccountId: 'rev' };
  const person = { ...owner, twoFactorVerified: true, amr: [{ method: 'pwd' }, { method: 'totp' }] };
  const answer = await runRegisteredCommand(fakeRequest(person as never, input), { definition: integrationStripeConnectStartCommand, workspaceId, input }, runnerDependencies(db));
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return (answer.data as { connection: { id: string; metadata?: Record<string, unknown> } }).connection;
}

const paid = async (db: StripeTestDb) => {
  const cashAccountId = await clearingAccountId(live(db), workspaceId);
  await db.collection('payments').doc('pay_direct').set({ workspaceId, referenceNumber: 'pi_direct', amountCents: 10_000, status: 'posted', cashAccountId, metadata: { stripeSessionId: 'cs_direct' } });
  await db.collection('transactions').doc('entry_direct').set({ workspaceId, date: '2026-12-01', status: 'completed', type: 'actual', currency: 'USD', exchangeRate: 1, metadata: { paymentId: 'pay_direct', type: 'payment-posting' },
    lines: [{ accountId: cashAccountId, amountCents: 10_000 }, { accountId: 'ar', amountCents: -10_000 }] });
};

describe('CR-D1: invoice payments use direct charges and book Stripe\'s real fee', () => {
  test('new connected accounts pay their own Stripe fees, and can take direct-charge invoice payments', async () => {
    const db = new StripeTestDb();
    const created: Array<Record<string, unknown>> = [];
    const connection = await connect(db, [], created);
    assert.equal((connection.metadata as Record<string, unknown>).feesPayer, 'account');
    assert.deepEqual((created[0].controller as { fees: unknown }).fees, { payer: 'account' }, 'legacy type: express would make the platform pay');
    assert.equal(created[0].type, undefined);
    assert.deepEqual(created[0].capabilities, { card_payments: { requested: true }, transfers: { requested: true }, us_bank_account_ach_payments: { requested: true } }, 'ACH capability is requested for a US connected account');
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), 'acct_direct');
    assert.deepEqual(await connectedPaymentRails(live(db), workspaceId), { accountId: 'acct_direct', bankTransfer: false }, 'bank is not offered until Stripe says the capability is active');
    const ref = db.collection('integrationConnections').doc(connection.id);
    const saved = (await ref.get()).data()!;
    await ref.set({ ...saved, metadata: { ...(saved.metadata as object), feesPayer: 'application_express' } });
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), null, 'a legacy account where the platform pays Stripe fees is not used');
  });

  test('ACH capability is requested only for US accounts, and a refusal still lets card onboarding finish', async () => {
    const baseAccount = { id: 'acct_ach', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', business_profile: { name: 'Harbor Supply' }, controller: { fees: { payer: 'account' } } };
    const usCalls: Array<Record<string, unknown>> = [];
    const usDb = new StripeTestDb();
    seedWorkspace(usDb, workspaceId, { twoStepVerified: true, currency: 'USD' });
    const usFake: StripeConnectClientLike = {
      accounts: {
        async create(params) {
          usCalls.push(params as unknown as Record<string, unknown>);
          if ('us_bank_account_ach_payments' in (params.capabilities as Record<string, unknown>)) {
            throw Object.assign(new Error('The capability us_bank_account_ach_payments is not available for this account'), { statusCode: 400 });
          }
          return baseAccount;
        },
        async retrieve() { return { ...baseAccount, requirements: { disabled_reason: null } }; },
      },
      accountLinks: { async create() { return { url: 'https://connect.stripe.com/setup/s/acct_ach/test', expires_at: 1800000000 }; } },
    };
    const usStarted = await startStripeConnectOnboarding(live(usDb), { workspaceId, actorUid: owner.uid, returnUrl: 'https://app.example/a', refreshUrl: 'https://app.example/b', country: 'US' }, { stripe: usFake });
    assert.equal(usStarted.connection.externalAccountId, 'acct_ach');
    assert.equal(usCalls.length, 2, 'Stripe refused the ACH capability, so card onboarding is tried without it');
    assert.deepEqual(usCalls[0].capabilities, { card_payments: { requested: true }, transfers: { requested: true }, us_bank_account_ach_payments: { requested: true } });
    assert.deepEqual(usCalls[1].capabilities, { card_payments: { requested: true }, transfers: { requested: true } });

    const caCalls: Array<Record<string, unknown>> = [];
    const caDb = new StripeTestDb();
    seedWorkspace(caDb, workspaceId, { twoStepVerified: true, currency: 'USD' });
    const caFake: StripeConnectClientLike = {
      accounts: {
        async create(params) { caCalls.push(params as unknown as Record<string, unknown>); return { ...baseAccount, id: 'acct_ca', country: 'CA' }; },
        async retrieve() { return { ...baseAccount, id: 'acct_ca', country: 'CA', requirements: { disabled_reason: null } }; },
      },
      accountLinks: { async create() { return { url: 'https://connect.stripe.com/setup/s/acct_ca/test', expires_at: 1800000000 }; } },
    };
    const caStarted = await startStripeConnectOnboarding(live(caDb), { workspaceId, actorUid: owner.uid, returnUrl: 'https://app.example/a', refreshUrl: 'https://app.example/b', country: 'CA' }, { stripe: caFake });
    assert.equal(caStarted.connection.externalAccountId, 'acct_ca');
    assert.deepEqual(caCalls[0].capabilities, { card_payments: { requested: true }, transfers: { requested: true } }, 'a non-US account is not asked for US bank ACH');
  });

  test('the bank rail is offered only after the connected account ACH capability is active', async () => {
    const db = new StripeTestDb();
    const connection = await connect(db, [], [], { capabilities: { us_bank_account_ach_payments: 'pending' } });
    assert.equal((connection.metadata as Record<string, unknown>).usBankAccountAchPayments, 'pending');
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    assert.deepEqual(await connectedPaymentRails(live(db), workspaceId), { accountId: 'acct_direct', bankTransfer: false });
    setStripeConnectClientForTests(fakeStripe([], [], { capabilities: { us_bank_account_ach_payments: 'active' } }));
    await refreshStripeConnectStatus(live(db), { workspaceId, connectionId: connection.id, actorUid: owner.uid });
    const metadata = (await db.collection('integrationConnections').doc(connection.id).get()).data()!.metadata as Record<string, unknown>;
    assert.equal(metadata.usBankAccountAchPayments, 'active');
    assert.deepEqual(await connectedPaymentRails(live(db), workspaceId), { accountId: 'acct_direct', bankTransfer: true });
  });

  test('a direct charge invoice payment books Stripe\'s 3.20 fee and the 1.50 platform fee once, not the sale again', async () => {
    const db = new StripeTestDb();
    const connection = await connect(db, directRows);
    await paid(db);
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId: connection.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed', JSON.stringify(result));
    } finally { unregister(); }
    const clearing = await clearingAccountId(live(db), workspaceId);
    const entries = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
      .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting')
      .map(d => Object.fromEntries((d.data() as { lines: Array<{ accountId: string; amountCents: number }> }).lines.map(l => [l.accountId, l.amountCents])))
      .sort((a, b) => Number(a.fees) - Number(b.fees));
    assert.deepEqual(entries, [{ fees: 150, [clearing]: -150 }, { fees: 320, [clearing]: -320 }]);
    const waiting = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { status: string });
    assert.deepEqual(waiting.filter(e => e.status === 'open'), []);
  });

  test('the Connect webhook refuses another workspace\'s invoice and records a failed bank payment on its own', async () => {
    const db = new StripeTestDb();
    await db.collection('invoices').doc('inv_other').set({ workspaceId: 'another-workspace', number: 'O-1' });
    await db.collection('invoices').doc('inv_own').set({ workspaceId, number: 'D-1' });
    const notice = (eventType: string, id: string, invoiceId: string) => createStripeConnectWebhookProcessor()({
      db: live(db), eventType, externalEventId: id, connection: { id: 'conn', workspaceId, externalAccountId: 'acct_direct', metadata: { livemode: false } },
      payload: { livemode: false, account: 'acct_direct', data: { object: { id: `cs_${id}`, payment_status: 'paid', currency: 'usd', amount_total: 10_000, metadata: { invoiceId } } } },
    } as never);
    await assert.rejects(notice('checkout.session.completed', 'evt_other', 'inv_other'), /does not belong/);
    assert.equal((await db.collection('stripeProcessedEvents').doc('evt_other').get()).exists, false);
    await notice('checkout.session.async_payment_failed', 'evt_failed', 'inv_own');
    assert.equal((await db.collection('stripeProcessedEvents').doc('evt_failed').get()).data()?.outcome, 'payment_failed');
  });

  test('a direct bank payment row (type payment) is handled as the invoice payment, not a second sale', async () => {
    const db = new StripeTestDb();
    const bankRows: Row[] = [{
      id: 'txn_bank', amount: 10_000, fee: 320, net: 9_680, currency: 'usd', created: 1764400000, type: 'payment', status: 'available', description: 'Invoice INV-B',
      source: { id: 'ch_bank', payment_intent: 'pi_bank', metadata: { invoiceId: 'inv_bank', workspaceId }, source_transfer: null },
    }];
    const connection = await connect(db, bankRows);
    const cashAccountId = await clearingAccountId(live(db), workspaceId);
    await db.collection('payments').doc('pay_bank').set({ workspaceId, referenceNumber: 'pi_bank', amountCents: 10_000, status: 'posted', cashAccountId, metadata: { stripeSessionId: 'cs_bank' } });
    await db.collection('transactions').doc('entry_bank').set({ workspaceId, date: '2026-12-01', status: 'completed', type: 'actual', currency: 'USD', exchangeRate: 1, metadata: { paymentId: 'pay_bank', type: 'payment-posting' },
      lines: [{ accountId: cashAccountId, amountCents: 10_000 }, { accountId: 'ar', amountCents: -10_000 }] });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId: connection.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed', JSON.stringify(result));
    } finally { unregister(); }
    const booked = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
      .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting')
      .map(d => Object.fromEntries((d.data() as { lines: Array<{ accountId: string; amountCents: number }> }).lines.map(l => [l.accountId, l.amountCents])));
    assert.deepEqual(booked, [{ fees: 320, [cashAccountId]: -320 }], 'only the fee is booked; the sale was already recorded by checkout');
    const waiting = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { status: string });
    assert.deepEqual(waiting.filter(e => e.status === 'open'), []);
  });

  /** A refund row whose original charge is one of our invoice charges: it waits for a person, and nothing is booked. */
  async function heldInvoiceRefund(type: string, refundId: string, chargeId: string) {
    const db = new StripeTestDb();
    const refundRows: Row[] = [{
      id: 'txn_refund', amount: -10_000, fee: 0, net: -10_000, currency: 'usd', created: 1764400001, type, status: 'available', description: 'Refund of an online invoice payment',
      source: { id: refundId, charge: chargeId },
    }];
    const connection = await connect(db, refundRows);
    await paid(db);
    setStripeConnectClientForTests({ ...fakeStripe(refundRows), charges: { async retrieve(id, _params, options) {
      assert.equal(options?.stripeAccount, 'acct_direct');
      return id === chargeId ? { id, payment_intent: 'pi_direct', metadata: { invoiceId: 'inv_direct', workspaceId }, source_transfer: null } : { id, source_transfer: null };
    } } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId: connection.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed', JSON.stringify(result));
    } finally { unregister(); }
    const booked = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
      .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting');
    assert.deepEqual(booked, [], 'the refund is not booked as an ordinary revenue reduction');
    const waiting = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { status: string; message: string; sanitizedPayload?: Record<string, unknown> });
    const open = waiting.filter(e => e.status === 'open');
    assert.equal(open.length, 1, JSON.stringify(open));
    assert.match(open[0].message, /gives back money from an invoice that was paid online/);
    assert.equal(open[0].sanitizedPayload?.transferRefund, true);
    assert.equal(open[0].sanitizedPayload?.paymentIntentId, 'pi_direct');
  }

  test('a refund of a direct card charge uses invoice-refund handling, so the books take no second cash outflow', async () => {
    await heldInvoiceRefund('refund', 're_direct', 'ch_direct');
  });

  test('a payment_refund of a direct bank payment is held as an invoice refund, not booked as an ordinary refund', async () => {
    await heldInvoiceRefund('payment_refund', 'pyr_bank', 'py_bank_direct');
  });

  test('a payment_refund of a direct bank payment is held as an invoice refund, not booked as an ordinary refund', async () => {
    const db = new StripeTestDb();
    const refundRows: Row[] = [{
      id: 'txn_bank_refund', amount: -10_000, fee: 0, net: -10_000, currency: 'usd', created: 1764400001, type: 'payment_refund', status: 'available', description: 'Refund INV-B',
      source: { id: 'pyr_bank', charge: 'py_bank_direct' },
    }];
    const connection = await connect(db, refundRows);
    await paid(db);
    setStripeConnectClientForTests({ ...fakeStripe(refundRows), charges: { async retrieve(id, _params, options) {
      assert.equal(options?.stripeAccount, 'acct_direct');
      return id === 'py_bank_direct' ? { id, payment_intent: 'pi_direct', metadata: { invoiceId: 'inv_direct', workspaceId }, source_transfer: null } : { id, source_transfer: null };
    } } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId: connection.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed', JSON.stringify(result));
    } finally { unregister(); }
    const booked = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
      .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting');
    assert.deepEqual(booked, [], 'the refund is not booked as an ordinary revenue reduction');
    const waiting = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { status: string; message: string; sanitizedPayload?: Record<string, unknown> });
    const open = waiting.filter(e => e.status === 'open');
    assert.equal(open.length, 1, JSON.stringify(open));
    assert.match(open[0].message, /gives back money from an invoice that was paid online/);
    assert.equal(open[0].sanitizedPayload?.transferRefund, true);
    assert.equal(open[0].sanitizedPayload?.paymentIntentId, 'pi_direct');
  });

  test('when Stripe refuses to return a charge (400, 403, 404), the row waits for a person and is not booked as a sale', async () => {
    const db = new StripeTestDb();
    const hiddenRows: Row[] = [400, 403, 404].map(code => ({
      id: `txn_hidden_${code}`, amount: 10_000, fee: 0, net: 10_000, currency: 'usd', created: 1764400000, type: 'charge', status: 'available', description: `Hidden ${code}`, source: `ch_hidden_${code}`,
    }));
    const connection = await connect(db, hiddenRows);
    setStripeConnectClientForTests({ ...fakeStripe(hiddenRows), charges: { async retrieve(id) {
      const code = Number(String(id).split('_').pop());
      throw Object.assign(new Error('Stripe will not return this charge'), { statusCode: code });
    } } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId: connection.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed', JSON.stringify(result));
    } finally { unregister(); }
    const booked = (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
      .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting');
    assert.deepEqual(booked, [], 'a failed lookup is never proof of an ordinary sale');
    const open = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs
      .map(d => d.data() as { status: string; message: string }).filter(e => e.status === 'open');
    assert.equal(open.length, 3);
    for (const item of open) assert.match(item.message, /Stripe did not say where this money came from/);
  });

  test('after deauthorization, a signed late checkout success still settles the invoice; other events stay refused', async () => {
    const db = new SettlingTestDb();
    const connection = await connect(db, []);
    const ref = db.collection('integrationConnections').doc(connection.id);
    const saved = (await ref.get()).data()!;
    await ref.set({ ...saved, metadata: { ...(saved.metadata as Record<string, unknown>), livemode: false } });
    const invoiceId = 'inv_late';
    await db.collection('invoices').doc(invoiceId).set({ workspaceId, customerId: 'c1', customerName: 'Tenant', number: 'L-1', amountCents: 10_000, currency: 'USD', status: 'sent', date: '2026-12-01', dueDate: '2026-12-31' });
    const secret = 'whsec_late_settlement_test_123';
    const previous = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = secret;
    const unregister = registerStripeConnectWebhookProcessor();
    const now = new Date('2026-12-29T16:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);
    const dispatch = async (event: Record<string, unknown>, wrongSignature = false) => {
      const enriched = { livemode: false, account: 'acct_direct', ...event };
      const rawBody = Buffer.from(JSON.stringify(enriched), 'utf8');
      const sig = signInboundWebhookPayload(wrongSignature ? `${secret}_wrong` : secret, rawBody, nowSec);
      return handleInboundProviderWebhook({ db: live(db), provider: 'stripe', connectionId: '', rawBody,
        headers: { 'stripe-signature': `t=${nowSec},v1=${sig.replace(/^sha256=/, '')}` }, now: () => now });
    };
    try {
      const deauth = await dispatch({ id: 'evt_deauth_late', type: 'account.application.deauthorized', data: { object: { id: 'acct_direct' } } });
      assert.equal(deauth.httpStatus, 200, JSON.stringify(deauth));
      const disconnected = (await ref.get()).data()!;
      assert.equal(disconnected.status, 'disconnected');
      assert.equal(disconnected.credentialsEncrypted, null);
      const session = { id: 'cs_late', payment_status: 'paid', amount_total: 10_000, currency: 'usd', payment_intent: 'pi_late',
        metadata: { invoiceId, workspaceId, railSelectionVersion: '1', rail: 'card', platformFeeCents: '0' } };
      assert.equal((await dispatch({ id: 'evt_late_bad_sig', type: 'checkout.session.completed', data: { object: session } }, true)).httpStatus, 401);
      assert.equal((await dispatch({ id: 'evt_late_payout', type: 'payout.paid', data: { object: { id: 'po_late', amount: 10_000, currency: 'usd' } } })).httpStatus, 401);
      const settled = await dispatch({ id: 'evt_late_ok', type: 'checkout.session.completed', data: { object: session } });
      if (settled.httpStatus !== 200) {
        const inbox = (await db.collection('integrationInboxEvents').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data());
        assert.fail(JSON.stringify({ settled, inbox }));
      }
      assert.equal((await db.collection('stripeProcessedEvents').doc('evt_late_ok').get()).data()?.outcome, 'recorded');
      assert.equal((await db.collection('invoices').doc(invoiceId).get()).data()?.status, 'paid');
    } finally {
      unregister();
      if (previous === undefined) delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET; else process.env.STRIPE_CONNECT_WEBHOOK_SECRET = previous;
    }
  });
});
