/**
 * Undeposited Funds and "Make deposit" (src/server/services/depositService.ts via
 * POST /api/v1/payments/deposits), with payments recorded by the real payment service.
 * Runs when LF_TEST_DATABASE_URL is set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';
import { isUndepositedFundsAccount, resolveAccountRole } from '../lib/accountUtils';
import { makeChartAccount } from './fixtures';

describe('Undeposited Funds account', () => {
  test('recognised by subtype or name, and never counted as a bank account', () => {
    const byName = makeChartAccount({ name: 'Undeposited Funds', type: 'asset', category: 'Cash' });
    assert.equal(isUndepositedFundsAccount(byName), true);
    assert.equal(resolveAccountRole(byName), 'asset');
    assert.equal(isUndepositedFundsAccount(makeChartAccount({ name: 'Holding', type: 'asset', subtype: 'undeposited_funds' })), true);
    assert.equal(isUndepositedFundsAccount(makeChartAccount({ name: 'Checking', type: 'asset', category: 'Cash' })), false);
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('Make deposit', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_dep_${suffix}`;
  const id = (name: string) => `${ws}_${name}`;
  let server: Server;
  let base = '';
  let db: Firestore;
  const paymentIds: string[] = [];

  const deposit = async (uid: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/v1/payments/deposits`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid },
      body: JSON.stringify({ workspaceId: ws, bankAccountId: id('bank'), date: '2026-06-15', ...body }),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { paymentRouter } = await import('../server/routes/paymentRoutes');
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    const { getDb } = await import('../server/db/firestore');
    const { createPaymentAtomic } = await import('../server/services/paymentService');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Deposits', currency: 'USD', members: ['owner-1', 'view-1'], roles: { 'view-1': 'viewer' } });
    const account = (name: string, fields: Record<string, unknown>) => db.collection('chartAccounts').doc(id(name)).set({ workspaceId: ws, ...fields });
    await account('bank', { name: 'Checking', type: 'asset', category: 'Cash', code: '1000' });
    await account('udf', { name: 'Undeposited Funds', type: 'asset', category: 'Current Assets', code: '1050' });
    await account('ar', { name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' });
    for (const [name, cents] of [['i1', 3000], ['i2', 4500], ['i3', 1000]] as const) {
      await db.collection('invoices').doc(id(name)).set({ workspaceId: ws, customerId: 'c1', amountCents: cents, status: 'sent', dueDate: '2026-07-01' });
      const pay = await createPaymentAtomic(db, {
        workspaceId: ws, uid: 'owner-1', paymentDate: '2026-06-10', amountCents: cents, customerId: 'c1', entityName: 'Acme',
        cashAccountId: name === 'i3' ? id('bank') : id('udf'),
        allocations: [{ documentId: id(name), documentType: 'invoice', amountCents: cents }],
      });
      paymentIds.push(pay.paymentId);
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/payments', paymentRouter);
    app.use('/api/v1/transactions', transactionRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'payments', 'invoices', 'chartAccounts', 'auditLogs', 'numberingSeries', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.terminate();
  });

  test('payments are numbered from their own series, one after another (they were random and could repeat; L-189)', async () => {
    const numbers = await Promise.all(paymentIds.map(async pid => (await db.collection('payments').doc(pid).get()).data()?.number));
    const year = new Date().toISOString().slice(0, 4);
    assert.deepEqual(numbers, [`PMT-${year}-0001`, `PMT-${year}-0002`, `PMT-${year}-0003`]);
  });

  test('a viewer cannot make deposits', async () => {
    assert.equal((await deposit('view-1', { paymentIds: paymentIds.slice(0, 2) })).status, 403);
  });

  test('refused: a payment that went straight to the bank, a non-bank target', async () => {
    assert.equal((await deposit('owner-1', { paymentIds: [paymentIds[0], paymentIds[2]] })).status, 400);
    assert.equal((await deposit('owner-1', { paymentIds: paymentIds.slice(0, 2), bankAccountId: id('udf') })).status, 400);
  });

  test('refused: money goes to the bank before it came in', async () => {
    const early = await deposit('owner-1', { paymentIds: paymentIds.slice(0, 2), date: '2026-01-01' });
    assert.deepEqual([early.status, /choose that day or a later one/.test(String(early.body.message))], [409, true], JSON.stringify(early.body));
  });

  test('two waiting payments become one deposit: DR bank 7500, CR Undeposited Funds 7500', async () => {
    const res = await deposit('owner-1', { paymentIds: paymentIds.slice(0, 2) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data as { transactionId: string; totalCents: number };
    assert.equal(data.totalCents, 7500);
    const tx = (await db.collection('transactions').doc(data.transactionId).get()).data();
    assert.deepEqual(tx?.lines.map((l: { accountId: string; amountCents: number }) => [l.accountId, l.amountCents]), [[id('bank'), 7500], [id('udf'), -7500]]);
    for (const pid of paymentIds.slice(0, 2)) {
      assert.equal((await db.collection('payments').doc(pid).get()).data()?.depositTransactionId, data.transactionId);
    }
  });

  test('a foreign receipt taken at the day’s rate clears exactly what went into Undeposited Funds', async () => {
    const { createPaymentAtomic } = await import('../server/services/paymentService');
    await db.collection('chartAccounts').doc(id('fx')).set({ workspaceId: ws, name: 'Exchange gain or loss', type: 'revenue', category: 'Rounding Differences', code: '7900' });
    await db.collection('invoices').doc(id('eur')).set({ workspaceId: ws, customerId: 'c1', amountCents: 10_000, status: 'sent', dueDate: '2026-07-01', date: '2026-06-01', currency: 'EUR', exchangeRate: 1.1 });
    const pay = await createPaymentAtomic(db, {
      workspaceId: ws, uid: 'owner-1', paymentDate: '2026-06-10', amountCents: 10_000, customerId: 'c1', entityName: 'Acme', cashAccountId: id('udf'),
      paymentExchangeRate: 1.2, allocations: [{ documentId: id('eur'), documentType: 'invoice', amountCents: 10_000 }],
    });
    const res = await deposit('owner-1', { paymentIds: [pay.paymentId] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // €100.00 received at 1.2 put $120.00 in the holding account; the invoice's own rate (1.1) would move $110.00
    assert.equal((res.body.data as { totalCents: number }).totalCents, 12_000);
    const held = (await db.pool.query<{ total: string }>(
      `select coalesce(sum((line->>'amountCents')::bigint), 0)::text as total from public."transactions", jsonb_array_elements(data->'lines') line
        where workspace_id = $1 and line->>'accountId' = $2`, [ws, id('udf')])).rows[0].total;
    assert.equal(held, '0');
  });

  test('a voided entry moves nothing, and a payment whose entry was reversed is not deposited', async () => {
    const { createPaymentAtomic } = await import('../server/services/paymentService');
    const receive = async (name: string) => {
      await db.collection('invoices').doc(id(name)).set({ workspaceId: ws, customerId: 'c1', amountCents: 5000, status: 'sent', dueDate: '2026-07-01' });
      return (await createPaymentAtomic(db, { workspaceId: ws, uid: 'owner-1', paymentDate: '2026-06-10', amountCents: 5000, customerId: 'c1', entityName: 'Acme',
        cashAccountId: id('udf'), allocations: [{ documentId: id(name), documentType: 'invoice', amountCents: 5000 }] })).paymentId;
    };
    const extra = (name: string, paymentId: string, status: string, sign: number) => db.collection('transactions').doc(id(name)).set({
      workspaceId: ws, uid: 'owner-1', date: '2026-06-11', status, type: 'actual', metadata: { paymentId },
      lines: [{ accountId: id('udf'), amountCents: sign * 5000 }, { accountId: id('ar'), amountCents: -sign * 5000 }],
    });
    const kept = await receive('v1');
    await extra('void-entry', kept, 'void', 1);
    const res = await deposit('owner-1', { paymentIds: [kept] });
    assert.equal((res.body.data as { totalCents: number }).totalCents, 5000, JSON.stringify(res.body));
    const reversed = await receive('v2');
    await extra('reversal', reversed, 'completed', -1);
    assert.equal((await deposit('owner-1', { paymentIds: [reversed] })).status, 409);
  });

  test('reversing a deposit puts its payments back: they can be deposited again, once', async () => {
    const payment = async () => (await db.collection('payments').doc(paymentIds[0]).get()).data()!;
    const first = String((await payment()).depositTransactionId);
    assert.ok(first && first !== 'undefined');
    const reverse = (extra: Record<string, unknown>) => fetch(`${base}/api/v1/transactions/${first}/reverse`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'owner-1' },
      body: JSON.stringify({ workspaceId: ws, reversalDate: '2026-06-16', reason: 'Wrong bank account', ...extra }),
    });
    // a corrected copy would move the money again while the payments were released: refused, nothing changes
    const lines = (await db.collection('transactions').doc(first).get()).data()!.lines;
    assert.equal((await reverse({ replacement: { description: 'Deposit, fixed wording', lines } })).status, 409);
    assert.equal((await reverse({ reversalDate: '2026-06-01' })).status, 400, 'not before the deposit');
    assert.equal(String((await payment()).depositTransactionId), first);
    // the bank register can still mark it cleared, but a bulk edit cannot move its amounts
    const patchTx = (data: Record<string, unknown>) => fetch(`${base}/api/v1/transactions/batch`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'owner-1' }, body: JSON.stringify({ workspaceId: ws, updates: [{ id: first, data }] }),
    });
    const moved = await patchTx({ lines: [{ accountId: id('bank'), amountCents: 7500 }, { accountId: id('ar'), amountCents: -7500 }] });
    assert.match(await moved.text(), /is a bank deposit/);
    assert.equal((await patchTx({ isCleared: true })).status, 200, "the bank register can still mark it cleared");
    const res = await reverse({});
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await payment()).depositTransactionId ?? null, null);
    const again = await deposit('owner-1', { paymentIds: paymentIds.slice(0, 2) });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal((again.body.data as { totalCents: number }).totalCents, 7500);
  });

  test('a payment whose entry an admin reversed from the journal holds nothing to deposit', async () => {
    const { createPaymentAtomic } = await import('../server/services/paymentService');
    await db.collection('invoices').doc(id('adm')).set({ workspaceId: ws, customerId: 'c1', amountCents: 2000, status: 'sent', dueDate: '2026-07-01' });
    const pay = await createPaymentAtomic(db, { workspaceId: ws, uid: 'owner-1', paymentDate: '2026-06-10', amountCents: 2000, customerId: 'c1', entityName: 'Acme',
      cashAccountId: id('udf'), allocations: [{ documentId: id('adm'), documentType: 'invoice', amountCents: 2000 }] });
    // what that reversal leaves: the entry marked as reversed, and a mirror that does not name the payment
    await db.pool.query(`update public."transactions" set data = data || '{"reversalEventId":"rev-by-admin"}'::jsonb where workspace_id = $1 and data->'metadata'->>'paymentId' = $2`, [ws, pay.paymentId]);
    const res = await deposit('owner-1', { paymentIds: [pay.paymentId] });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    // voided in place instead (an admin's override): not an imported payment to be converted and deposited
    await db.pool.query(`update public."transactions" set data = (data - 'reversalEventId') || '{"status":"void"}'::jsonb where workspace_id = $1 and data->'metadata'->>'paymentId' = $2`, [ws, pay.paymentId]);
    assert.equal((await deposit('owner-1', { paymentIds: [pay.paymentId] })).status, 409);
  });

  test('a payment can be deposited only once', async () => {
    assert.equal((await deposit('owner-1', { paymentIds: [paymentIds[0]] })).status, 409);
  });
});
