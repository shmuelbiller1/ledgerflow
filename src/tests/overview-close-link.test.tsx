/**
 * Step 21: Month-End Close is on the Overview in the normal monthly path. When the newest ended
 * month is still open to close, the Overview shows a reminder that names the month and a button
 * that opens Month-End Close. It is gone once that month is hard closed.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Dashboard from '../components/Dashboard';
import CloseMonthCard from '../areas/accounting/ui/CloseMonthCard';
import { closeMonthPrompt } from '../areas/accounting/domain/closeMonthPrompt';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('step 21: an open newest ended month is prompted, a hard-closed one is not', () => {
  assert.deepEqual(closeMonthPrompt('2026-11-15', { lockDate: '2026-09-30' }), { month: '2026-10', state: 'open' });
  assert.deepEqual(closeMonthPrompt('2026-12-01', { lockDate: '2026-10-31' }), { month: '2026-11', state: 'open' });
  assert.deepEqual(closeMonthPrompt('2026-01-05', { lockDate: '2025-11-30' }), { month: '2025-12', state: 'open' });
  assert.deepEqual(closeMonthPrompt('2026-12-01', { softLockDate: '2026-11-30' }), { month: '2026-11', state: 'soft' });
  assert.equal(closeMonthPrompt('2026-12-01', { lockDate: '2026-11-30' }), null);
  assert.equal(closeMonthPrompt('2026-12-01', null), null);
});

test('step 21: the Overview shows Month-End Close when a month ended and opens it', async () => {
  stubFetch(404);
  const ws = setComponentWorkspace('owner');
  useAuthStore.setState({
    workspaces: [{ ...ws, setupCompletedAt: '2026-01-01T00:00:00Z', lockDate: '2020-01-31' }],
  });
  markComponentCollectionsLoaded('accounts', 'transactions', 'invoices', 'bills', 'bankLines', 'customers', 'vendors', 'payments', 'inventory', 'recurring', 'payRuns', 'creditNotes', 'vendorCredits');
  useLedgerStore.setState({
    accounts: [], transactions: [], invoices: [], bills: [], bankLines: [], customers: [], vendors: [], payments: [], inventory: [], recurring: [], payRuns: [], creditNotes: [], vendorCredits: [],
  });
  useDataNeedsStore.setState({ loadedWorkspaceId: ws.id, loaded: { accounts: true, transactions: true }, failed: {} });
  render(<Dashboard />);
  const open = await screen.findByRole('button', { name: 'Open Month-End Close' });
  assert.ok(screen.getByRole('heading', { name: /^Close / }), 'the reminder names the month to close');
  await act(async () => { fireEvent.click(open); });
  assert.equal(useUIStore.getState().activeTab, 'month-end-close');
});

test('step 21: no reminder when the newest ended month is already hard closed', () => {
  const ws = setComponentWorkspace('owner');
  useAuthStore.setState({ workspaces: [{ ...ws, lockDate: '2099-12-31' }] });
  render(<CloseMonthCard />);
  assert.equal(screen.queryByRole('button', { name: 'Open Month-End Close' }), null);
});
