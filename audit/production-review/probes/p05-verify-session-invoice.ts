// P-05-1: /api/v1/billing/verify-session grants plan credits for ANY paid Checkout session whose metadata.workspaceId
// matches — including a customer-invoice payment session (mode 'payment', metadata {invoiceId, workspaceId}, no plan),
// which the owner can open on their own invoice's public pay link. Stripe retrieval is stubbed (same seam as
// src/tests/aup15-billing-credit-once.test.ts); database is the local lf_review.
import express from 'express';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
process.env.STRIPE_SECRET_KEY = 'sk_test_local_probe_only';
const { getDb } = await import('../../../src/server/db/firestore');
const { getStripe } = await import('../../../src/server/services/stripeService');
const { billingRouter } = await import('../../../src/server/routes/billingRoutes');
const db = getDb(); const stripe = getStripe();
const run = randomUUID().slice(0, 8), uid = `owner_${run}`, ws = `ws_p051_${run}`;
await db.collection('workspaces').doc(ws).set({ uid, name: 'P051', members: [uid], roles: { [uid]: 'owner' }, plan: 'free', computeCreditBalance: 100000 });
// what publicInvoiceRoutes.ts creates for POST /api/v1/invoices/public/:token/pay, after the payer paid 0.50
const invoiceSession = { id: `cs_test_inv_${run}`, mode: 'payment', payment_status: 'paid', amount_total: 50, currency: 'usd',
  metadata: { invoiceId: `inv_${run}`, workspaceId: ws, paymentToken: 'pay_xxxxxxxxxxxx', platformFeeCents: '0', rail: 'card' }, customer: null, subscription: null };
(stripe.checkout.sessions as unknown as { retrieve: unknown }).retrieve = async () => invoiceSession;
const app = express(); app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid }; next(); });
app.use('/api/v1/billing', billingRouter);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const before = (await db.collection('workspaces').doc(ws).get()).data()!;
console.log('before: plan =', before.plan, '| computeCreditBalance =', before.computeCreditBalance);
const r = await fetch(`${origin}/api/v1/billing/verify-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: ws, session_id: invoiceSession.id }) });
console.log('verify-session with an INVOICE payment session (mode=payment, amount 0.50, no plan):', r.status, JSON.stringify(await r.json()));
const after = (await db.collection('workspaces').doc(ws).get()).data()!;
console.log('after:  plan =', after.plan, '| computeCreditBalance =', after.computeCreditBalance, '| computeLimit =', after.computeLimit);
server.close();
for (const t of ['stripeProcessedEvents', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
await db.terminate();
