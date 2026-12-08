import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ExpenseReceiptChecklistReportView from '../components/reporting/ExpenseReceiptChecklistReportView';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { makeBill } from './fixtures';

const needs = useDataNeedsStore.getState();
const auth = useAuthStore.getState();
afterEach(() => { cleanup(); useDataNeedsStore.setState(needs); useAuthStore.setState(auth); useLedgerStore.setState({ truncatedCollections: {}, bills: [] }); });

function setup() {
  setComponentWorkspace('owner', 'USD');
  useUIStore.setState({ language: 'en' });
  markComponentCollectionsLoaded('bills');
  useLedgerStore.setState({ bills: [makeBill({ id: 'claim', number: 'CLAIM-7', workspaceId: 'component-workspace', date: '2026-06-10', metadata: { expenseClaim: { state: 'submitted', submittedBy: 'u1', submittedAt: '2026-06-10' } } })], truncatedCollections: {} });
}

test('a failed or old-book bill read hides the checklist and offers a retry', () => {
  setup();
  const retried: string[] = [];
  useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, bills: false }, failed: { bills: 'Offline' }, retry: key => { retried.push(key); } }));
  render(<ExpenseReceiptChecklistReportView />);
  assert.ok(screen.getByText(/Couldn't load/));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.deepEqual(retried, ['bills']);
  assert.equal(screen.queryByText('CLAIM-7'), null);
  assert.equal(screen.queryByRole('button', { name: 'Export CSV' }), null);
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'old', failed: {} }));
  assert.ok(screen.getByText('Loading report records…'));
  assert.equal(screen.queryByText('CLAIM-7'), null);
});

test('guest data must be seeded; capped empty preview is not a complete empty report', async () => {
  setup();
  useAuthStore.setState({ user: null, isGuest: true });
  useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, bills: false } }));
  render(<ExpenseReceiptChecklistReportView />);
  assert.ok(screen.getByText('Loading report records…'));
  await act(async () => { useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, bills: true } })); });
  assert.ok(screen.getByRole('button', { name: 'Export CSV' }).hasAttribute('disabled'));
  await act(async () => { useLedgerStore.setState({ bills: [], truncatedCollections: { bills: true } }); });
  assert.ok(screen.getByText(/No expense claims are in the loaded preview/));
  assert.equal(screen.queryByText(/No expense claim is recorded in this period/), null);
});

test('a late attachment index from a previous identity cannot establish missing evidence', async () => {
  setup();
  const { getSupabase } = await import('../lib/db/client');
  const client = getSupabase();
  const originalFrom = client.from;
  const pending: Array<(value: { data: unknown[]; error: null }) => void> = [];
  // Four paged requests per load; resolve the old session only after switching away and back.
  const builder = {
    select() { return this; }, eq() { return this; }, in() { return this; }, order() { return this; },
    range() { return new Promise<{ data: unknown[]; error: null }>(resolve => pending.push(resolve)); },
  };
  client.from = (() => builder) as unknown as typeof client.from;
  try {
    render(<ExpenseReceiptChecklistReportView />);
    assert.equal(pending.length, 4);
    const user = useAuthStore.getState().user!;
    act(() => {
      useAuthStore.setState({ user: { ...user, uid: 'other-user' } });
      useAuthStore.setState({ user });
    });
    assert.equal(pending.length, 8);
    await act(async () => {
      pending.slice(0, 4).forEach(resolve => resolve({ data: [], error: null }));
      await Promise.resolve();
    });
    assert.ok(screen.getByText(/Loading expense claims and linked-file metadata/));
    assert.equal(screen.queryByText(/No receipt URL or linked file/), null);
    await act(async () => {
      pending.slice(4).forEach(resolve => resolve({ data: [], error: null }));
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
    assert.ok(screen.getByRole('button', { name: 'Export CSV' }));
    assert.match(screen.getByRole('table').textContent || '', /No receipt URL or linked file/);
  } finally {
    client.from = originalFrom;
  }
});

test('failed attachment metadata stays not checked and can be retried', async () => {
  setup();
  const { getSupabase } = await import('../lib/db/client');
  const client = getSupabase();
  const originalFrom = client.from;
  let fail = true;
  const builder = {
    select() { return this; }, eq() { return this; }, in() { return this; }, order() { return this; },
    range() { return Promise.resolve(fail ? { data: null, error: { message: 'offline' } } : { data: [], error: null }); },
  };
  client.from = (() => builder) as unknown as typeof client.from;
  try {
    render(<ExpenseReceiptChecklistReportView />);
    const retry = await screen.findByRole('button', { name: 'Retry loading linked-file metadata' });
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    assert.match(screen.getByRole('table').textContent || '', /Not checked.*failed to load/);
    fail = false;
    await act(async () => { fireEvent.click(retry); await new Promise<void>(resolve => setTimeout(resolve, 0)); });
    assert.equal(screen.queryByRole('button', { name: 'Retry loading linked-file metadata' }), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
    assert.match(screen.getByRole('table').textContent || '', /No receipt URL or linked file/);
  } finally { client.from = originalFrom; }
});
