/**
 * The workspace's own plan month to month (owner, 4 Dec: "month to month like a subscription, cancel and
 * resume"), through the signed Stripe webhook on an isolated PostgreSQL database:
 * - a cancel booked for the end of the paid month keeps the plan and records the date; taking it back clears it;
 * - the plan is the price being paid (a switch in the billing portal), and the subscription as Stripe has it
 *   now wins over an older event delivered late;
 * - Stripe ending the subscription drops the plan to free;
 * - a monthly renewal tops the plan's credits up to the plan's amount, once per invoice, from an overspent
 *   balance too, never above it;
 * - an old (replaced or ended) subscription changes nothing;
 * - a workspace that already pays cannot open a second checkout (it would start a second subscription).
 */
import test, { after, afterEach, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { planCredits, subscribedPlan } from '../server/services/subscriptionLifecycleService';
import { localTestDatabaseUrl, startBillingWebhookServer, type BillingWebhookServer } from './helpers/billingWebhookServer';

const dbUrl = localTestDatabaseUrl();
const run = randomUUID().replaceAll('-', '');
const uid = `probe-owner-${run}`;
const ws = `probe-subscription-${run}`;
const sub = `sub_${run}`;
const customer = `cus_${run}`;
let h: BillingWebhookServer;
let n = 0;
const skip = !dbUrl && 'LF_TEST_DATABASE_URL required';
/** The subscriptions as "Stripe" has them now; an id not here cannot be fetched, so the event's own snapshot is used. */
const stripeNow = new Map<string, Record<string, unknown>>();

before(async () => {
  if (!dbUrl) return;
  h = await startBillingWebhookServer(dbUrl, uid);
  await h.db.collection('workspaces').doc(ws).set({ currency: 'USD',
    uid, name: 'Isolated subscription probe', members: [uid], roles: { [uid]: 'owner' },
    plan: 'pro', billingCycle: 'monthly', stripeSubscriptionId: sub, stripeCustomerId: customer, computeCreditBalance: 1_000_000,
  });
});
beforeEach(() => {
  if (!h) return;
  stripeNow.clear();
  mock.method(h.stripe.subscriptions, 'retrieve', (async (id: string) => {
    const found = stripeNow.get(id);
    if (!found) throw new Error('not reachable in this test');
    return found;
  }) as never);
});
afterEach(() => mock.restoreAll());
after(async () => { if (h) await h.close([ws]); });

const send = (type: string, object: Record<string, unknown>, id = `evt_${run}_${++n}`) => h.send(id, type, object);
const workspace = async () => (await h.db.collection('workspaces').doc(ws).get()).data() || {};
const credits = async () => {
  const shards = await h.db.collection('workspaceShards').where('workspaceId', '==', ws).where('metric', '==', 'computeCreditBalance').get();
  let sum = 0; shards.forEach(d => { sum += Number(d.data()?.value || 0); });
  return Number((await workspace()).computeCreditBalance || 0) + sum;
};
const periodEnd = Date.UTC(2027, 0, 4) / 1000;
const update = (fields: Record<string, unknown>) => send('customer.subscription.updated', { id: sub, customer, status: 'active', current_period_end: periodEnd, metadata: { plan: 'pro' }, ...fields });
const renewal = (fields: Record<string, unknown> = {}, id?: string) => send('invoice.paid', { id: `in_${run}_${++n}`, customer, subscription: sub, billing_reason: 'subscription_cycle', ...fields }, id);

test('a cancel booked for the end of the paid month keeps the plan until then; taking it back clears the date', { skip }, async () => {
  await update({ cancel_at_period_end: true });
  let w = await workspace();
  assert.equal(w.plan, 'pro', 'still on the plan');
  assert.equal(w.planEndsAt, '2027-01-04T00:00:00.000Z');
  assert.equal(w.currentPeriodEnd, '2027-01-04T00:00:00.000Z');
  await update({ cancel_at_period_end: false });
  w = await workspace();
  assert.equal(w.planEndsAt, null, 'resumed: no end date');
  assert.equal(w.plan, 'pro');
});

test('an older cancel delivered after the resume does not bring the end date back: Stripe\'s current state wins', { skip }, async () => {
  stripeNow.set(sub, { id: sub, customer, status: 'active', cancel_at_period_end: false, current_period_end: periodEnd, metadata: { plan: 'pro' } });
  await update({ cancel_at_period_end: true });
  assert.equal((await workspace()).planEndsAt, null);
});

test('the plan is the price being paid: a switch in the billing portal is taken even when the checkout label is old', { skip }, async () => {
  const price = (usd: number) => ({ items: { data: [{ price: { unit_amount: usd * 100, currency: 'usd', recurring: { interval: 'month' } } }] } });
  await update({ ...price(299), metadata: { plan: 'pro' } });
  assert.equal((await workspace()).plan, 'enterprise');
  await update({ ...price(29), metadata: { plan: 'pro' } });
  assert.equal((await workspace()).plan, 'growth');
  await update({ ...price(57), metadata: { plan: 'enterprise' } });
  assert.equal((await workspace()).plan, 'growth', 'a price that is no plan leaves the plan as it is');
  await update(price(99));
  assert.equal((await workspace()).plan, 'pro');
});

test('without a price on the subscription, a known paid plan name is taken; an unknown or free one is not', { skip }, async () => {
  assert.equal(subscribedPlan({ id: 's', metadata: { plan: 'free' } }), null);
  assert.equal(subscribedPlan({ id: 's', metadata: { plan: 'platinum' } }), null);
  assert.equal(subscribedPlan({ id: 's', items: { data: [{ price: { unit_amount: 9900, currency: 'usd', recurring: { interval: 'year' } } }] } }), null);
  await update({ metadata: { plan: 'enterprise' } });
  assert.equal((await workspace()).plan, 'enterprise');
  await update({ metadata: { plan: 'pro' } });
});

test('a past-due subscription marks the payment past due; paid again, active', { skip }, async () => {
  await update({ status: 'past_due' });
  assert.equal((await workspace()).paymentStatus, 'past_due');
  await update({ status: 'active' });
  assert.equal((await workspace()).paymentStatus, 'active');
});

test('a monthly renewal tops the credits up to the plan amount, once per event, never above it', { skip }, async () => {
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: 250_000 }, { merge: true });
  const id = await renewal();
  assert.equal(await credits(), planCredits('pro'));
  await h.send(id, 'invoice.paid', { id: `in_replayed_${run}`, customer, subscription: sub, billing_reason: 'subscription_cycle' });
  assert.equal(await credits(), planCredits('pro'), 'a replayed event adds nothing');
  await renewal();
  assert.equal(await credits(), planCredits('pro'), 'unused credits are not added on top');
  assert.ok((await workspace()).lastRenewedAt);
});

