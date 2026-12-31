/**
 * AUP-15: a paid checkout session grants its plan credits once, whether the webhook or verify-session arrives
 * first, or both at once. Isolated PostgreSQL only; Stripe retrieval is mocked.
 */
import { stillCharging } from '../server/services/secondSubscription';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localTestDatabaseUrl, startBillingWebhookServer, type BillingWebhookServer } from './helpers/billingWebhookServer';

const dbUrl = localTestDatabaseUrl();
const run = randomUUID().replaceAll('-', '');
const uid = `probe-owner-${run}`;
const first = `probe-billing-webhook-first-${run}`;
const second = `probe-billing-verify-first-${run}`;
const third = `probe-billing-together-${run}`;
const oneOff = `probe-billing-oneoff-${run}`;
const legacy = `probe-billing-legacy-${run}`;
let h: BillingWebhookServer;
const sessionFor = (workspaceId: string) => ({ id: `cs_test_${workspaceId}`, mode: 'subscription', payment_status: 'paid', metadata: { workspaceId, plan: 'pro' }, customer: `cus_${workspaceId}`, subscription: `sub_${workspaceId}` });

before(async () => {
  if (!dbUrl) return;
  h = await startBillingWebhookServer(dbUrl, uid);
  for (const id of [first, second, third, oneOff, legacy]) await h.db.collection('workspaces').doc(id).set({ currency: 'USD', uid, name: 'Isolated billing probe', members: [uid], roles: { [uid]: 'owner' }, computeCreditBalance: 0, paymentStatus: 'past_due' });
});

after(async () => {
  if (h) await h.close([first, second, third, oneOff, legacy]);
});

