import './helpers/dom';
import { expectedMoney } from './helpers/currencyExpectations';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import DashboardWidgets from '../components/dashboard/DashboardWidgets';
import { readBankStatuses } from '../areas/banking/domain/bankFeedStatus';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });
test('dashboard layout persists by user/workspace, resets, and hides misleading values for invalid dates', async () => {
  const workspace = setComponentWorkspace();
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: { transactions: true } });
  localStorage.clear(); globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  const view = render(<DashboardWidgets />);
  assert.match(screen.getByRole('alert').textContent || '', /Incomplete data: transactions/);
  assert.equal((screen.getByRole('button', { name: 'Move Net worth up' }) as HTMLButtonElement).disabled, true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Revenue' }));
  assert.equal(screen.queryByRole('article', { name: 'Revenue' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Move You owe up' }));
  view.unmount(); render(<DashboardWidgets />);
  assert.equal(screen.queryByRole('article', { name: 'Revenue' }), null);
  assert.deepEqual(screen.getAllByRole('article').slice(0, 4).map(article => article.getAttribute('aria-label')), ['Cash', 'Profit', 'You owe', 'Owed to you']);
  fireEvent.change(screen.getByLabelText(/dashboard date range/i), { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('Dashboard from'), { target: { value: '2024-03-02' } }); fireEvent.change(screen.getByLabelText('Dashboard to'), { target: { value: '2024-03-01' } });
  assert.match(screen.getAllByRole('alert')[0].textContent || '', /valid dates/); assert.equal(screen.queryAllByRole('article').length, 0);
  await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [{ ...workspace, id: 'other' }] }); });
  assert.ok(screen.getByRole('article', { name: 'Revenue' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Revenue' })); fireEvent.click(screen.getByRole('button', { name: 'Reset layout' })); assert.ok(screen.getByRole('article', { name: 'Revenue' }));
});
test('bank status exposes expired login without treating an unknown timestamp as a successful sync', async () => {
  setComponentWorkspace('viewer'); markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [{ id: 'bank', institutionName: 'בנק Bank', status: 'login_required' }] }), { status: 200 })) as typeof fetch;
  render(<DashboardWidgets />);
  const feed = within(screen.getByRole('article', { name: 'Bank feed health' }));
  await waitFor(() => assert.ok(feed.getByText('Login expired')));
  assert.match(feed.getByText(/Last successful sync/).textContent || '', /not provided/); assert.equal(feed.queryByRole('button', { name: 'Reconnect' }), null);
  assert.throws(() => readBankStatuses({}), /did not return/); assert.throws(() => readBankStatuses({ banks: [{ id: 1 }] }), /Invalid/);
});
test('a late bank status response cannot populate another workspace', async () => {
  const workspace = setComponentWorkspace(); markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  let release!: (response: Response) => void;
  const requests: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    requests.push(String(url));
    if (requests.length === 1) return await new Promise<Response>(resolve => { release = resolve; });
    return new Response(JSON.stringify({ banks: [] }), { status: 200 });
  }) as typeof fetch;
  render(<DashboardWidgets />);
  await waitFor(() => assert.equal(requests.length, 1));
  await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'new-workspace', workspaces: [{ ...workspace, id: 'new-workspace' }] }); });
  await waitFor(() => assert.ok(screen.getByText('No connected banks.')));
  await act(async () => { release(new Response(JSON.stringify({ banks: [{ id: 'old-bank', institutionName: 'Old private bank', status: 'active' }] }), { status: 200 })); });
  assert.equal(screen.queryByText('Old private bank'), null);
  assert.match(requests[0], /workspaceId=component-workspace/); assert.match(requests[1], /workspaceId=new-workspace/);
});
test('BC-02: someone who has not arranged their own starts from their role\'s layout; an owner gives a role theirs', async () => {
  const { roleDashboardProblem, startingLayout } = await import('../lib/dashboardOverview');
  assert.equal(roleDashboardProblem('bookkeeper', { order: ['cash'], hidden: [] }), null);
  assert.equal(roleDashboardProblem('bookkeeper', null), null);
  assert.match(String(roleDashboardProblem('boss', null)), /roles/);
  assert.match(String(roleDashboardProblem('viewer', { order: ['nope'], hidden: [] })), /does not exist/);
  assert.equal(startingLayout({ order: ['recent'], hidden: [] }, { viewer: { order: ['cash'], hidden: [] } }, 'viewer').order[0], 'recent', 'their own wins');
  assert.equal(startingLayout(null, { viewer: { order: ['cash'], hidden: [] } }, 'viewer').order[0], 'cash');
  assert.equal(startingLayout(null, {}, 'viewer').order[0], 'cash', 'D-85: cash is the first card');

  const viewer = setComponentWorkspace('viewer');
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: {} });
  useAuthStore.setState({ workspaces: [{ ...viewer, roleDashboards: { viewer: { order: ['cash'], hidden: ['revenue'] } } }] });
  localStorage.clear(); globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  render(<DashboardWidgets />);
  assert.equal(screen.getAllByRole('article')[0].getAttribute('aria-label'), 'Cash');
  assert.equal(screen.queryByRole('article', { name: 'Revenue' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Give them this layout' }), null, 'only owners give layouts');
  cleanup();

  const owner = setComponentWorkspace('owner');
  localStorage.clear();
  const sent: unknown[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/role-dashboards')) { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ status: 'success', roleDashboards: { accountant: { order: [], hidden: ['revenue'] } } }), { status: 200 }); }
    return new Response(JSON.stringify({ banks: [] }), { status: 200 });
  }) as typeof fetch;
  render(<DashboardWidgets />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Revenue' }));
  fireEvent.change(screen.getByLabelText('Starting dashboard for'), { target: { value: 'accountant' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give them this layout' })); });
  assert.equal((sent[0] as { role: string }).role, 'accountant');
  assert.deepEqual((sent[0] as { layout: { hidden: string[] } }).layout.hidden, ['revenue']);
  await waitFor(() => assert.ok(screen.getByText(/accountants who have not arranged their own start from this layout/)));
  assert.ok(useAuthStore.getState().workspaces.find(w => w.id === owner.id)?.roleDashboards?.accountant);
});

test('Step 4: the primary rows put Cash beside Profit, Owed to you beside You owe, and bank accounts beside bills and recent activity', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: {} });
  localStorage.clear();
  globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  render(<DashboardWidgets />);
  assert.deepEqual(
    screen.getAllByRole('article').slice(0, 4).map(article => article.getAttribute('aria-label')),
    ['Cash', 'Profit', 'Owed to you', 'You owe'],
    'the first two rows pair the numbers a shop owner asks for',
  );
  const more = screen.getByText('More', { exact: true }).closest('details') as HTMLDetailsElement;
  assert.equal(more.open, false);
  fireEvent.click(screen.getByText('More', { exact: true }));
  assert.equal(more.open, true);
  assert.ok(screen.getByRole('article', { name: 'Net worth' }));
  // the money itself is unchanged: the same figure the balance sheet reports
  const cash = screen.getByRole('article', { name: 'Cash' });
  assert.ok(cash.textContent?.includes(expectedMoney(0)) || cash.textContent?.includes('0.00'));
});

test('Step 5: Customize widgets carries the Edit details action and dispatches its event', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: {} });
  localStorage.clear();
  globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  render(<DashboardWidgets />);
  let requested = 0;
  const listener = () => { requested += 1; };
  window.addEventListener('ledgerflow:edit-details', listener);
  fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
  window.removeEventListener('ledgerflow:edit-details', listener);
  assert.equal(requested, 1);
  assert.equal(screen.queryByRole('button', { name: 'Edit record details' }), null);
});

test('More section remembers its open state per user and workspace', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], truncatedCollections: {} });
  localStorage.clear();
  globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [] }), { status: 200 })) as typeof fetch;
  const view = render(<DashboardWidgets />);
  fireEvent.click(screen.getByText('More', { exact: true }));
  assert.equal((screen.getByText('More', { exact: true }).closest('details') as HTMLDetailsElement).open, true);
  view.unmount();
  render(<DashboardWidgets />);
  assert.equal((screen.getByText('More', { exact: true }).closest('details') as HTMLDetailsElement).open, true);
});