test('two events for one invoice grant its renewal once, even after credits were spent in between', { skip }, async () => {
  const invoice = `in_twice_${run}`;
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: 0 }, { merge: true });
  await renewal({ id: invoice });
  assert.equal(await credits(), planCredits('pro'));
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: planCredits('pro') - 100_000 }, { merge: true });
  await renewal({ id: invoice });
  assert.equal(await credits(), planCredits('pro') - 100_000, 'the second event for the same invoice grants nothing');
});

test('a plan change that takes effect at renewal is granted at the new amount, even before the subscription update arrives', { skip }, async () => {
  await h.db.collection('workspaces').doc(ws).set({ plan: 'pro', computeCreditBalance: 0 }, { merge: true });
  stripeNow.set(sub, { id: sub, customer, status: 'active', items: { data: [{ price: { unit_amount: 29_900, currency: 'usd', recurring: { interval: 'month' } } }] } });
  await renewal();
  assert.equal(await credits(), planCredits('enterprise'));
  assert.equal((await workspace()).plan, 'enterprise');
  await h.db.collection('workspaces').doc(ws).set({ plan: 'pro' }, { merge: true });
});

test('an overspent (negative) balance is topped up to the full plan amount', { skip }, async () => {
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: -1_000 }, { merge: true });
  await renewal();
  assert.equal(await credits(), planCredits('pro'));
});

test('the first payment (the checkout) and a newer API shape: only a renewal tops up', { skip }, async () => {
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: 100 }, { merge: true });
  await renewal({ billing_reason: 'subscription_create' });
  assert.equal(await credits(), 100, 'the checkout grants; its invoice does not grant again');
  await renewal({ subscription: undefined, parent: { subscription_details: { subscription: sub } } });
  assert.equal(await credits(), planCredits('pro'), 'the subscription is read from the newer invoice shape too');
});

