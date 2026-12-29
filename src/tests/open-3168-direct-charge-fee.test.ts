/**
 * CR-D1: online invoice payments are direct charges on the business's own connected Stripe account, whose Stripe
 * fees are paid by that account, not by LedgerFlow. The business's books book the real fee Stripe took from the
 * charge, never a fee estimated from a rate. The Stripe fee below is made up, like a Stripe test object would give.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStripeConnectStartCommand } from '../server/commands/integrations';
import { createStripeConnectSyncAdapter, createStripeConnectWebhookProcessor, setStripeConnectClientForTests, type StripeConnectClientLike } from '../server/integrations/stripeConnectService';
import { registerIntegrationSyncAdapter, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { clearingAccountId } from '../server/services/onlinePaymentService';
import { connectedPaymentAccount } from '../server/services/onlinePaymentAccount';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { live, registerStripeTestCleanup, StripeTestDb, type Row } from './helpers/stripeConnectTestUtils';

registerStripeTestCleanup();

/** 100.00 invoice payment by direct charge: Stripe took 3.20 (made-up test fee), plus the platform's 1.50 application fee. */
const directRows: Row[] = [
  { id: 'txn_direct', amount: 10_000, fee: 320, net: 9_680, currency: 'usd', created: 1764400000, type: 'charge', status: 'available', description: 'Invoice INV-D1',
    source: { id: 'ch_direct', payment_intent: 'pi_direct', metadata: { invoiceId: 'inv_direct', workspaceId } } },
  { id: 'txn_app_fee', amount: -150, fee: 0, net: -150, currency: 'usd', created: 1764400001, type: 'application_fee', status: 'available', description: 'Application fee', source: null },
];

function fakeStripe(rows: Row[], created: Array<Record<string, unknown>> = []): StripeConnectClientLike {
  const account = { id: 'acct_direct', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', business_profile: { name: 'Harbor Supply' }, controller: { fees: { payer: 'account' } } };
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

async function connect(db: StripeTestDb, rows: Row[], created: Array<Record<string, unknown>> = []) {
  seedWorkspace(db, workspaceId, { twoStepVerified: true, currency: 'USD' });
  const account = (id: string, name: string, type: string, extra = {}) => db.collection('chartAccounts').doc(id).set({ workspaceId, name, type, code: id, ...extra });
  await account('rev', 'Sales', 'income'); await account('fees', 'Bank fees', 'expense'); await account('bank', 'Checking', 'asset', { role: 'cash' }); await account('receivable', 'Accounts Receivable', 'asset', { category: 'Receivables' });
  setStripeConnectClientForTests(fakeStripe(rows, created));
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
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), 'acct_direct');
    const ref = db.collection('integrationConnections').doc(connection.id);
    const saved = (await ref.get()).data()!;
    await ref.set({ ...saved, metadata: { ...(saved.metadata as object), feesPayer: 'application_express' } });
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), null, 'a legacy account where the platform pays Stripe fees is not used');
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
});