test('the credits are granted once in either order and when both arrive together', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, async t => {
  t.mock.method(h.stripe.checkout.sessions, 'retrieve', async (id: string) => sessionFor(id.replace('cs_test_', '')) as never);
  const webhook = async (workspaceId: string) => { await h.send(`evt_test_${workspaceId}`, 'checkout.session.completed', sessionFor(workspaceId)); return { status: 200 }; };
  const verify = (workspaceId: string) => fetch(`${h.origin}/api/v1/billing/verify-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, session_id: `cs_test_${workspaceId}` }) });
  assert.equal((await webhook(first)).status, 200);
  assert.equal((await verify(first)).status, 200);
  assert.equal((await verify(second)).status, 200);
  assert.equal((await webhook(second)).status, 200);
  const [a, b] = await Promise.all([webhook(third), verify(third)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const credit = async (id: string) => (await h.db.collection('workspaces').doc(id).get()).data()?.computeCreditBalance;
  assert.equal(await credit(first), 1_000_000, 'webhook first, then verify: granted once');
  assert.equal(await credit(second), 1_000_000, 'verify first, then webhook: granted once');
  assert.equal(await credit(third), 1_000_000, 'both together: granted once');
  // a replay of either path changes nothing
  assert.equal((await webhook(first)).status, 200);
  assert.equal((await verify(second)).status, 200);
  assert.equal(await credit(first), 1_000_000);
  assert.equal(await credit(second), 1_000_000);
});

// Payment-mode purchases, including future AI packs, cannot become subscriptions merely because
// metadata mentions a plan. Signature authentication alone does not establish the session's purpose.
test('a paid one-off with plan metadata cannot upgrade or grant subscription credits', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, async () => {
  const before = (await h.db.collection('workspaces').doc(oneOff).get()).data();
  await h.send(`evt_oneoff_${run}`, 'checkout.session.completed', {
    id: `cs_oneoff_${run}`, mode: 'payment', payment_status: 'paid', metadata: { workspaceId: oneOff, plan: 'pro' },
    customer: `cus_${oneOff}`, subscription: `sub_${oneOff}`,
  });
  const after = (await h.db.collection('workspaces').doc(oneOff).get()).data();
  assert.deepEqual(after, before);
});

test('paid legacy mode-less subscription events still initialize the subscription once', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, async () => {
  const session = { ...sessionFor(legacy), mode: undefined };
  await h.send(`evt_legacy_${run}`, 'checkout.session.completed', session);
  await h.send(`evt_legacy_duplicate_${run}`, 'checkout.session.completed', session);
  const ws = (await h.db.collection('workspaces').doc(legacy).get()).data();
  assert.equal(ws?.plan, 'pro');
  assert.equal(ws?.stripeSubscriptionId, `sub_${legacy}`);
  assert.equal(ws?.computeCreditBalance, 1_000_000);
});

// #1513 LB-05: two checkout tabs, both paid. The plan already charging stays; the second is cancelled and refunded.
test('a second paid checkout while a plan is charging is cancelled and refunded, once, and grants nothing', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, async t => {
  const workspaceId = `probe-billing-twotabs-${run}`;
  await h.db.collection('workspaces').doc(workspaceId).set({ currency: 'USD', uid, name: 'Two tabs', members: [uid], roles: { [uid]: 'owner' }, computeCreditBalance: 0 });
  const session = (n: number) => ({ id: `cs_tab${n}_${run}`, mode: 'subscription', payment_status: 'paid', metadata: { workspaceId, plan: 'pro' }, customer: `cus_tab${n}_${run}`, subscription: `sub_tab${n}_${run}`, invoice: `in_tab${n}_${run}` });
  const cancelled: string[] = [];
  const refunds: Array<{ params: unknown; key?: string }> = [];
  t.mock.method(h.stripe.subscriptions, 'retrieve', async (id: string) => ({ id, status: cancelled.includes(id) ? 'canceled' : 'active' }) as never);
  t.mock.method(h.stripe.subscriptions, 'cancel', async (id: string) => { cancelled.push(id); return { id } as never; });
  t.mock.method(h.stripe.invoices, 'retrieve', async () => ({ amount_paid: 2900, payment_intent: `pi_tab2_${run}` }) as never);
  t.mock.method(h.stripe.refunds, 'create', async (params: unknown, options?: { idempotencyKey?: string }) => { refunds.push({ params, key: options?.idempotencyKey }); return { id: 're_1' } as never; });
  t.mock.method(h.stripe.checkout.sessions, 'retrieve', async () => session(2) as never);
  await h.send(`evt_tab1_${run}`, 'checkout.session.completed', session(1));
  await h.send(`evt_tab2_${run}`, 'checkout.session.completed', session(2));
  const verify = await fetch(`${h.origin}/api/v1/billing/verify-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, session_id: session(2).id }) });
  assert.equal(verify.status, 409);
  // the refunded subscription's own "ended" notice takes nothing from the workspace
  await h.send(`evt_tab2_gone_${run}`, 'customer.subscription.deleted', { id: session(2).subscription, customer: session(1).customer });
  const ws = (await h.db.collection('workspaces').doc(workspaceId).get()).data();
  assert.equal(ws?.stripeSubscriptionId, session(1).subscription);
  assert.equal(ws?.plan, 'pro');
  assert.equal(ws?.computeCreditBalance, 1_000_000);
  assert.deepEqual(cancelled, [session(2).subscription]);
  assert.ok(refunds.length >= 1 && refunds.every(r => r.key === `second_subscription_cs_tab2_${run}`), JSON.stringify(refunds));
  // an old checkout named again is paid for and used: nothing is cancelled or refunded, and nothing granted
  const before = refunds.length;
  await h.send(`evt_old_${run}`, 'checkout.session.completed', { ...session(3), created: Math.floor(Date.now() / 1000) - 30 * 86_400 });
  assert.equal(refunds.length, before);
  assert.deepEqual(cancelled, [session(2).subscription]);
  assert.equal((await h.db.collection('workspaces').doc(workspaceId).get()).data()?.stripeSubscriptionId, session(1).subscription);
  await h.db.collection('workspaces').doc(workspaceId).delete();
});

// #1513 LB-05: only a subscription Stripe says is gone or ended gives way to a new one; not knowing is not "ended".
test('a held subscription counts as charging unless Stripe says it ended or no longer exists', async () => {
  const stripeSaying = (answer: () => Promise<unknown>) => ({ subscriptions: { retrieve: answer } }) as never;
  for (const status of ['active', 'trialing', 'past_due']) assert.equal(await stillCharging(stripeSaying(async () => ({ status })), 'sub_1'), true, status);
  assert.equal(await stillCharging(stripeSaying(async () => ({ status: 'canceled' })), 'sub_1'), false);
  assert.equal(await stillCharging(stripeSaying(async () => { throw Object.assign(new Error('gone'), { code: 'resource_missing' }); }), 'sub_1'), false);
  await assert.rejects(stillCharging(stripeSaying(async () => { throw new Error('Stripe is down'); }), 'sub_1'), /Stripe is down/);
});

