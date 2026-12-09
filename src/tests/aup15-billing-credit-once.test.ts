/**
 * AUP-15: a paid checkout session grants its plan credits once, whether the webhook or verify-session arrives
 * first, or both at once. Isolated PostgreSQL only; Stripe retrieval is mocked.
 */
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
let h: BillingWebhookServer;
const sessionFor = (workspaceId: string) => ({ id: `cs_test_${workspaceId}`, mode: 'subscription', payment_status: 'paid', metadata: { workspaceId, plan: 'pro' }, customer: `cus_${workspaceId}`, subscription: `sub_${workspaceId}` });

before(async () => {
  if (!dbUrl) return;
  h = await startBillingWebhookServer(dbUrl, uid);
  for (const id of [first, second, third]) await h.db.collection('workspaces').doc(id).set({ currency: 'USD', uid, name: 'Isolated billing probe', members: [uid], roles: { [uid]: 'owner' }, computeCreditBalance: 0, paymentStatus: 'past_due' });
});

after(async () => {
  if (h) await h.close([first, second, third]);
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
