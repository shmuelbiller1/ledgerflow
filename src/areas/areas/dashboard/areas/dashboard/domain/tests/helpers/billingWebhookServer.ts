/**
 * One isolated server for the billing tests: the signed Stripe webhook and the billing routes, on the
 * local test database, with a test Stripe key and webhook secret. Used by the checkout-credit and the
 * subscription tests (AUP-15, the plan month to month).
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import assert from 'node:assert/strict';
import type { Firestore } from '../../server/db/pgFirestore';

export const WEBHOOK_TEST_SECRET = 'whsec_local_probe_only';

export interface BillingWebhookServer {
  db: Firestore;
  stripe: ReturnType<typeof import('../../server/services/stripeService').getStripe>;
  origin: string;
  /** Sends a signed event; the webhook must answer 200. Returns the event id. */
  send: (id: string, type: string, object: Record<string, unknown>) => Promise<string>;
  close: (cleanupIds: string[]) => Promise<void>;
}

/** Refuses anything but a local database: these tests write and delete rows. */
export function localTestDatabaseUrl(): string | undefined {
  const dbUrl = process.env.LF_TEST_DATABASE_URL;
  const parsed = dbUrl ? new URL(dbUrl) : null;
  if (parsed && !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) throw new Error('This probe requires an isolated local database.');
  return dbUrl;
}

export async function startBillingWebhookServer(dbUrl: string, uid: string): Promise<BillingWebhookServer> {
  process.env.DATABASE_URL = dbUrl;
  process.env.STRIPE_SECRET_KEY = 'sk_test_local_probe_only';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_TEST_SECRET;
  const { getDb } = await import('../../server/db/firestore');
  const { getStripe } = await import('../../server/services/stripeService');
  const { billingRouter } = await import('../../server/routes/billingRoutes');
  const { registerStripeWebhookRoutes } = await import('../../server/routes/stripeWebhookRoutes');
  const db = getDb();
  const stripe = getStripe();
  const app = express();
  registerStripeWebhookRoutes(app, {} as never);
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid }; next(); });
  app.use('/api/v1/billing', billingRouter);
  const server: Server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', e => e ? reject(e) : resolve(s)); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (id: string, type: string, object: Record<string, unknown>) => {
    const payload = JSON.stringify({ id, type, data: { object } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_TEST_SECRET });
    const res = await fetch(`${origin}/api/webhook/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload });
    assert.equal(res.status, 200);
    return id;
  };
  const close = async (cleanupIds: string[]) => {
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    for (const table of ['stripeProcessedEvents', 'workspaceShards', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [cleanupIds]);
    }
    await db.terminate();
  };
  return { db, stripe, origin, send, close };
}