test('an old subscription of the same customer changes nothing', { skip }, async () => {
  const before = await workspace();
  await send('customer.subscription.updated', { id: 'sub_old_one', customer, status: 'active', cancel_at_period_end: true, current_period_end: periodEnd, metadata: { plan: 'enterprise' } });
  await renewal({ subscription: 'sub_old_one' });
  const w = await workspace();
  assert.equal(w.plan, before.plan);
  assert.equal(w.planEndsAt ?? null, before.planEndsAt ?? null);
});

test('a workspace that already pays cannot open a second checkout', { skip }, async () => {
  const res = await fetch(`${h.origin}/api/v1/billing/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: ws, plan: 'enterprise' }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'SUBSCRIPTION_EXISTS');
});

test('Stripe ending the subscription drops the plan to free and clears the end date', { skip }, async () => {
  await update({ cancel_at_period_end: true });
  await send('customer.subscription.deleted', { id: sub, customer, status: 'canceled' });
  const w = await workspace();
  assert.equal(w.plan, 'starter', 'the free plan (planFor reads starter as free)');
  assert.equal(w.stripeSubscriptionId, null);
  assert.equal(w.planEndsAt, null);
  assert.equal(w.subscriptionStatus, 'canceled');
  // a late update for the ended subscription does not bring the plan back
  await update({});
  assert.equal((await workspace()).plan, 'starter');
});

test('a cancellation invalidates the grant baseline it captured (review P1)', { skip }, async () => {
  const { resolveEffectiveEntitlement } = await import('../lib/entitlements');
  // A complimentary grant displaced the meter while Pro was paid: the baseline records 'pro'.
  await h.db.collection('workspaces').doc(ws).update({ planBeforeGrant: 'pro' });
  // The bug this guards: with the stale baseline and no covering grant, the resolver restores Pro
  // although the subscription is gone.
  const stale = await workspace();
  const staleEff = resolveEffectiveEntitlement(
    { ...stale, bypassBilling: false, bypassBillingGrantId: null, bypassBillingUntil: null }, [], new Date());
  assert.equal(staleEff.effectivePlan, 'pro', 'the stale baseline is exactly the state under review');
  // Re-running the cancellation downgrades the baseline to the plan they now have.
  await send('customer.subscription.deleted', { id: sub, customer, status: 'canceled' });
  const w = await workspace();
  assert.equal(w.planBeforeGrant, 'starter', 'cancellation downgrades the entitlement it removed');
  // The grant then ends and the sweep clears the mirror: the free plan, never pro.
  const eff = resolveEffectiveEntitlement(
    { ...w, bypassBilling: false, bypassBillingGrantId: null, bypassBillingUntil: null }, [], new Date());
  assert.equal(eff.effectivePlan, 'free', 'Pro must not come back after the grant ends (planFor reads starter as free)');
});

test('a restored backup cannot rewrite the Stripe-sourced plan facts (review P1)', { skip }, async () => {
  const { exportWorkspaceBackup, restoreWorkspaceBackup } = await import('../server/services/workspaceRestoreService');
  const before = await workspace();
  const backup = await exportWorkspaceBackup(h.db, ws, uid);
  const forged = JSON.parse(JSON.stringify(backup)) as Record<string, Record<string, unknown>>;
  forged.workspace = {
    ...forged.workspace, id: ws,
    subscriptionPlan: 'enterprise', subscriptionStatus: 'active', planEndsAt: '2030-01-01T00:00:00.000Z',
  };
  delete forged.metadata; // no metadata: accepted like an older, unsigned backup
  await restoreWorkspaceBackup(h.db, ws, forged);
  const w = await workspace();
  assert.equal(w.subscriptionPlan ?? null, before.subscriptionPlan ?? null, 'subscriptionPlan is not restorable');
  assert.equal(w.subscriptionStatus ?? null, before.subscriptionStatus ?? null, 'subscriptionStatus is not restorable');
  assert.equal(w.planEndsAt ?? null, before.planEndsAt ?? null, 'planEndsAt is not restorable');
});
