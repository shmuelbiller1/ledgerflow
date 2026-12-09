import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import RecurringTransactionsView from '../components/ledger/RecurringTransactionsView';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { RecurringTransaction } from '../types';

const oldFetch = globalThis.fetch;
let record: Record<string, unknown> | null;
let failure: boolean;
const oldScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('recurring');
  useLedgerStore.setState({ recurring: [], truncatedCollections: { recurring: true } });
  useUIStore.setState({ language: 'en', focusRecord: null });
  record = null; failure = false;
  Element.prototype.scrollIntoView = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/rest/v1/recurring')) return new Response(JSON.stringify(failure ? { message: 'Offline' } : record ? [{ id: 'r1', data: record }] : []), { status: failure ? 400 : 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = oldFetch; Element.prototype.scrollIntoView = oldScroll; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); await getSupabase().auth.dispose(); });
const rule = (workspaceId = 'component-workspace') => ({ id: 'r1', workspaceId, description: 'Monthly rent', payee: 'Landlord', type: 'bill', frequency: 'monthly', nextOccurrence: '2026-11-01', isActive: true, amountCents: 120000 }) as unknown as Record<string, unknown>;

test('a capped linked schedule is revealed without including an incomplete list in totals', async () => {
  record = rule();
  act(() => useUIStore.getState().openRecord({ type: 'recurring', id: 'r1' }));
  render(<RecurringTransactionsView />);
  assert.ok(await screen.findByText('Monthly rent'));
  assert.equal(document.getElementById('record-recurring-r1')?.getAttribute('aria-current'), 'true');
  assert.match(document.body.textContent || '', /summary is unavailable/);
  assert.equal(screen.queryByText('Monthly Volume'), null);
});

test('a foreign schedule is never shown from a stale list or the direct read', async () => {
  record = rule('other-workspace');
  act(() => { useLedgerStore.setState({ recurring: [rule('other-workspace') as unknown as RecurringTransaction] }); useUIStore.getState().openRecord({ type: 'recurring', id: 'r1' }); });
  render(<RecurringTransactionsView />);
  assert.ok(await screen.findByText('That schedule was not found in these books.'));
  assert.equal(screen.queryByText('Monthly rent'), null);
});

test('lookup failure is retryable and a workspace switch removes the row', async () => {
  failure = true;
  act(() => useUIStore.getState().openRecord({ type: 'recurring', id: 'r1' }));
  render(<RecurringTransactionsView />);
  assert.ok(await screen.findByText(/The linked schedule could not be checked/));
  failure = false; record = rule();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByText('Monthly rent'));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByText('Monthly rent'), null);
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }));
  assert.ok(await screen.findByText('That schedule was not found in these books.'));
});