// #1513 LB-05, the audit's three orders of arrival: a refunded checkout is never granted, a granted one never refunded.
test('late, failed and out-of-order notices neither grant a refunded checkout nor refund a granted one', { skip: !dbUrl && 'LF_TEST_DATABASE_URL required' }, async t => {
  const workspaceId = `probe-billing-order-${run}`;
  const ref = h.db.collection('workspaces').doc(workspaceId);
  await ref.set({ currency: 'USD', uid, name: 'Out of order', members: [uid], roles: { [uid]: 'owner' }, computeCreditBalance: 0 });
  const session = (tag: string) => ({ id: `cs_o${tag}_${run}`, mode: 'subscription', payment_status: 'paid', metadata: { workspaceId, plan: 'pro' }, customer: `cus_o${tag}_${run}`, subscription: `sub_o${tag}_${run}`, invoice: `in_o${tag}_${run}` });
  const cancelled: string[] = [];
  const refunded: string[] = [];
  let refundsFail = 0;
  let current = session('a');
  t.mock.method(h.stripe.subscriptions, 'retrieve', async (id: string) => ({ id, status: cancelled.includes(id) ? 'canceled' : 'active' }) as never);
  t.mock.method(h.stripe.subscriptions, 'cancel', async (id: string) => { cancelled.push(id); return { id } as never; });
  t.mock.method(h.stripe.invoices, 'retrieve', async (id: string) => ({ amount_paid: 2900, payment_intent: id.replace('in_', 'pi_') }) as never);
  t.mock.method(h.stripe.refunds, 'create', async (params: { payment_intent?: string }) => { if (refundsFail-- > 0) throw new Error('refunds are down'); refunded.push(String(params.payment_intent)); return { id: `re_${run}`, status: 'succeeded' } as never; });
  t.mock.method(h.stripe.checkout.sessions, 'retrieve', async () => current as never);
  const verify = () => fetch(`${h.origin}/api/v1/billing/verify-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, session_id: current.id }) });
  const held = async () => (await ref.get()).data()?.stripeSubscriptionId;
  const gone = async (tag: string) => { cancelled.push(session(tag).subscription); await h.send(`evt_gone_${tag}_${run}`, 'customer.subscription.deleted', { id: session(tag).subscription, customer: session(tag).customer }); };

  // A is granted by verify-session; its own notice is delayed
  assert.equal((await verify()).status, 200);
  // B is paid while A charges; its refund fails after the cancel, and A ends before Stripe retries
  refundsFail = 1;
  await h.send(`evt_b_${run}`, 'checkout.session.completed', session('b')).catch(() => undefined);
  await gone('a');
  await h.send(`evt_b_${run}`, 'checkout.session.completed', session('b'));
  current = session('b');
  assert.equal((await verify()).status, 409);
  assert.notEqual(await held(), session('b').subscription);
  assert.deepEqual(refunded, [`pi_ob_${run}`]);
  // C is bought afterwards, and only then does A's notice arrive
  await h.send(`evt_c_${run}`, 'checkout.session.completed', session('c'));
  await h.send(`evt_a_${run}`, 'checkout.session.completed', session('a'));
  assert.equal(await held(), session('c').subscription);
  assert.deepEqual(refunded, [`pi_ob_${run}`], 'A was granted and used: never refunded');
  // Stripe later says B's refund did not go through: the owner is told
  await h.send(`evt_fail_${run}`, 'refund.failed', { id: `re_${run}`, metadata: { secondSubscriptionWorkspaceId: workspaceId } });
  assert.equal((await h.db.collection('auditLogs').where('workspaceId', '==', workspaceId).where('action', '==', 'SECOND_SUBSCRIPTION_REFUND_FAILED').get()).size, 1);
  await ref.delete();
});
