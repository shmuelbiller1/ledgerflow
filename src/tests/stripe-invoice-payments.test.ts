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
  const account = { id: 'acct_lb04', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', business_profile: { name: 'Harbor Supply' }, controller: { fees: { payer: 'account' } } };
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
  await account('rev', 'Sales', 'income'); await account('fees', 'Bank fees', 'expense'); await account('bank', 'Checking', 'asset', { role: 'cash' }); await account('receivable', 'Accounts Receivable', 'asset', { category: 'Receivables' });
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
/** What the sync booked (the customers' own payments are left out). */
const entries = async (db: StripeTestDb) => (await db.collection('transactions').where('workspaceId', '==', workspaceId).get()).docs
  .filter(d => ((d.data() as { metadata?: unknown }).metadata as { type?: string } | undefined)?.type !== 'payment-posting').map(d => (d.data() as { lines: Array<{ accountId: string; amountCents: number }> }).lines.map(l => [l.accountId, l.amountCents]));
const waiting = async (db: StripeTestDb) => (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs
  .map(d => ({ id: d.id, ...(d.data() as { status: string; message: string }) })).filter(e => e.status === 'open');
/** The customer's payment, as onlinePaymentService books it: `booked` is what reached the clearing account. */
const paid = async (db: StripeTestDb, id: string, over: Record<string, unknown> = {}, booked = 10_000) => {
  const cashAccountId = await clearingAccountId(live(db), workspaceId);
  await db.collection('payments').doc(`pay_${id}`).set({ workspaceId, referenceNumber: `pi_${id}`, amountCents: 10_000, status: 'posted', cashAccountId, metadata: { stripeSessionId: `cs_${id}` }, ...over });
  await db.collection('transactions').doc(`entry_${id}`).set({ workspaceId, date: '2026-12-01', status: 'completed', type: 'actual', currency: 'USD', exchangeRate: 1, metadata: { paymentId: `pay_${id}`, type: 'payment-posting' },
    lines: [{ accountId: cashAccountId, amountCents: booked }, { accountId: 'ar', amountCents: -booked }] });
};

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

  test('LB-14: Stripe counts forints in hundredths; the books do not', async () => {
    const db = new StripeTestDb();
    // 10,000 forints paid online with a fee of 50, and an own sale of 5,000 with a fee of 100.40
    const id = await started(db, [row('huf', { amount: 1_000_000, fee: 5_000, net: 995_000, currency: 'huf' }), row('own', { source: 'ch_own', type: 'charge', amount: 500_000, fee: 10_040, net: 489_960, currency: 'huf' })]);
    await db.collection('workspaces').doc(workspaceId).update({ currency: 'HUF' });
    await paid(db, 'huf');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try { await sync(db, id); } finally { unregister(); }
    assert.deepEqual(await waiting(db), []);
    const amounts = (await entries(db)).map(lines => lines.map(([, amount]) => amount));
    assert.deepEqual(amounts, [[50, -50], [4_900, 100, -5_000]]);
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

  test('another amount than the books have, another currency, or money that is no invoice: said plainly, never "record the sale"', async () => {
    const db = new StripeTestDb();
    const id = await started(db, [row('short', { amount: 9_800, net: 9_750 }), row('euro', { currency: 'eur' }), row('sent')]);
    setStripeConnectClientForTests({ ...fakeStripe([row('short', { amount: 9_800, net: 9_750 }), row('euro', { currency: 'eur' }), row('sent')]),
      transfers: { async retrieve(transfer) { return { source_transaction: transfer === 'tr_sent' ? null : { payment_intent: transfer.replace('tr_', 'pi_') } }; } } });
    await paid(db, 'short'); await paid(db, 'euro');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
    try { await sync(db, id); } finally { unregister(); }
    assert.deepEqual(await entries(db), []);
    const said = (await waiting(db)).map(e => e.message);
    const about = (rowId: string) => said.find(message => message.includes(`payment ${rowId}:`) || message.includes(`payment ${rowId} `))!;
    assert.match(about('short'), /already on the invoice\. Do not record it again\. Stripe received \$98\.00, and the books have \$100\.00\. Stripe took a fee of \$0\.50\. Record the difference and the fee/);
    assert.match(about('euro'), /already on the invoice\. Do not record it again\. .*€100\.00.*another currency/);
    assert.match(about('sent'), /not a customer paying an invoice/);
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
  assert.equal(asked.length, 3, 'a charge is asked about for direct-charge invoice metadata or payment intent');
  const gone = Object.assign(new Error('No such transfer'), { statusCode: 404 });
  assert.deepEqual(await platformTransferOf({ ...stripe, transfers: { retrieve: async () => { throw gone; } } }, { type: 'payment', source: 'py_1' }, 'acct_x'), { transferId: '', paymentIntentId: null, refund: false }, 'a record Stripe does not have waits for a person and holds nothing up');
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

  test('two people starting at once get one Stripe account and one connection; the clearing account cannot be the bank', async () => {
    const db = new StripeTestDb();
    const keys: Array<string | undefined> = [];
    const first = await connect(db, []);
    assert.equal(first.ok, true);
    // the second one read the books before the first was saved
    const saved = (await db.collection('integrationConnections').where('workspaceId', '==', workspaceId).get()).docs;
    assert.equal(saved.length, 1);
    for (const doc of saved) await doc.ref!.delete();
    const stripe = fakeStripe([]);
    setStripeConnectClientForTests({ ...stripe, accounts: { ...stripe.accounts, async create(params, options) { keys.push(options?.idempotencyKey); return stripe.accounts.create(params, options); } } });
    const { startStripeConnectOnboarding } = await import('../server/integrations/stripeConnectService');
    const start = () => startStripeConnectOnboarding(live(db), { workspaceId, actorUid: 'x', returnUrl: 'https://app.example/a', refreshUrl: 'https://app.example/b', country: 'CA' });
    const both = await Promise.all([start(), start()]);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    assert.equal(both[0].connection.id, both[1].connection.id);
    assert.equal(both[0].connection.id, saved[0].id);

    const other = new StripeTestDb();
    await other.collection('chartAccounts').doc('cc').set({ workspaceId, name: 'Card clearing', type: 'asset', category: 'Cash', subtype: 'payment_clearing', code: '1' });
    const refused = await connect(other, [], { payoutBankAccountId: 'cc' });
    assert.equal(!refused.ok && refused.code, 'ACCOUNT_NOT_USABLE');
  });

  test('a clearing account that was deleted is replaced, and a status check keeps what was chosen meanwhile', async () => {
    const db = new StripeTestDb();
    const connectionId = await started(db, []);
    const ref = db.collection('integrationConnections').doc(connectionId);
    const metadata = async () => (await ref.get()).data()!.metadata as Record<string, unknown>;
    await ref.set({ ...(await ref.get()).data(), metadata: { ...await metadata(), cashAccountId: 'gone' } });
    const input = { connectionId, feeAccountId: 'fees' };
    const done = await runRegisteredCommand(fakeRequest(owner, input), { definition: integrationStripeAccountsCommand, workspaceId, input }, runnerDependencies(db));
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal((await metadata()).cashAccountId, await clearingAccountId(live(db), workspaceId));
    const stripe = fakeStripe([]);
    setStripeConnectClientForTests({ ...stripe, accounts: { ...stripe.accounts, async retrieve(id) { await ref.set({ ...(await ref.get()).data(), metadata: { ...await metadata(), payoutBankAccountId: 'bank2' } }); return stripe.accounts.retrieve(id); } } });
    const { refreshStripeConnectStatus } = await import('../server/integrations/stripeConnectService');
    await refreshStripeConnectStatus(live(db), { workspaceId, connectionId, actorUid: 'x' });
    assert.deepEqual([(await metadata()).payoutBankAccountId, (await metadata()).chargesEnabled], ['bank2', true]);
  });

  test('the accounts have to be this company\'s own, in use, and of the right kind', async () => {
    for (const over of [{ payoutBankAccountId: 'receivable' }, { payoutBankAccountId: 'foreign' }, { payoutBankAccountId: 'closed' }, { feeAccountId: 'bank' }, { revenueAccountId: 'fees' }, { payoutBankAccountId: 'none' }]) {
      const answer = await connect(new StripeTestDb(), [], over);
      assert.equal(answer.ok, false, JSON.stringify(over));
      assert.equal(!answer.ok && answer.code, 'ACCOUNT_NOT_USABLE');
    }
    const db = new StripeTestDb();
    const connectionId = await started(db, []);
    const choose = (accounts: Record<string, string>) => { const input = { connectionId, ...accounts }; return runRegisteredCommand(fakeRequest(owner, input), { definition: integrationStripeAccountsCommand, workspaceId, input }, runnerDependencies(db)); };
    await db.collection('chartAccounts').doc('bank2').set({ workspaceId, name: 'Savings', type: 'asset', category: 'Bank' });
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
