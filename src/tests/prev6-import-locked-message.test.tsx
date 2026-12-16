/**
 * PREV-6 (OPEN-1017): the bank import's success message counts what was actually imported. Rows dated on
 * or before the lock date are left out of the import (the confirmed default — FOR_YOU §22.11), rows
 * already in the book are never re-sent, and rows the server recognises as already imported are skipped:
 * none of them may be claimed by the count. The behaviour — leaving locked rows out — does not change.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useTransactionActions } from '../hooks/useTransactionActions';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { captureToasts, serverScenarios, stubServer } from './helpers/failureHarness';
import { getSupabase } from '../lib/db/client';
import type { ImportedTransaction } from '../hooks/transactionActions/shared';

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

const row = (date: string, description: string, extra: Partial<ImportedTransaction> = {}): ImportedTransaction =>
  ({ date, description, amountCents: -1000, ...extra });

const bulkOnly = { isSave: (call: { url: string }) => call.url.includes('/transactions/bulk') };

/** the owner's workspace, hard-closed through `lockDate` */
function closedWorkspace(lockDate: string) {
  const ws = setComponentWorkspace('owner', 'USD');
  useAuthStore.setState({ workspaces: [{ ...ws, lockDate }] });
}

test('PREV-6: a row in a locked month is left out of the import and the success message says so', async () => {
  closedWorkspace('2026-09-30');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const toasts = captureToasts();
  const server = stubServer(serverScenarios.ok(), bulkOnly);
  const { result } = renderHook(() => useTransactionActions());

  let ok = false;
  await act(async () => { ok = await result.current.handleImportTransactions([
    row('2026-09-15', 'Coffee, closed month'),
    row('2026-10-05', 'Rent'),
    row('2026-10-12', 'Deposit'),
  ]); });
  assert.equal(ok, true, 'the import itself still succeeds — only the message changes');
  assert.deepEqual(toasts.of('success'), ['Imported 2 transactions (1 in a locked month, left out).']);
  const body = (await server.saveSent).body as { bankLines: Array<{ date: string }> };
  assert.deepEqual(body.bankLines.map(l => l.date), ['2026-10-05', '2026-10-12'], 'the locked row never reaches the server');
});

test('PREV-6: every row already in the book is counted once as already imported, not as imported', async () => {
  closedWorkspace('2026-09-30');
  useLedgerStore.setState({
    accounts: [],
    transactions: [{ id: 't-existing', bankTransactionId: 'TX-77', date: '2026-10-05', description: 'Rent', amountCents: -1000 } as never],
  });
  const toasts = captureToasts();
  const server = stubServer(serverScenarios.ok(), bulkOnly);
  const { result } = renderHook(() => useTransactionActions());

  await act(async () => { await result.current.handleImportTransactions([
    row('2026-10-05', 'Rent', { bankTransactionId: 'TX-77' }),
    row('2026-10-12', 'Deposit'),
  ]); });
  assert.deepEqual(toasts.of('success'), ['Imported 1 transactions (1 already imported).']);
  const body = (await server.saveSent).body as { bankLines: Array<{ date: string }> };
  assert.deepEqual(body.bankLines.map(l => l.date), ['2026-10-12'], 'the row already in the book is not re-sent');
});

test('PREV-6: a row the server recognises as already imported is not counted as imported either', async () => {
  closedWorkspace('2026-09-30');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const toasts = captureToasts();
  stubServer(serverScenarios.ok({ status: 'success', skippedDuplicates: 1, transactions: [{ id: 'written' }] }), bulkOnly);
  const { result } = renderHook(() => useTransactionActions());

  await act(async () => { await result.current.handleImportTransactions([
    row('2026-10-05', 'Rent', { importIdentity: 'fp-rent-oct' }),
    row('2026-10-12', 'Deposit'),
  ]); });
  assert.deepEqual(toasts.of('success'), ['Imported 1 transactions (1 already imported).']);
});

test('PREV-6: a file entirely inside the locked month imports nothing and says exactly that', async () => {
  closedWorkspace('2026-10-31');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const toasts = captureToasts();
  const server = stubServer(serverScenarios.ok(), bulkOnly);
  const { result } = renderHook(() => useTransactionActions());

  let ok = false;
  await act(async () => { ok = await result.current.handleImportTransactions([
    row('2026-10-05', 'Rent'),
    row('2026-10-12', 'Deposit'),
  ]); });
  assert.equal(ok, true);
  assert.deepEqual(toasts.of('success'), ['Imported 0 transactions (2 in a locked month, left out).']);
  assert.equal(server.saves().length, 0, 'nothing was sent, so nothing was written');
});
