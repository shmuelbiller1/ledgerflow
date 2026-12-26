/**
 * Stage 8 regression suite: the dashboard Refresh action is one atomic snapshot.
 *
 * The four summary cards and every widget read the same effective data (the last successful
 * refresh snapshot, or the live store when a live update arrives). These tests use a fake
 * Supabase table reader behind getDocs and assert rendered figures through the real component:
 * success, failure, partial failure, concurrent clicks, a live update during a refresh,
 * workspace switching, reporting-period changes, historical opening balances, incomplete data,
 * and a live update after a refresh.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DashboardWidgets from '../components/dashboard/DashboardWidgets';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useScenarioStore } from '../lib/scenarioStore';
import { getSupabase } from '../lib/db/client';
import { formatCurrency } from '../lib/utils';
import type { ChartAccount, Customer, Transaction } from '../types';
import { DASHBOARD_WIDGETS } from '../lib/dashboardOverview';
import { openingDayFingerprint } from '../lib/serverBalances';

const WS = 'component-workspace';
type Row = { id: string; data: Record<string, unknown> };
type Tables = Record<string, Row[]>;
const EMPTY_TABLES = (): Tables => ({ chartAccounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], scenarios: [] });

const cash = (ws = WS): ChartAccount => ({
  id: `${ws}-cash`, workspaceId: ws, uid: 'test-user', code: '1000', name: 'Operating bank', type: 'asset',
  category: 'Cash', systemRole: 'cash', balanceCents: 0,
} as unknown as ChartAccount);
const sales = (ws = WS): ChartAccount => ({
  id: `${ws}-sales`, workspaceId: ws, uid: 'test-user', code: '4000', name: 'Sales', type: 'income',
  category: 'Revenue', balanceCents: 0,
} as ChartAccount);
const accountRow = (account: ChartAccount): Row => ({ id: account.id, data: account as unknown as Record<string, unknown> });
const entry = (id: string, date: string, cents: number, ws = WS): Transaction => ({
  id: `${ws}-${id}`, workspaceId: ws, uid: 'test-user', date, description: id, totalAmountCents: cents,
  currency: 'USD', status: 'completed', type: 'journal',
  lines: [{ accountId: `${ws}-cash`, amountCents: cents }, { accountId: `${ws}-sales`, amountCents: -cents }],
} as Transaction);
const entryRow = (tx: Transaction): Row => ({ id: tx.id, data: tx as unknown as Record<string, unknown> });

let db: Tables = EMPTY_TABLES();
let dbFailures: Record<string, Error> = {};
let deferred = false;
let releases: Array<() => void> = [];
let rangeCalls: Record<string, number> = {};
let restoreFrom: (() => void) | null = null;
const realFetch = globalThis.fetch;

function installFakeDb() {
  const supabase = getSupabase() as unknown as { from: (table: string) => unknown };
  const original = supabase.from;
  supabase.from = ((table: string) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      not: () => builder,
      order: () => builder,
      range: async (from: number, to: number) => {
        rangeCalls[table] = (rangeCalls[table] || 0) + 1;
        if (deferred) await new Promise<void>(resolve => releases.push(resolve));
        const failure = dbFailures[table];
        if (failure) throw failure;
        return { data: (db[table] || []).slice(from, to + 1), error: null };
      },
    };
    return builder;
  }) as typeof supabase.from;
  restoreFrom = () => { supabase.from = original; };
}

function releaseAll() {
  const waiting = releases.splice(0);
  for (const release of waiting) release();
}

function setLive(accounts: ChartAccount[], transactions: Transaction[]) {
  useLedgerStore.setState({ accounts, transactions, invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: {}, serverOpening: null });
}

function setPeriod(start: string, end: string) {
  fireEvent.change(screen.getByLabelText(/dashboard date range/i), { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('Dashboard from'), { target: { value: start } });
  fireEvent.change(screen.getByLabelText('Dashboard to'), { target: { value: end } });
}

const summary = (report: string) => document.getElementById(`dashboard-summary-${report}`)?.textContent || '';
const cashCard = () => within(screen.getByRole('article', { name: 'Cash' }));
const cashWidgetValue = () => cashCard().getByRole('link').textContent || '';
const profitCard = () => within(screen.getByRole('article', { name: 'Profit' }));
async function refresh() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh dashboard' })); });
}

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors', 'scenarios');
  localStorage.clear();
  db = EMPTY_TABLES();
  dbFailures = {};
  deferred = false;
  releases = [];
  rangeCalls = {};
  useScenarioStore.setState({ scenarios: [], activeScenarioId: null });
  useDataNeedsStore.setState({ failed: {} });
  globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  installFakeDb();
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  restoreFrom?.();
  restoreFrom = null;
  await getSupabase().auth.dispose();
});

test('successful refresh shows one consistent figure in the summary card and the widget', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');
  assert.equal(summary('balance-sheet'), formatCurrency(10000, 'USD'));
  assert.ok(cashWidgetValue().includes(formatCurrency(10000, 'USD')));
  assert.equal(summary('pnl'), formatCurrency(10000, 'USD'));
  assert.ok(profitCard().getByRole('link').textContent?.includes(formatCurrency(10000, 'USD')));

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(25000, 'USD')), 'summary and Cash widget use the same refreshed data');
  assert.equal(summary('pnl'), formatCurrency(25000, 'USD'));
  assert.ok(profitCard().getByRole('link').textContent?.includes(formatCurrency(25000, 'USD')));
  const about = cashCard().getByRole('button', { name: 'About Cash' });
  fireEvent.focus(about);
  assert.match(cashCard().getByRole('tooltip').textContent || '', /Refreshed at/);
  assert.equal(screen.queryByTestId('dashboard-refresh-error'), null);
});

test('failed refresh keeps the last consistent figures and explains the failure', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  dbFailures.transactions = new Error('network down');
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.ok(screen.getByTestId('dashboard-refresh-error')));
  assert.match(screen.getByTestId('dashboard-refresh-error').textContent || '', /transactions: network down/);
  assert.equal(summary('balance-sheet'), formatCurrency(10000, 'USD'), 'a failure does not replace live figures with zero or a mix');
  assert.ok(cashWidgetValue().includes(formatCurrency(10000, 'USD')));
  assert.equal((screen.getByRole('button', { name: 'Refresh dashboard' }) as HTMLButtonElement).disabled, false);
});

test('partial refresh is atomic: one failed collection applies none of the other refreshed data', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  dbFailures.bills = new Error('bills unavailable');
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.ok(screen.getByTestId('dashboard-refresh-error')));
  assert.match(screen.getByTestId('dashboard-refresh-error').textContent || '', /bills: bills unavailable/);
  assert.equal(summary('balance-sheet'), formatCurrency(10000, 'USD'), 'the successful transactions read is not shown beside old bills');
  assert.ok(cashWidgetValue().includes(formatCurrency(10000, 'USD')));

  delete dbFailures.bills;
  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  assert.equal(screen.queryByTestId('dashboard-refresh-error'), null);
});

test('concurrent Refresh activation runs one request set and a live update during the read wins', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  deferred = true;
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  const button = screen.getByRole('button', { name: 'Refresh dashboard' }) as HTMLButtonElement;
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  assert.equal(button.disabled, true, 'the button refuses a second refresh while one is running');
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(rangeCalls.transactions, 1, 'a double click reads each collection once');
  assert.equal(rangeCalls.chartAccounts, 1);

  // The live listener delivers newer rows while the one-shot read is still in flight.
  await act(async () => { useLedgerStore.setState({ transactions: [entry('newer-live', '2026-09-11', 30000)] }); });
  await act(async () => { releaseAll(); });
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(30000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(30000, 'USD')), 'the older async response does not overwrite newer live data');
  assert.notEqual(summary('balance-sheet'), formatCurrency(25000, 'USD'));
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Refresh dashboard' }) as HTMLButtonElement).disabled, false));
});

test('workspace switch discards an in-flight refresh from the previous workspace', async () => {
  const ws = setComponentWorkspace('owner', 'USD');
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  deferred = true;
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh dashboard' })); });
  assert.equal(rangeCalls.transactions, 1);
  await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'other-workspace', workspaces: [{ ...ws, id: 'other-workspace' }] }); });
  await act(async () => { releaseAll(); });
  await waitFor(() => assert.ok(screen.getByRole('article', { name: 'Cash' })));
  assert.equal(screen.queryByText(formatCurrency(25000, 'USD')), null, 'the old workspace refresh must not populate the new workspace');
  assert.equal(screen.queryByText(/Refreshed at/), null);
});

test('changing the reporting period recomputes summary and widgets from the same snapshot', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('sep', '2026-09-10', 25000)), entryRow(entry('oct', '2026-10-05', 40000))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(25000, 'USD')));

  fireEvent.change(screen.getByLabelText('Dashboard to'), { target: { value: '2026-10-31' } });
  assert.equal(summary('balance-sheet'), formatCurrency(65000, 'USD'));
  assert.ok(cashWidgetValue().includes(formatCurrency(65000, 'USD')), 'the widget follows the new period as well');
  assert.equal(summary('pnl'), formatCurrency(65000, 'USD'));
  assert.ok(profitCard().getByRole('link').textContent?.includes(formatCurrency(65000, 'USD')));
});

test('refreshed data keeps the server opening balances and reports their cut-off', async () => {
  // Oldest loaded day 2026-09-16; the server holds everything through it. Loaded after it: 2026-09-20 +500.
  const loaded = [entry('cutoff-day', '2026-09-16', 1000), entry('later', '2026-09-20', 500)];
  setLive([cash(), sales()], loaded);
  useLedgerStore.setState({ serverOpening: { workspaceId: WS, asOf: '2026-09-16', accounts: { [`${WS}-cash`]: 500000, [`${WS}-sales`]: -500000 } } });
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = loaded.map(entryRow);
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(500500, 'USD')));

  await refresh();
  await waitFor(() => assert.match(cashCard().getByRole('button', { name: 'About Cash' }).getAttribute('aria-label') || '', /Cash/));
  await waitFor(() => assert.ok(cashWidgetValue().includes(formatCurrency(500500, 'USD')), 'the refreshed widget keeps the opening balance'));
  assert.equal(summary('balance-sheet'), formatCurrency(500500, 'USD'), 'summary and widget include the same opening balance');
  assert.match(screen.getByTestId('dashboard-balances-source').textContent || '', /through Sep 16, 2026 as summed by the server/);
  assert.equal(screen.queryByTestId('dashboard-refresh-error'), null);
});

test('incomplete refreshed data is disclosed and the summary does not show a misleading total', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  // accounts cap is 2,000: a full page of accounts marks the refreshed collection capped.
  const manyAccounts: Row[] = [accountRow(cash()), accountRow(sales())];
  for (let i = 0; i < 1998; i++) {
    manyAccounts.push({ id: `acc-${i}`, data: { id: `acc-${i}`, workspaceId: WS, uid: 'test-user', code: `9${i}`, name: `Suspense ${i}`, type: 'asset', category: 'Other', balanceCents: 0 } });
  }
  db.chartAccounts = manyAccounts;
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.match(screen.getAllByRole('alert').map(node => node.textContent).join(' ') || '', /Incomplete data: accounts/));
  assert.ok(cashCard().getByText('Partial history: accounts'));
  assert.equal(summary('balance-sheet'), 'Unavailable');
  assert.equal(summary('pnl'), 'Unavailable');
});

test('a later live update invalidates the refresh snapshot so widgets never stay stale', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));

  await act(async () => { useLedgerStore.setState({ transactions: [entry('after-live', '2026-09-13', 31000)] }); });
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(31000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(31000, 'USD')));
  const about = cashCard().getByRole('button', { name: 'About Cash' });
  fireEvent.blur(about); fireEvent.focus(about);
  assert.match(cashCard().getByRole('tooltip').textContent || '', /Live data; update time not tracked/);
});

test('an unrelated live collection update keeps the fresh refreshed figures', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  await act(async () => {
    useLedgerStore.setState({ customers: [{ id: 'new-customer', workspaceId: WS, name: 'New customer' } as unknown as Customer] });
  });
  assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD'), 'the refreshed Cash figure does not revert for a customer update');
  assert.ok(cashWidgetValue().includes(formatCurrency(25000, 'USD')), 'the refreshed Cash widget stays fresh');
  assert.equal(summary('pnl'), formatCurrency(25000, 'USD'));
});

test('a changed historical entry on the same cut-off day rejects the stale opening balance', async () => {
  const loaded = [entry('cutoff-day', '2026-09-16', 1000), entry('later', '2026-09-20', 500)];
  setLive([cash(), sales()], loaded);
  useLedgerStore.setState({
    serverOpening: {
      workspaceId: WS, asOf: '2026-09-16', accounts: { [`${WS}-cash`]: 500000, [`${WS}-sales`]: -500000 },
      dayFingerprint: openingDayFingerprint(loaded, '2026-09-16'),
    },
  });
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('cutoff-day', '2026-09-16', 3000)), entryRow(entry('later', '2026-09-20', 500))];
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(500500, 'USD')));

  await refresh();
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /do not match the cut-off the server summed/));
  assert.equal(summary('balance-sheet'), formatCurrency(3500, 'USD'), 'the stale opening is not added to the edited cut-off-day entry');
  assert.ok(cashWidgetValue().includes(formatCurrency(3500, 'USD')));
  assert.equal(screen.queryByText(formatCurrency(500500, 'USD')), null);
});

test('a successful refresh recovers the summary while the original collections still show loading', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  useDataNeedsStore.setState({ loaded: {} });
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');
  assert.equal(summary('balance-sheet'), 'Loading…');

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(25000, 'USD')), 'the refreshed widget is shown even while the original load is pending');
  assert.equal(summary('pnl'), formatCurrency(25000, 'USD'));
});

test('Refresh stays available when every customizable widget is hidden and refreshes the summary figures', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('fresh', '2026-09-12', 25000))];
  const uid = useAuthStore.getState().user?.uid || 'guest';
  localStorage.setItem(`lf_dashboard_layout_v1:${uid}:${WS}`, JSON.stringify({ order: [...DASHBOARD_WIDGETS], hidden: [...DASHBOARD_WIDGETS] }));
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');
  const button = screen.getByRole('button', { name: 'Refresh dashboard' }) as HTMLButtonElement;
  assert.equal(button.disabled, false, 'the summary cards can still be refreshed with no widgets shown');
  assert.match(screen.getByText(/All widgets are hidden/).textContent || '', /All widgets are hidden/);

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(25000, 'USD')));
  assert.equal(summary('pnl'), formatCurrency(25000, 'USD'));
  assert.equal(rangeCalls.transactions, 1);
});

test('refresh uses one serializable server snapshot instead of separate collection reads', async () => {
  setLive([cash(), sales()], [entry('live', '2026-09-10', 10000)]);
  db.chartAccounts = [accountRow(cash()), accountRow(sales())];
  db.transactions = [entryRow(entry('client-stale', '2026-09-12', 15000))];
  let serverSnapshotCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/v1/balances/dashboard-snapshot')) {
      serverSnapshotCalls++;
      return new Response(JSON.stringify({
        status: 'success',
        values: {
          accounts: [cash(), sales()],
          transactions: [entry('server-consistent', '2026-09-12', 40000)],
          invoices: [], bills: [], customers: [], vendors: [], scenarios: [],
        },
        truncated: [],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ banks: [] }), { status: 200 });
  }) as typeof fetch;
  render(<DashboardWidgets />);
  setPeriod('2026-09-01', '2026-09-30');

  await refresh();
  await waitFor(() => assert.equal(summary('balance-sheet'), formatCurrency(40000, 'USD')));
  assert.ok(cashWidgetValue().includes(formatCurrency(40000, 'USD')));
  assert.equal(serverSnapshotCalls, 1);
  assert.equal(rangeCalls.transactions, undefined, 'the client does not issue separate collection reads when the server snapshot succeeds');
});
