/**
 * Shared real-PostgreSQL fixtures for ledger tests: a workspace with a bank and a supplies account, the
 * transactions router mounted on a throwaway Express server signed in as the workspace owner, and the
 * document router mounted the same way for document posting tests.
 */
import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import type pg from 'pg';
import express from 'express';
import type { Firestore } from '../../server/db/firestore';

/** Inserts the workspace (owned by `owner`, in USD) and its `${ws}_bank` and `${ws}_supplies` accounts. */
export async function seedBankAndSupplies(client: pg.Client, ws: string, owner: string, name: string): Promise<void> {
  await client.query('insert into public.workspaces (id, data) values ($1, $2)', [ws, {
    uid: owner, name, currency: 'USD', members: [owner], roles: { [owner]: 'owner' },
  }]);
  await client.query('insert into public."chartAccounts" (id, data) values ($1, $2), ($3, $4)', [
    `${ws}_bank`, { workspaceId: ws, name: 'Checking', type: 'asset', category: 'Cash' },
    `${ws}_supplies`, { workspaceId: ws, name: 'Supplies', type: 'expense', category: 'Expense' },
  ]);
}

export type DocumentRoutes = {
  db: Firestore;
  owner: string;
  base: string;
  made: string[];
  close: () => Promise<void>;
};

/** Serves /api/v1/documents as one generated owner, cleaning up workspaces created through `made`. */
export async function startDocumentRoutes(label: string): Promise<DocumentRoutes> {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (!url) throw new Error('LF_TEST_DATABASE_URL is not set');
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../../server/db/firestore');
  const { documentRouter } = await import('../../server/routes/documentRoutes');
  const db = getDb();
  const owner = `${label}-owner-${crypto.randomUUID()}`;
  const made: string[] = [];
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: owner }; next(); });
  app.use('/api/v1/documents', documentRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    db, owner, base, made,
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const table of ['transactions', 'invoices', 'bills', 'vendorCredits', 'chartAccounts', 'taxRates', 'idempotencyKeys', 'auditLogs']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [made]).catch(() => {});
      }
      await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
      await db.terminate();
    },
  };
}

export type TransactionRoutes = {
  db: Firestore;
  post: (path: string, body: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  stored: (id: string) => Promise<Record<string, unknown> | undefined>;
  close: () => Promise<void>;
};

/** Seeds the workspace as above through the app's database handle and serves /api/v1/transactions. */
export async function startTransactionRoutes(ws: string, owner: string, name: string): Promise<TransactionRoutes> {
  process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
  const { getDb } = await import('../../server/db/firestore');
  const { transactionRouter } = await import('../../server/routes/transactionRoutes');
  const db = getDb();
  await db.collection('workspaces').doc(ws).set({ uid: owner, name, currency: 'USD', timezone: 'UTC', members: [owner], roles: { [owner]: 'owner' } });
  await db.collection('chartAccounts').doc(`${ws}_bank`).set({ workspaceId: ws, name: 'Checking', type: 'asset', category: 'Cash' });
  await db.collection('chartAccounts').doc(`${ws}_supplies`).set({ workspaceId: ws, name: 'Supplies', type: 'expense', category: 'Expense' });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = { uid: owner, email: 'owner@example.test' }; next(); });
  app.use('/api/v1/transactions', transactionRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    db,
    async post(path, body) {
      const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
    },
    async stored(id) { return (await db.collection('transactions').doc(id).get()).data(); },
    async close() {
      server.close();
      for (const collection of ['transactions', 'chartAccounts', 'auditLogs', 'outboxEvents', 'idempotencyKeys']) {
        const snap = await db.collection(collection).where('workspaceId', '==', ws).get();
        for (const doc of snap.docs) await doc.ref.delete();
      }
      await db.collection('workspaces').doc(ws).delete();
    },
  };
}
