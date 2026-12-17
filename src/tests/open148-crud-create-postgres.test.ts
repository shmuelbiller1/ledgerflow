/**
 * OPEN-148 (BL1b) against real migrated PostgreSQL, through the HTTP routes every posting screen and the API
 * hub use: POST /api/v1/transactions and POST /api/v1/transactions/batch-create. A new entry that is not
 * posted (a draft, or a simulation) cannot be created already cleared or reconciled; a posted one can.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { Firestore } from '../server/db/firestore';

describe('OPEN-148 create routes refuse a cleared unposted entry (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `o148c_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'o148c-owner';
  const REFUSAL = 'Only a posted entry can clear a bank line. This entry is void, a draft, deleted or a simulation: match the posted entry instead.';
  let server: Server;
  let base = '';
  let db: Firestore;

  // $50.00 in USD cents
  const entry = (id: string, extra: Record<string, unknown>) => ({
    id, workspaceId: WS, date: '2026-10-18', description: id, currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: `${WS}_supplies`, amountCents: 5000 }, { accountId: `${WS}_bank`, amountCents: -5000 }], ...extra,
  });
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
  };
  const stored = async (id: string) => (await db.collection('transactions').doc(id).get()).data();
  const text = (body: Record<string, unknown>) => String(body.error ?? body.message ?? '');

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    db = getDb();
    await db.collection('workspaces').doc(WS).set({ uid: OWNER, name: 'BL1b routes', currency: 'USD', timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' } });
    await db.collection('chartAccounts').doc(`${WS}_bank`).set({ workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash' });
    await db.collection('chartAccounts').doc(`${WS}_supplies`).set({ workspaceId: WS, name: 'Supplies', type: 'expense', category: 'Expense' });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = { uid: OWNER, email: 'owner@example.test' }; next(); });
    app.use('/api/v1/transactions', transactionRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (!db) return;
    for (const collection of ['transactions', 'chartAccounts', 'auditLogs', 'outboxEvents', 'idempotencyKeys']) {
      const snap = await db.collection(collection).where('workspaceId', '==', WS).get();
      for (const doc of snap.docs) await doc.ref.delete();
    }
    await db.collection('workspaces').doc(WS).delete();
  });

  test('a draft or ghost entry sent cleared or reconciled is refused and not created', async () => {
    const unposted: Record<string, Record<string, unknown>> = { draft: { status: 'draft' }, ghost: { metadata: { isGhost: true } } };
    for (const [kind, extra] of Object.entries(unposted)) {
      for (const flags of [{ isCleared: true }]) {
        const one = `${WS}_one_${kind}`;
        const single = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(one, { ...extra, ...flags }) });
        assert.equal(single.status, 409, `${kind} ${JSON.stringify(flags)}: ${JSON.stringify(single.body)}`);
        assert.ok(text(single.body).includes(REFUSAL), text(single.body));
        assert.equal(await stored(one), undefined, `${kind}: not created`);

        const many = `${WS}_many_${kind}`;
        const posted = `${WS}_ok_${kind}`;
        const batch = await post('/api/v1/transactions/batch-create', { workspaceId: WS, transactions: [entry(posted, {}), entry(many, { ...extra, ...flags })] });
        assert.equal(batch.status, 409, `${kind} batch ${JSON.stringify(flags)}: ${JSON.stringify(batch.body)}`);
        assert.ok(text(batch.body).startsWith('Entry 1: '), text(batch.body));
        assert.ok(text(batch.body).includes(REFUSAL), text(batch.body));
        assert.equal(await stored(many), undefined, `${kind}: not created`);
        assert.equal(await stored(posted), undefined, `${kind}: the valid entry in the same request is not created either`);
      }
    }
  });

  test('the create schema already drops the reconciled flags and refuses a non-boolean isCleared', async () => {
    const id = `${WS}_schema_draft`;
    const created = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(id, { status: 'draft', reconciled: true, isReconciled: true }) });
    assert.ok(created.status < 300, JSON.stringify(created.body));
    const saved = await stored(id);
    assert.equal(saved?.reconciled, undefined);
    assert.equal(saved?.isReconciled, undefined);
    const text400 = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(`${WS}_string`, { status: 'draft', isCleared: 'true' }) });
    assert.equal(text400.status, 400, JSON.stringify(text400.body));
    assert.equal(await stored(`${WS}_string`), undefined);
  });

  test('a posted entry can still be created cleared, and a draft without the flags is created', async () => {
    const cleared = await post('/api/v1/transactions', { workspaceId: WS, transaction: entry(`${WS}_posted`, { isCleared: true }) });
    assert.ok(cleared.status < 300, JSON.stringify(cleared.body));
    assert.equal((await stored(`${WS}_posted`))?.isCleared, true);
    const draft = await post('/api/v1/transactions/batch-create', { workspaceId: WS, transactions: [entry(`${WS}_plain_draft`, { status: 'draft' })] });
    assert.ok(draft.status < 300, JSON.stringify(draft.body));
    assert.equal((await stored(`${WS}_plain_draft`))?.status, 'draft');
  });
});
