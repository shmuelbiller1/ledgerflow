// P-05-3: POST /api/v1/payments/payout-run sends the Stripe transfer BEFORE createPaymentIdempotent validates and
// books the payment. Every refusal inside the booking (bill awaiting approval, locked period, overpayment, bad cash
// account, void bill) leaves money sent and nothing booked; a retry with a corrected date is a NEW transfer.
// Real route + real payment service on live lf_review; stripe.transfers.create stubbed to count transfers.
import express from 'express';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
process.env.STRIPE_SECRET_KEY = 'sk_test_local_probe_only';
const { getDb } = await import('../../../src/server/db/firestore');
const { getStripe } = await import('../../../src/server/services/stripeService');
const { paymentRouter } = await import('../../../src/server/routes/paymentRoutes');
const db = getDb(); const stripe = getStripe();
const transfers: Array<{ amount: number; destination: string; key: string }> = [];
const seenKeys = new Map<string, string>();
(stripe.transfers as unknown as { create: unknown }).create = async (p: { amount: number; destination: string }, o: { idempotencyKey: string }) => {
  if (seenKeys.has(o.idempotencyKey)) return { id: seenKeys.get(o.idempotencyKey) };          // Stripe idempotency
  const id = `tr_${transfers.length + 1}`; seenKeys.set(o.idempotencyKey, id); transfers.push({ amount: p.amount, destination: p.destination, key: o.idempotencyKey }); return { id };
};
const run = randomUUID().slice(0, 6), ws = `ws_p053_${run}`, book = `bk_${run}`, id = (k: string) => `${ws}_${k}`;
await db.collection('workspaces').doc(ws).set({ uid: `own_${run}`, name: 'P053', currency: 'USD', timezone: 'UTC', plan: 'business', members: [`own_${run}`, book], roles: { [`own_${run}`]: 'owner', [book]: 'bookkeeper' },
  lockDate: '2026-09-30', invoiceApproval: { billThresholdCents: 100000 }, defaultAccountMappings: { ap: id('ap'), cash: id('cash') } });
for (const [k, code, name, type] of [['cash', '1000', 'Checking', 'asset'], ['ap', '2000', 'Accounts Payable', 'liability'], ['exp', '5000', 'Expense', 'expense']])
  await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category: type });
await db.collection('vendors').doc(id('v1')).set({ id: id('v1'), workspaceId: ws, name: 'Acme Supply', stripeConnectAccountId: 'acct_vendor_probe' });
await db.collection('bills').doc(id('big')).set({ id: id('big'), workspaceId: ws, vendorId: id('v1'), number: 'B-1', date: '2026-10-01', status: 'pending', currency: 'USD', exchangeRate: 1, amountCents: 500000, amountPaidCents: 0 });
await db.collection('bills').doc(id('small')).set({ id: id('small'), workspaceId: ws, vendorId: id('v1'), number: 'B-2', date: '2026-09-01', status: 'approved', currency: 'USD', exchangeRate: 1, amountCents: 20000, amountPaidCents: 0 });
const app = express(); app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { user: object }).user = { uid: book, email: 'bk@test.local', email_verified: true }; next(); });
app.use('/api/v1/payments', paymentRouter);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payments/payout-run`;
const payout = async (label: string, body: object) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: ws, cashAccountId: id('cash'), ...body }) });
  const j = await r.json() as { completed?: unknown[]; failed?: Array<{ message: string }> };
  const booked = (await db.collection('payments').where('workspaceId', '==', ws).get()).size;
  console.log(`${label}: HTTP ${r.status} completed=${j.completed?.length ?? 0} failed=${j.failed?.map(f => f.message.slice(0, 70)).join(' / ') || 0} | transfers so far=${transfers.length} (${transfers.reduce((s, t) => s + t.amount, 0)} cents) | payments booked=${booked}`);
};
await payout('1. 5,000.00 bill awaiting approval (limit 1,000.00)', { paymentDate: '2026-10-15', payouts: [{ vendorId: id('v1'), vendorName: 'Acme Supply', amountCents: 500000, operationId: `op_big_${run}`, allocations: [{ documentId: id('big'), documentType: 'bill', amountCents: 500000 }] }] });
await payout('2. 200.00 approved bill, pay date in locked September', { paymentDate: '2026-09-20', payouts: [{ vendorId: id('v1'), vendorName: 'Acme Supply', amountCents: 20000, operationId: `op_small_${run}`, allocations: [{ documentId: id('small'), documentType: 'bill', amountCents: 20000 }] }] });
await payout('3. same item retried with the date corrected to Oct', { paymentDate: '2026-10-02', payouts: [{ vendorId: id('v1'), vendorName: 'Acme Supply', amountCents: 20000, operationId: `op_small_${run}`, allocations: [{ documentId: id('small'), documentType: 'bill', amountCents: 20000 }] }] });
server.close();
for (const t of ['payments', 'transactions', 'bills', 'vendors', 'chartAccounts', 'idempotencyKeys', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
await db.terminate();
