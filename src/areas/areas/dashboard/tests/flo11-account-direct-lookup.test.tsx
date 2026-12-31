import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ChartOfAccountsView from '../components/ledger/ChartOfAccountsView';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';

const originalFetch = globalThis.fetch;
const originalScroll = Element.prototype.scrollIntoView;
let record: Record<string, unknown> | null;
let failure: boolean;
let reads: string[];
const props = { searchTerm: '', formatCurrency: String, onDrillDown: () => {}, onDeleteAccount: () => {} };
const target = (workspaceId = 'component-workspace') => ({ ...makeChartAccount({ id: 'a1', name: 'Unloaded account', code: '999', isArchived: true }), workspaceId, balanceCents: 123456 });
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('accounts');
  useLedgerStore.setState({ truncatedCollections: { chartAccounts: true } });
  useUIStore.setState({ focusRecord: { type: 'account', id: 'a1' } });
  record = null; failure = false; reads = [];
  Element.prototype.scrollIntoView = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/chartAccounts')) {
      reads.push(url);
      return new Response(JSON.stringify(failure ? { message: 'Offline' } : record ? [{ id: 'a1', data: record }] : []), { status: failure ? 400 : 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; Element.prototype.scrollIntoView = originalScroll; useUIStore.setState({ focusRecord: null }); await getSupabase().auth.dispose(); });

test('an account outside the capped chart is shown separately, without an invented balance or actions', async () => {
  record = target();
  render(<ChartOfAccountsView accounts={[]} {...props} />);
  assert.ok(await screen.findByText(/999 · Unloaded account/));
  assert.equal(document.getElementById('record-account-a1')?.getAttribute('aria-current'), 'true');
  assert.match(document.body.textContent || '', /Balance and account actions are unavailable/);
  assert.equal(screen.queryByText('123456'), null);
  assert.equal(screen.queryByRole('button', { name: /Account options/ }), null);
  assert.equal(screen.queryByText('No accounts yet'), null);
  assert.equal(reads.length, 1);
});

test('foreign direct and stale list records are not revealed', async () => {
  record = target('other-workspace');
  render(<ChartOfAccountsView accounts={[target('other-workspace')]} {...props} />);
  assert.ok(await screen.findByText('That account was not found in these books.'));
  assert.equal(screen.queryByText(/Unloaded account/), null);
});

test('lookup errors can be retried, and switching books removes the direct result immediately', async () => {
  failure = true;
  render(<ChartOfAccountsView accounts={[]} {...props} />);
  assert.ok(await screen.findByText(/The linked account could not be checked/));
  failure = false; record = target();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByText(/999 · Unloaded account/));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByText(/Unloaded account/), null);
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }));
  assert.ok(await screen.findByText('That account was not found in these books.'));
});

test('the lookup waits for the chart and uncapped missing accounts do not trigger a direct read', async () => {
  useDataNeedsStore.setState({ loaded: {} });
  render(<ChartOfAccountsView accounts={[]} {...props} />);
  assert.ok(screen.getByText('Loading the linked account…'));
  assert.equal(reads.length, 0);
  act(() => { useLedgerStore.setState({ truncatedCollections: {} }); markComponentCollectionsLoaded('accounts'); });
  assert.ok(await screen.findByText('That account was not found in these books.'));
  assert.equal(reads.length, 0);
});

test('an identity change invalidates a previously loaded direct result before the new read', async () => {
  record = target();
  render(<ChartOfAccountsView accounts={[]} {...props} />);
  assert.ok(await screen.findByText(/999 · Unloaded account/));
  record = null;
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.setState({ user: { ...user, uid: 'different-user' } }));
  assert.equal(screen.queryByText(/Unloaded account/), null);
  assert.ok(await screen.findByText('That account was not found in these books.'));
});
