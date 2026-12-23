/**
 * LB-04: an invoice paid online is booked once. The customer's payment is recorded on the invoice when it is made; the
 * same money then shows up in the business's own Stripe account, where only the fee is still to be booked. And money can
 * only be taken for a business whose own Stripe account is ready.
 */
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStripeAccountsCommand, integrationStripeConnectStartCommand } from '../server/commands/integrations';
import type { Firestore } from '../server/db/firestore';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { createStripeConnectSyncAdapter, setStripeConnectClientForTests, type StripeConnectClientLike } from '../server/integrations/stripeConnectService';
import { platformTransferOf } from '../server/integrations/stripeInvoicePayments';
import { registerIntegrationSyncAdapter, retryQuarantinedSyncException, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { clearingAccountId } from '../server/services/onlinePaymentService';
import { connectedPaymentAccount } from '../server/services/onlinePaymentAccount';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

class StripeTestDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set(['integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents', 'outboxEvents', 'stockMoves', 'paymentAllocations']);
  }
}
const live = (db: MemoryDb) => db as unknown as Firestore;
const savedKey = process.env.STRIPE_SECRET_KEY;
afterEach(async () => {
  setStripeConnectClientForTests(null);
  if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = savedKey;
  await flushScheduledOutboxDrains();
});

type Row = { id: string; amount: number; fee: number; net: number; currency: string; created: number; type: string; status: string; description: string; source?: unknown };
/** 100.00 with a platform fee of 0.50, as Stripe lists it in the business's own account. */
const row = (id: string, over: Partial<Row> = {}): Row => ({ id, amount: 10_000, fee: 50, net: 9_950, currency: 'usd', created: 1764400000, type: 'payment', status: 'available', description: `Row ${id}`, source: { id: `py_${id}`, source_transfer: `tr_${id}` }, ...over });

