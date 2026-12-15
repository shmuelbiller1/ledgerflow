import './helpers/dom';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CashMovementDialog from '../components/banking/CashMovementDialog';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount } from './fixtures';
import { getSupabase } from '../lib/db/client';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import type { Firestore } from '../server/db/pgFirestore';
import type { Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
describe('DC1: typed decimal comma → production transaction route → PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  let server: Server;
  let base = '';
  const originalFetch = globalThis.fetch;
  const workspaces: string[] = [];
  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb();
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: 'test-user' }; next(); });
    app.use('/api/v1/transactions', (await import('../server/routes/transactionRoutes')).transactionRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    globalThis.fetch = (async (input, init) => {
      if (String(input).startsWith('/api/v1/transactions')) return originalFetch(`${base}${String(input)}`, init);
      if (String(input).startsWith('/')) return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      return originalFetch(input, init);
    }) as typeof fetch;
  });
  after(async () => {
    cleanup();
    globalThis.fetch = originalFetch;
    await flushScheduledOutboxDrains();
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (db) {
      for (const ws of workspaces) for (const table of ['outboxEvents', 'auditLogs', 'idempotencyKeys', 'quotaMeters', 'transactions', 'chartAccounts', 'workspaces']) {
        await db.pool.query(`DELETE FROM public."${table}" WHERE workspace_id=$1 OR id=$1`, [ws]);
      }
      await db.terminate();
    }
    await getSupabase().auth.dispose();
  });
  for (const c of [
    { currency: 'EUR', typed: '12,50', minor: 1250 },
    { currency: 'JPY', typed: '1.234,00', minor: 1234 },
    { currency: 'KWD', typed: '12,50', minor: 12500 },
    { currency: 'KWD', typed: '0.001 * 1', minor: 1 },
    { currency: 'JPY', typed: '1.499 + 0', minor: 1 },
  ]) for (const direction of ['in', 'out'] as const) test(`${c.currency} ${c.typed} money ${direction} persists the exact balanced minor units`, async () => {
    const ws = `dc1_${randomUUID()}`;
    workspaces.push(ws);
    const workspace = { ...setComponentWorkspace('owner', c.currency), id: ws };
    await db.collection('workspaces').doc(ws).set(workspace);
    useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [workspace] });
    const bank = makeChartAccount({ id: `${ws}_bank`, workspaceId: ws, name: 'Bank', type: 'asset', category: 'Cash', code: '1000' });
    const rent = makeChartAccount({ id: `${ws}_rent`, workspaceId: ws, name: 'Rent', type: 'expense', category: 'Operating Expenses', code: '6000' });
    for (const a of [bank, rent]) await db.collection('chartAccounts').doc(a.id).set(a);
    useLedgerStore.setState({ accounts: [bank, rent], transactions: [], customers: [], vendors: [] });
    markComponentCollectionsLoaded('accounts', 'transactions', 'customers', 'vendors');
    try {
      render(<CashMovementDialog isOpen direction={direction} onClose={() => {}} />);
      fireEvent.change(screen.getByLabelText('Amount'), { target: { value: c.typed } });
      fireEvent.change(screen.getByLabelText(direction === 'in' ? 'Money goes into' : 'Money comes out of'), { target: { value: bank.id } });
      fireEvent.change(screen.getByLabelText(direction === 'in' ? 'What is it for?' : 'What was it for?'), { target: { value: rent.id } });
      fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-03-01' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Record money ${direction}` })); });
      await waitFor(async () => assert.equal((await db.collection('transactions').where('workspaceId', '==', ws).get()).size, 1));
      const tx = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs[0].data() as Transaction;
      assert.equal(tx.currency, c.currency);
      assert.equal(tx.totalAmountCents, c.minor);
      assert.deepEqual(tx.lines.map(l => l.amountCents), direction === 'in' ? [c.minor, -c.minor] : [-c.minor, c.minor]);
      assert.equal(tx.lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
    } finally { cleanup(); await flushScheduledOutboxDrains(); }
  });
});
