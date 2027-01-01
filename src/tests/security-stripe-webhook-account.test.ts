/** U-1: the platform webhook endpoint refuses connected-account events, which belong to the signed gateway. */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { getStripe } from '../server/services/stripeService';
import { registerStripeWebhookRoutes } from '../server/routes/stripeWebhookRoutes';

test('a connected-account event sent to the platform webhook endpoint is refused before any booking', async () => {
  const previous = { key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
  process.env.STRIPE_SECRET_KEY = 'sk_test_local_probe_only';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_local_probe_only';
  const app = express();
  registerStripeWebhookRoutes(app, {} as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stripe = getStripe();
    const payload = JSON.stringify({
      id: 'evt_connected_account_probe', account: 'acct_other_workspace', type: 'checkout.session.completed',
      data: { object: { id: 'cs_probe', payment_status: 'paid', currency: 'usd', amount_total: 100, metadata: { invoiceId: 'inv_1', workspaceId: 'ws_other' } } },
    });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_local_probe_only' });
    const response = await fetch(`${origin}/api/webhook/stripe`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload,
    });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /Connected-account events/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (previous.key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = previous.key;
    if (previous.secret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = previous.secret;
  }
});
