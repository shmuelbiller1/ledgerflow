/**
 * A plan paid by the year (#1423 CR9; the owner's prices of 22 Dec): what the checkout asks Stripe for, what the books
 * remember, and that a year paid at once brings the same credits every month as a plan paid by the month.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PLANS, planPriceCents } from '../lib/plans';
import { planCredits, refillYearlyPlans, subscribedPlan, yearlyRefillDue } from '../server/services/subscriptionLifecycleService';
import { localTestDatabaseUrl, startBillingWebhookServer, type BillingWebhookServer } from './helpers/billingWebhookServer';

test('the yearly prices are the owner\'s table, and a year costs ten months', () => {
  assert.deepEqual(PLANS.map(p => [p.id, p.monthlyUsd, p.yearlyUsd]), [['free', 0, 0], ['growth', 29, 290], ['pro', 99, 990], ['enterprise', 299, 2990]]);
  for (const plan of PLANS) assert.equal(planPriceCents(plan, 'year'), planPriceCents(plan, 'month') * 10);
});

test('a subscription is known by its price and how often it is paid', () => {
  const sub = (unit_amount: number, interval: string) => ({ id: 's', items: { data: [{ price: { unit_amount, currency: 'usd', recurring: { interval } } }] } });
  assert.equal(subscribedPlan(sub(29_000, 'year')), 'growth');
  assert.equal(subscribedPlan(sub(299_000, 'year')), 'enterprise');
  assert.equal(subscribedPlan(sub(29_000, 'month')), null, 'a yearly amount every month is no plan');
  assert.equal(subscribedPlan(sub(9_900, 'year')), null, 'a monthly amount once a year is no plan');
  assert.equal(subscribedPlan(sub(9_900, 'week')), null);
});

test('the monthly credits of a yearly plan: due once each month from the day the year started', () => {
  const books = { billingCycle: 'yearly', stripeSubscriptionId: 'sub', subscriptionStatus: 'active', lastUpgradedAt: '2026-01-31T10:00:00.000Z', currentPeriodEnd: '2027-01-31T10:00:00.000Z' };
  assert.equal(yearlyRefillDue(books, '2026-01-31'), false, 'the checkout gave the first month');
  assert.equal(yearlyRefillDue(books, '2026-02-27'), false);
  assert.equal(yearlyRefillDue(books, '2026-02-28'), true, 'a short month ends on its last day');
  const march = { ...books, lastRenewedAt: '2026-02-28T06:10:00.000Z' };
  assert.equal(yearlyRefillDue(march, '2026-03-30'), false);
  assert.equal(yearlyRefillDue(march, '2026-03-31'), true);
  assert.equal(yearlyRefillDue(march, '2026-04-02'), true, 'a night that did not run is made up');
  assert.equal(yearlyRefillDue({ ...march, lastRenewedAt: '2026-12-31T06:10:00.000Z' }, '2027-01-31'), false, 'the new year is Stripe\'s renewal');
  const renewing = { ...march, lastRenewedAt: '2026-12-31T06:10:00.000Z', currentPeriodEnd: '2028-01-31T10:00:00.000Z' };
  assert.equal(yearlyRefillDue(renewing, '2027-02-01'), false, 'also when the new end day arrives before the payment');
  assert.equal(yearlyRefillDue(renewing, '2027-02-28'), true, 'its second month is ours again');
  for (const change of [{ billingCycle: 'monthly' }, { stripeSubscriptionId: null }, { subscriptionStatus: 'canceled' }, { subscriptionStatus: 'past_due' }, { paymentStatus: 'past_due' }]) {
    assert.equal(yearlyRefillDue({ ...march, ...change }, '2026-04-02'), false, JSON.stringify(change));
  }
});

const dbUrl = localTestDatabaseUrl();
const skip = !dbUrl && 'LF_TEST_DATABASE_URL not set';
const run = randomUUID().replaceAll('-', '');
const uid = `yearly-owner-${run}`, ws = `yearly-books-${run}`, sub = `sub_y_${run}`, customer = `cus_y_${run}`;
let h: BillingWebhookServer;
const books = async () => (await h.db.collection('workspaces').doc(ws).get()).data() || {};
const post = (path: string, body: Record<string, unknown>) => fetch(`${h.origin}/api/v1/billing/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: ws, ...body }),
});

before(async () => {
  if (!dbUrl) return;
  h = await startBillingWebhookServer(dbUrl, uid);
  await h.db.collection('workspaces').doc(ws).set({ currency: 'USD', uid, name: 'Yearly plan books', members: [uid], roles: { [uid]: 'owner' }, computeCreditBalance: 0,
    // what a subscription these books had before left behind
    currentPeriodEnd: '2025-11-01T00:00:00.000Z', paymentStatus: 'past_due', subscriptionStatus: 'canceled' });
});
after(async () => { if (h) await h.close([ws]); });

test('checkout, books and nightly credits of a yearly plan', { skip }, async t => {
  type Asked = { line_items: Array<{ price_data: { unit_amount: number; recurring: { interval: string } } }>; metadata: Record<string, string> };
  const asked: Array<{ params: Asked; key?: string }> = [];
  t.mock.method(h.stripe.checkout.sessions, 'create', (async (params: Asked, options?: { idempotencyKey?: string }) => { asked.push({ params, key: options?.idempotencyKey }); return { url: 'https://checkout.test/1' }; }) as never);
  t.mock.method(h.stripe.subscriptions, 'retrieve', (async () => { throw new Error('not reachable in this test'); }) as never);
  assert.equal((await post('checkout', { plan: 'pro', period: 'year' })).status, 200);
  assert.equal((await post('checkout', { plan: 'pro' })).status, 200, 'no period named: by the month, as before');
  assert.equal((await post('checkout', { plan: 'pro', period: 'week' })).status, 400);
  assert.deepEqual(asked.map(a => [a.params.line_items[0].price_data.unit_amount, a.params.line_items[0].price_data.recurring.interval]), [[99_000, 'year'], [9_900, 'month']]);
  assert.notEqual(asked[0].key, asked[1].key, 'two choices, two checkouts');

  // the person comes back before Stripe's own notice arrives: both write the same
  const session = { id: `cs_y_${run}`, mode: 'subscription', payment_status: 'paid', metadata: asked[0].params.metadata, customer, subscription: sub };
  Object.assign(session.metadata, { workspaceId: ws });
  t.mock.method(h.stripe.checkout.sessions, 'retrieve', (async () => session) as never);
  assert.equal((await post('verify-session', { session_id: session.id })).status, 200);
  assert.equal((await books()).billingCycle, 'yearly');
  await h.send(`evt_y1_${run}`, 'checkout.session.completed', session);
  const paid = await books();
  assert.deepEqual([paid.plan, paid.billingCycle, paid.computeCreditBalance], ['pro', 'yearly', planCredits('pro')], 'the credits came once');
  assert.equal(paid.currentPeriodEnd, null, 'the end day of the earlier subscription is gone');
  assert.equal(paid.paymentStatus, null, 'and so is its late payment');
  assert.equal(yearlyRefillDue(paid, new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10)), true, 'so the second month comes');

  const price = (unit_amount: number, interval: string) => ({ items: { data: [{ price: { unit_amount, currency: 'usd', recurring: { interval } } }] } });
  const updated = (id: string, fields: object) => h.send(id, 'customer.subscription.updated', { id: sub, customer, status: 'active', ...fields });
  const nextYear = new Date(); nextYear.setUTCFullYear(nextYear.getUTCFullYear() + 1);
  await updated(`evt_y2_${run}`, { ...price(99_000, 'year'), current_period_end: Math.floor(nextYear.getTime() / 1000) });

  // two months later, with 100 credits left: topped up once, however often the night runs
  const later = new Date(Date.now() + 65 * 86_400_000);
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: 100 }, { merge: true });
  await refillYearlyPlans(h.db, new Date());
  assert.equal((await books()).computeCreditBalance, 100, 'nothing in the month that was paid for');
  await refillYearlyPlans(h.db, later);
  assert.equal((await books()).computeCreditBalance, planCredits('pro'));
  await h.db.collection('workspaces').doc(ws).set({ computeCreditBalance: 100 }, { merge: true });
  await refillYearlyPlans(h.db, later);
  assert.equal((await books()).computeCreditBalance, 100, 'once a month');
  // books in the bin get nothing
  await h.db.collection('workspaces').doc(ws).set({ status: 'pending_deletion' }, { merge: true });
  await refillYearlyPlans(h.db, new Date(later.getTime() + 40 * 86_400_000));
  assert.equal((await books()).computeCreditBalance, 100);
  await h.db.collection('workspaces').doc(ws).set({ status: 'active' }, { merge: true });

  // a switch to paying by the month, made at Stripe
  await updated(`evt_y3_${run}`, price(9_900, 'month'));
  assert.equal((await books()).billingCycle, 'monthly');

  // ended, and bought again: only Stripe's own notice arrives this time
  assert.ok((await books()).currentPeriodEnd);
  await h.send(`evt_y4_${run}`, 'customer.subscription.deleted', { id: sub, customer });
  assert.equal((await books()).currentPeriodEnd, null);
  await h.db.collection('workspaces').doc(ws).set({ currentPeriodEnd: '2025-11-01T00:00:00.000Z', paymentStatus: 'past_due' }, { merge: true });
  const again = { ...session, id: `cs_y2_${run}`, subscription: `${sub}_2` };
  await h.send(`evt_y5_${run}`, 'checkout.session.completed', again);
  const back = await books();
  assert.deepEqual([back.billingCycle, back.stripeSubscriptionId, back.currentPeriodEnd, back.paymentStatus], ['yearly', `${sub}_2`, null, null]);
});