function fakeStripe(rows: Row[]): StripeConnectClientLike {
  const account = { id: 'acct_lb04', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', business_profile: { name: 'Harbor Supply' } };
  return {
    accounts: { async create() { return account; }, async retrieve() { return { ...account, requirements: { disabled_reason: null } }; } },
    accountLinks: { async create() { return { url: 'https://connect.stripe.com/setup/s/acct_lb04/test', expires_at: 1800000000 }; } },
    balanceTransactions: { async list() { return { data: rows, has_more: false }; } },
    // `ch_own` is the business's own sale; everything else came as a transfer from the platform
    charges: { async retrieve(id, _params, options) { assert.equal(options?.stripeAccount, 'acct_lb04'); return id === 'ch_own' ? { id, source_transfer: null } : { id, source_transfer: id.replace('py_', 'tr_') }; } },
    transfers: { async retrieve(id) { return { source_transaction: { payment_intent: id.replace('tr_', 'pi_') } }; } },
  };
}

async function connect(db: StripeTestDb, rows: Row[], over: Record<string, unknown> = {}) {
  seedWorkspace(db, workspaceId, { twoStepVerified: true, currency: 'USD' });
  const account = (id: string, name: string, type: string, extra = {}) => db.collection('chartAccounts').doc(id).set({ workspaceId, name, type, code: id, ...extra });
  await account('rev', 'Sales', 'income'); await account('fees', 'Bank fees', 'expense'); await account('bank', 'Checking', 'asset', { role: 'cash' });
  await account('closed', 'Old bank', 'asset', { isArchived: true });
  await db.collection('chartAccounts').doc('foreign').set({ workspaceId: 'someone-else', name: 'Their bank', type: 'asset' });
  setStripeConnectClientForTests(fakeStripe(rows));
  const input = { returnUrl: 'https://app.example/?stripe=return', refreshUrl: 'https://app.example/?stripe=refresh', country: 'US', payoutBankAccountId: 'bank', feeAccountId: 'fees', revenueAccountId: 'rev', ...over };
  const person = { ...owner, twoFactorVerified: true, amr: [{ method: 'pwd' }, { method: 'totp' }] };
  return runRegisteredCommand(fakeRequest(person as never, input), { definition: integrationStripeConnectStartCommand, workspaceId, input }, runnerDependencies(db));
}
const started = async (db: StripeTestDb, rows: Row[]) => {
  const answer = await connect(db, rows);
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return (answer.data as { connection: { id: string } }).connection.id;
};
const sync = async (db: StripeTestDb, connectionId: string) => {
  const result = await runIntegrationConnectionSync(live(db), { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
  assert.equal(result.kind, 'completed', JSON.stringify(result));
};
const entries = async (db: StripeTestDb) => (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
  .map(d => (d.data() as { lines: Array<{ accountId: string; amountCents: number }> }).lines.map(l => [l.accountId, l.amountCents]));
const waiting = async (db: StripeTestDb) => (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs
  .map(d => ({ id: d.id, ...(d.data() as { status: string; message: string }) })).filter(e => e.status === 'open');
const paid = (db: StripeTestDb, id: string, over: Record<string, unknown> = {}) => db.collection('payments').doc(`pay_${id}`)
  .set({ workspaceId, referenceNumber: `pi_${id}`, amountCents: 10_000, status: 'completed', metadata: { stripeSessionId: `cs_${id}` }, ...over });

describe('an invoice paid online is booked once', () => {
  test('the payment is on the invoice already: only the fee is booked, against the same clearing account', async () => {
    const db = new StripeTestDb();
    const id = await started(db, [row('a'), row('free', { fee: 0, net: 10_000 })]);
    await paid(db, 'a'); await paid(db, 'free');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try { await sync(db, id); } finally { unregister(); }
    const clearing = await clearingAccountId(live(db), workspaceId);
    assert.deepEqual(await entries(db), [[['fees', 50], [clearing, -50]]], 'no sale, and nothing for a payment without a fee');
    assert.deepEqual(await waiting(db), []);
  });

  test('the payment is not in the books yet: nothing is booked, and a retry books the fee once it is', async () => {
    const db = new StripeTestDb();
    const id = await started(db, [row('late')]);
    // a number typed by hand is not a payment the checkout recorded
    await paid(db, 'late', { metadata: {} });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try {
      await sync(db, id);
      assert.deepEqual(await entries(db), []);
      const [item] = await waiting(db);
      assert.match(item.message, /not in the books yet/);
      const retry = () => retryQuarantinedSyncException(live(db), { workspaceId, exceptionId: item.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal((await retry()).ok, false);
      await paid(db, 'late');
      const done = await retry();
      assert.equal(done.ok, true, JSON.stringify(done));
      assert.equal((await entries(db)).length, 1);
      assert.deepEqual((await entries(db))[0][0], ['fees', 50]);
    } finally { unregister(); }
  });

  test('a refund of it waits for a person; the business\'s own sale is still a sale; an unknown source is not guessed', async () => {
    const db = new StripeTestDb();
    const id = await started(db, [
      row('back', { type: 'payment_refund', amount: -10_000, fee: 0, net: -10_000, source: { id: 'pyr_back', charge: 'py_back' } }),
      row('own', { source: 'ch_own' }),
      row('blank', { source: null }),
    ]);
    await paid(db, 'back');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try { await sync(db, id); } finally { unregister(); }
    const clearing = await clearingAccountId(live(db), workspaceId);
    assert.deepEqual(await entries(db), [[[clearing, 9_950], ['fees', 50], ['rev', -10_000]]]);
    assert.deepEqual((await waiting(db)).map(e => /refund on the customer/.test(e.message) ? 'refund' : /did not say/.test(e.message) ? 'unknown' : e.message).sort(), ['refund', 'unknown']);
  });
});

test('Stripe is asked about the business\'s own account, and a failed question stops the sync instead of guessing', async () => {
  const asked: unknown[] = [];
  const stripe = {
    charges: { retrieve: async (id: string, _p?: undefined, options?: { stripeAccount?: string }) => { asked.push([id, options?.stripeAccount]); return { source_transfer: 'tr_1' }; } },
    transfers: { retrieve: async (id: string) => { asked.push(id); return { source_transaction: { payment_intent: { id: 'pi_1' } } }; } },
  };
  assert.deepEqual(await platformTransferOf(stripe, { type: 'payment', source: 'py_1' }, 'acct_x'), { transferId: 'tr_1', paymentIntentId: 'pi_1', refund: false });
  assert.deepEqual(asked, [['py_1', 'acct_x'], 'tr_1']);
  assert.equal(await platformTransferOf(stripe, { type: 'charge', source: 'ch_1' }, 'acct_x'), null, 'a plain charge is always the business\'s own');
  assert.equal(asked.length, 2);
  await assert.rejects(platformTransferOf({ ...stripe, transfers: { retrieve: async () => { throw new Error('Stripe is down'); } } }, { type: 'payment', source: 'py_1' }, 'acct_x'), /down/);
});

describe('the business\'s own account', () => {
  test('payments open only with the platform key and exactly one account that Stripe lets take payments', async () => {
    const db = new StripeTestDb();
    const id = await started(db, []);
    delete process.env.STRIPE_SECRET_KEY;
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), null, 'no key');
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), 'acct_lb04');
    assert.equal(await connectedPaymentAccount(live(db), 'someone-else'), null);
    const ref = db.collection('integrationConnections').doc(id);
    const saved = (await ref.get()).data()!;
    for (const change of [{ status: 'pending_auth' }, { status: 'reauth_required' }, { status: 'disconnected' }, { metadata: { ...(saved.metadata as object), chargesEnabled: false } }, { externalAccountId: null }]) {
      await ref.set({ ...saved, ...change });
      assert.equal(await connectedPaymentAccount(live(db), workspaceId), null, JSON.stringify(change));
    }
    await ref.set(saved);
    await db.collection('integrationConnections').doc('second').set({ ...saved, id: 'second' });
    assert.equal(await connectedPaymentAccount(live(db), workspaceId), null, 'two accounts: not guessed');
  });

  test('the accounts have to be this company\'s own, in use, and of the right kind', async () => {
    for (const over of [{ payoutBankAccountId: 'foreign' }, { payoutBankAccountId: 'closed' }, { feeAccountId: 'bank' }, { revenueAccountId: 'fees' }, { payoutBankAccountId: 'none' }]) {
      const answer = await connect(new StripeTestDb(), [], over);
      assert.equal(answer.ok, false, JSON.stringify(over));
      assert.equal(!answer.ok && answer.code, 'ACCOUNT_NOT_USABLE');
    }
    const db = new StripeTestDb();
    const connectionId = await started(db, []);
    const choose = (accounts: Record<string, string>) => { const input = { connectionId, ...accounts }; return runRegisteredCommand(fakeRequest(owner, input), { definition: integrationStripeAccountsCommand, workspaceId, input }, runnerDependencies(db)); };
    await db.collection('chartAccounts').doc('bank2').set({ workspaceId, name: 'Savings', type: 'asset' });
    const clearing = await clearingAccountId(live(db), workspaceId);
    const same = await choose({ payoutBankAccountId: clearing });
    assert.equal(!same.ok && same.code, 'ACCOUNT_NOT_USABLE', 'a payout cannot go to the account it leaves');
    const done = await choose({ payoutBankAccountId: 'bank2' });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.ok(!JSON.stringify(done).includes('credentialsEncrypted'));
    const meta = (await db.collection('integrationConnections').doc(connectionId).get()).data()!.metadata as Record<string, unknown>;
    assert.deepEqual([meta.payoutBankAccountId, meta.feeAccountId, meta.cashAccountId, meta.chargesEnabled], ['bank2', 'fees', clearing, true]);
  });
});
