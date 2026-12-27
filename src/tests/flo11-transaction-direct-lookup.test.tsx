import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import TransactionGrid from '../components/ledger/TransactionGrid';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeTransaction } from './fixtures';

const originalFetch = globalThis.fetch;
let record: Record<string, unknown> | null;
let failure: boolean;
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('accounts', 'transactions', 'auditLogs');
  useLedgerStore.setState({ accounts: [], transactions: [], truncatedCollections: { transactions: true } });
  useUIStore.setState({ language: 'en', focusRecord: null, filterCriteria: null });
  record = null; failure = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/rest/v1/transactions')) return new Response(JSON.stringify(failure ? { message: 'Offline' } : record ? [{ id: 'entry', data: record }] : []), { status: failure ? 400 : 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); await getSupabase().auth.dispose(); });
const entry = (workspaceId = 'component-workspace') => makeTransaction({ id: 'entry', workspaceId, description: 'Capped entry', totalAmountCents: 10000,
  lines: [{ accountId: 'cash', amountCents: 10000 }, { accountId: 'sales', amountCents: -10000 }] }) as unknown as Record<string, unknown>;

test('a capped entry opens in the existing read-only transaction dialog, and can be reopened', async () => {
  record = entry();
  render(<TransactionGrid />);
  act(() => useUIStore.getState().openRecord({ type: 'transaction', id: 'entry' }));
  assert.ok(screen.getByRole('dialog', { name: 'Loading transaction' }));
  let dialog = await screen.findByRole('dialog', { name: 'Edit Transaction Details' });
  assert.equal((within(dialog).getByLabelText(/description/i) as HTMLInputElement).value, 'Capped entry');
  assert.equal((within(dialog).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled, true, 'nothing can be saved from here');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  assert.equal(useUIStore.getState().focusRecord, null);
  act(() => useUIStore.getState().openRecord({ type: 'transaction', id: 'entry' }));
  dialog = await screen.findByRole('dialog', { name: 'Edit Transaction Details' });
  assert.ok(dialog);
});

test('foreign entries are refused, including stale rows still in the old list', async () => {
  record = entry('other-workspace');
  act(() => useLedgerStore.setState({ transactions: [entry('other-workspace') as unknown as ReturnType<typeof makeTransaction>] }));
  render(<TransactionGrid />);
  act(() => useUIStore.getState().openRecord({ type: 'transaction', id: 'entry' }));
  assert.ok(await screen.findByRole('dialog', { name: 'Transaction not found' }));
  assert.equal(screen.queryByRole('dialog', { name: 'Edit Transaction Details' }), null);
  assert.equal(screen.queryByText('Capped entry'), null, 'a stale row is not visible behind the dialog');
});

test('a failed lookup can retry, and switching books immediately hides the opened record', async () => {
  failure = true;
  render(<TransactionGrid />);
  act(() => useUIStore.getState().openRecord({ type: 'transaction', id: 'entry' }));
  const dialog = await screen.findByRole('dialog', { name: 'Transaction unavailable' });
  failure = false; record = entry();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByRole('dialog', { name: 'Edit Transaction Details' }));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByRole('dialog', { name: 'Edit Transaction Details' }), null);
  assert.ok(screen.getByRole('dialog', { name: 'Loading transaction' }));
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }));
  assert.ok(await screen.findByRole('dialog', { name: 'Transaction not found' }));
});

test('a failed background refresh and retry retain the editor draft, but a workspace change hides it', async () => {
  setComponentWorkspace('accountant', 'USD');
  record = entry();
  render(<TransactionGrid />);
  act(() => useUIStore.getState().openRecord({ type: 'transaction', id: 'entry' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit Transaction Details' });
  const description = within(dialog).getByLabelText(/description/i) as HTMLInputElement;
  fireEvent.change(description, { target: { value: 'Unsaved edit' } });
  failure = true;
  act(() => window.dispatchEvent(new window.Event('online')));
  assert.ok(await screen.findByText(/Could not refresh this entry/));
  assert.equal((within(screen.getByRole('dialog', { name: 'Edit Transaction Details' })).getByLabelText(/description/i) as HTMLInputElement).value, 'Unsaved edit');
  failure = false;
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit Transaction Details' })).getByRole('button', { name: 'Try again to refresh the entry' }));
  assert.equal((within(screen.getByRole('dialog', { name: 'Edit Transaction Details' })).getByLabelText(/description/i) as HTMLInputElement).value, 'Unsaved edit');
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByRole('dialog', { name: 'Edit Transaction Details' }), null);
});
