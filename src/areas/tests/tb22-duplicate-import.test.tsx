/** TB-22 (1): importing the same bank lines again warns, names the lines already there, and adds none. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useTransactionActions } from '../hooks/useTransactionActions';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { captureToasts, serverScenarios, stubServer } from './helpers/failureHarness';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('a second import warns and names each bank line that is already there', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [], bankLines: [] });
  const toasts = captureToasts();
  const server = stubServer(serverScenarios.ok({ status: 'ok', count: 0, skippedDuplicates: 2, transactions: [] }), { isSave: call => call.url.includes('/transactions/bulk') });
  const { result } = renderHook(() => useTransactionActions());
  await act(async () => {
    await result.current.handleImportTransactions([
      { date: '2026-10-01', description: 'Rent October', amountCents: -10000, importIdentity: 'fp-rent' },
      { date: '2026-10-02', description: 'Card fee', amountCents: -250, importIdentity: 'fp-fee' },
    ]);
  });
  const warning = toasts.of('warning').join(' | ');
  assert.match(warning, /Rent October/);
  assert.match(warning, /Card fee/);
  assert.match(warning, /already imported/);
  assert.equal(server.saves().length, 1, 'the duplicate lines are sent for the server check, not posted twice');
});
