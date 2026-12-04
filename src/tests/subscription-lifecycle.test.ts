/**
 * The workspace's own plan month to month (owner, 4 Dec: "month to month like a subscription, cancel and
 * resume"), through the signed Stripe webhook on an isolated PostgreSQL database:
 * - a cancel booked for the end of the paid month keeps the plan and records the date; taking it back clears it;
 * - Stripe ending the subscription drops the plan to free;
 * - a monthly renewal tops the plan's credits up to the plan's amount, once per event, never above it;
 * - an old (replaced or ended) subscription changes nothing;
 * - a workspace that already pays cannot open a second checkout (it would start a second subscription).
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Firestore } from '../server/db/pgFirestore';
import { planCredits } from '../server/services/subscriptionLifecycleService';

const dbUrl = process.env.LF_TEST_DATABASE_URL;
const parsed = dbUrl ? new URL(dbUrl) : null;
if (parsed && !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) throw new Error('This probe requires an isolated local database.');
const run = randomUUID().replaceAll('-', '');
const uid = `probe-owner-${run}`;
const ws = `probe-subscription-${run}`;
const sub = `sub_${run}`;
const secret = 'whsec_local_probe_only';
let db: Firestore;
let server: Server;
let origin = '';
let stripe: ReturnType<typeof import('../server/services/stripeService').getStripe>;
let n = 0;
const skip = !dbUrl && 'LF_TEST_DATABASE_URL required';

before(async () => {
  if (!dbUrl) return;
  process.env.DATABASE_URL = dbUrl;
  process.env.STRIPE_SECRET_KEY = 'sk_test_local_probe_only';
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const { getDb } = await import('../server/db/firestore');
  const { getStripe } = await import('../server/services/stripeService');
  const { billingRouter } = await import('../server/routes/billingRoutes');
  const { registerStripeWebhookRoutes } = await import('../server/routes/stripeWebhookRoutes');
  db = getDb();
  stripe = getStripe();
  await db.collection('workspaces').doc(ws).set({
    uid, name: 'Isolated subscription probe', members: [uid], roles: { [uid]: 'owner' },
    plan: 'pro', billingCycle: 'monthly', stripeSubscriptionId: sub, stripeCustomerId: `cus_${run}`, computeCreditBalance: 1_000_000,
  });
  const app = express();
  registerStripeWebhookRoutes(app, {} as never);
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid }; next(); });
  app.use('/api/v1/billing', billingRouter);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, '127.0.0.1', e => e ? reject(e) : resolve()); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (!dbUrl) return;
  if (server) await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  if (db) {
    for (const table of ['stripeProcessedEvents', 'workspaceShards', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws]]);
    await db.terminate();
  }
});

const send = async (type: string, object: Record<string, unknown>, id = `evt_${run}_${++n}`) => {
  const payload = JSON.stringify({ id, type, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const res = await fetch(`${origin}/api/webhook/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload });
  assert.equal(res.status, 200);
  return id;
};
const workspace = async () => (await db.collection('workspaces').doc(ws).get()).data() || {};
const credits = async () => {
  const shards = await db.collection('workspaceShards').where('workspaceId', '==', ws).where('metric', '==', 'computeCreditBalance').get();
  let sum = 0; shards.forEach(d => { sum += Number(d.data()?.value || 0); });
  return Number((await workspace()).computeCreditBalance || 0) + sum;
};
const periodEnd = Date.UTC(2027, 0, 4) / 1000;

test('a cancel booked for the end of the paid month keeps the plan until then; taking it back clears the date', { skip }, async () => {
  await send('customer.subscription.updated', { id: sub, customer: `cus_${run}`, status: 'active', cancel_at_period_end: true, current_period_end: periodEnd, metadata: { plan: 'pro' } });
  let w = await workspace();
  assert.equal(w.plan, 'pro', 'still on the plan');
  assert.equal(w.planEndsAt, '2027-01-04T00:00:00.000Z');
  assert.equal(w.currentPeriodEnd, '2027-01-04T00:00:00.000Z');
  await send('customer.subscription.updated', { id: sub, customer: `cus_${run}`, status: 'active', cancel_at_period_end: false, current_period_end: periodEnd, metadata: { plan: 'pro' } });
  w = await workspace();
  assert.equal(w.planEndsAt, null, 'resumed: no end date');
  assert.equal(w.plan, 'pro');
});

test('a plan changed in Stripe is taken; an unknown or free plan name is not', { skip }, async () => {
  await send('customer.subscription.updated', { id: sub, status: 'active', current_period_end: periodEnd, metadata: { plan: 'enterprise' } });
  assert.equal((await workspace()).plan, 'enterprise');
  await send('customer.subscription.updated', { id: sub, status: 'active', current_period_end: periodEnd, metadata: { plan: 'free' } });
  await send('customer.subscription.updated', { id: sub, status: 'active', current_period_end: periodEnd, metadata: { plan: 'platinum' } });
  assert.equal((await workspace()).plan, 'enterprise');
  await send('customer.subscription.updated', { id: sub, status: 'active', current_period_end: periodEnd, metadata: { plan: 'pro' } });
});

test('a past-due subscription marks the payment past due; paid again, active', { skip }, async () => {
  await send('customer.subscription.updated', { id: sub, status: 'past_due', current_period_end: periodEnd, metadata: { plan: 'pro' } });
  assert.equal((await workspace()).paymentStatus, 'past_due');
  await send('customer.subscription.updated', { id: sub, status: 'active', current_period_end: periodEnd, metadata: { plan: 'pro' } });
  assert.equal((await workspace()).paymentStatus, 'active');
});

test('a monthly renewal tops the credits up to the plan amount, once per event, never above it', { skip }, async () => {
  await db.collection('workspaces').doc(ws).set({ computeCreditBalance: 250_000 }, { merge: true });
  const id = await send('invoice.paid', { customer: `cus_${run}`, subscription: sub, billing_reason: 'subscription_cycle' });
  assert.equal(await credits(), planCredits('pro'));
  await send('invoice.paid', { customer: `cus_${run}`, subscription: sub, billing_reason: 'subscription_cycle' }, id);
  assert.equal(await credits(), planCredits('pro'), 'a replayed event adds nothing');
  await send('invoice.paid', { customer: `cus_${run}`, subscription: sub, billing_reason: 'subscription_cycle' });
  assert.equal(await credits(), planCredits('pro'), 'unused credits are not added on top');
  assert.ok((await workspace()).lastRenewedAt);
});

test('the first payment (the checkout) and a newer API shape: only a renewal tops up', { skip }, async () => {
  await db.collection('workspaces').doc(ws).set({ computeCreditBalance: 100 }, { merge: true });
  const before = await credits();
  await send('invoice.paid', { customer: `cus_${run}`, subscription: sub, billing_reason: 'subscription_create' });
  assert.equal(await credits(), before, 'the checkout grants; its invoice does not grant again');
  await send('invoice.paid', { customer: `cus_${run}`, parent: { subscription_details: { subscription: sub } }, billing_reason: 'subscription_cycle' });
  assert.equal(await credits(), planCredits('pro'), 'the subscription is read from the newer invoice shape too');
});

test('an old subscription of the same customer changes nothing', { skip }, async () => {
  const before = await workspace();
  await send('customer.subscription.updated', { id: 'sub_old_one', customer: `cus_${run}`, status: 'active', cancel_at_period_end: true, current_period_end: periodEnd, metadata: { plan: 'enterprise' } });
  await send('invoice.paid', { customer: `cus_${run}`, subscription: 'sub_old_one', billing_reason: 'subscription_cycle' });
  const w = await workspace();
  assert.equal(w.plan, before.plan);
  assert.equal(w.planEndsAt ?? null, before.planEndsAt ?? null);
});

test('a workspace that already pays cannot open a second checkout', { skip }, async () => {
  const res = await fetch(`${origin}/api/v1/billing/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: ws, plan: 'enterprise' }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'SUBSCRIPTION_EXISTS');
});

test('Stripe ending the subscription drops the plan to free and clears the end date', { skip }, async () => {
  await send('customer.subscription.updated', { id: sub, status: 'active', cancel_at_period_end: true, current_period_end: periodEnd, metadata: { plan: 'pro' } });
  await send('customer.subscription.deleted', { id: sub, customer: `cus_${run}`, status: 'canceled' });
  const w = await workspace();
  assert.equal(w.plan, 'starter', 'the free plan (planFor reads starter as free)');
  assert.equal(w.stripeSubscriptionId, null);
  assert.equal(w.planEndsAt, null);
  assert.equal(w.subscriptionStatus, 'canceled');
  // a late update for the ended subscription does not bring the plan back
  await send('customer.subscription.updated', { id: sub, customer: `cus_${run}`, status: 'active', current_period_end: periodEnd, metadata: { plan: 'pro' } });
  assert.equal((await workspace()).plan, 'starter');
});
