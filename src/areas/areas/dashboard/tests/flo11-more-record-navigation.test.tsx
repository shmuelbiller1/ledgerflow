import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ChartOfAccountsView from '../components/ledger/ChartOfAccountsView';
import RecurringTransactionsView from '../components/ledger/RecurringTransactionsView';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { RecurringTransaction } from '../types';
import { TanStackDataGrid } from '../components/ui/TanStackDataGrid';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';

beforeEach(() => { setComponentWorkspace(); markComponentCollectionsLoaded('accounts'); useLedgerStore.setState({ truncatedCollections: {} }); useUIStore.setState({ focusRecord: null }); });
afterEach(() => { cleanup(); useUIStore.setState({ focusRecord: null }); });

test('account link reveals an archived grandchild inside collapsed groups and highlights it without writing', async () => {
  const accounts = [
    makeChartAccount({ workspaceId: 'component-workspace', id: 'a', name: 'Root', code: '100', type: 'asset' }),
    makeChartAccount({ workspaceId: 'component-workspace', id: 'b', name: 'Group', code: '110', type: 'asset', parentId: 'a' }),
    makeChartAccount({ workspaceId: 'component-workspace', id: 'c', name: 'Archived child', code: '111', type: 'asset', parentId: 'b', isArchived: true }),
  ];
  const old = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  try {
    useUIStore.setState({ focusRecord: { type: 'account', id: 'c' } });
    render(<ChartOfAccountsView accounts={accounts} searchTerm="" formatCurrency={String} onDrillDown={() => {}} onDeleteAccount={() => {}} />);
    await waitFor(() => assert.equal(document.getElementById('record-account-c')?.getAttribute('aria-current'), 'true'));
    assert.ok(screen.getByText('Archived child'));
    assert.ok(screen.getByRole('button', { name: 'Hide archived accounts' }));
  } finally { Element.prototype.scrollIntoView = old; }
});

test('grid reveals a later page once data loads, without trapping subsequent navigation', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}` }));
  const columns = [{ id: 'name', header: 'Name', accessorFn: (row: typeof rows[number]) => row.name }];
  const view = render(<TanStackDataGrid caption="Items" data={[]} columns={columns} pageSize={50} focusRowId="i105" />);
  view.rerender(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={50} focusRowId="i105" />);
  await waitFor(() => assert.ok(screen.getByText('Item 105')));
  assert.equal(screen.getByText('Item 105').closest('[data-grid-row]')?.getAttribute('data-grid-active-row'), 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  assert.ok(screen.getByText('Item 55'));
  assert.equal(screen.queryByText('Item 105'), null);
  await act(async () => {});
});

test('a focused record outside a virtual window is rendered without disabling virtualization', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}` }));
  const columns = [{ id: 'name', header: 'Name', accessorFn: (row: typeof rows[number]) => row.name }];
  const view = render(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={1000} />);
  const region = screen.getByRole('region', { name: 'Items' });
  Object.defineProperty(region, 'clientHeight', { value: 560, configurable: true });
  Object.defineProperty(region, 'scrollHeight', { value: 44000, configurable: true });
  act(() => { region.dispatchEvent(new window.Event('scroll')); });
  await waitFor(() => assert.equal(screen.queryByText('Item 900'), null));
  view.rerender(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={1000} focusRowId="i900" />);
  await waitFor(() => assert.ok(screen.getByText('Item 900')));
  assert.equal(screen.getByText('Item 900').closest('[data-grid-row]')?.getAttribute('data-grid-active-row'), 'true');
  assert.ok(view.container.querySelectorAll('[data-grid-row]').length < 120);
});

test('a missing focus target does not redirect the page, and a later return to the original target can reveal it again', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}` }));
  const columns = [{ id: 'name', header: 'Name', accessorFn: (row: typeof rows[number]) => row.name }];
  const view = render(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={50} focusRowId="i105" />);
  await waitFor(() => assert.ok(screen.getByText('Item 105')));
  view.rerender(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={50} focusRowId="missing" />);
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  assert.ok(screen.getByText('Item 55'));
  view.rerender(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={50} focusRowId="i105" />);
  await waitFor(() => assert.ok(screen.getByText('Item 105')));
});


test('recurring link clears a prior search and highlights the requested schedule', async () => {
  markComponentCollectionsLoaded('recurring');
  const schedule = { id: 'r1', workspaceId: 'component-workspace', description: 'Office rent', payee: 'Landlord', type: 'bill', frequency: 'monthly', nextOccurrence: '2026-11-01', isActive: true, amountCents: 120000 } as unknown as RecurringTransaction;
  useLedgerStore.setState({ recurring: [schedule] });
  const old = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  try {
    render(<RecurringTransactionsView />);
    const search = screen.getByPlaceholderText(/search/i);
    fireEvent.change(search, { target: { value: 'nothing' } });
    assert.equal(document.getElementById('record-recurring-r1'), null);
    act(() => useUIStore.setState({ focusRecord: { type: 'recurring', id: 'r1' } }));
    await waitFor(() => assert.equal(document.getElementById('record-recurring-r1')?.getAttribute('aria-current'), 'true'));
    assert.equal((search as HTMLInputElement).value, '');
  } finally { Element.prototype.scrollIntoView = old; }
});

test('a focused later-page item is revealed in the phone card layout', async () => {
  const oldWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  try {
    const rows = Array.from({ length: 70 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}` }));
    const columns = [{ id: 'name', header: 'Name', accessorFn: (row: typeof rows[number]) => row.name }];
    render(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={50} focusRowId="i60" getRowProps={row => ({ id: `record-item-${row.id}` })} />);
    await waitFor(() => assert.ok(screen.getByText('Item 60')));
    const card = document.getElementById('record-item-i60');
    assert.equal(card?.getAttribute('role'), 'listitem');
    assert.equal(card?.getAttribute('data-grid-active-row'), 'true');
  } finally { Object.defineProperty(window, 'innerWidth', { value: oldWidth, configurable: true }); }
});

test('account reveal does not undo a later manual collapse when balances refresh', async () => {
  const accounts = [makeChartAccount({ workspaceId: 'component-workspace', id: 'parent', name: 'Parent', code: '100' }), makeChartAccount({ workspaceId: 'component-workspace', id: 'child', name: 'Child', code: '110', parentId: 'parent' })];
  useUIStore.setState({ focusRecord: { type: 'account', id: 'child' } });
  const view = render(<ChartOfAccountsView accounts={accounts} searchTerm="" formatCurrency={String} onDrillDown={() => {}} onDeleteAccount={() => {}} />);
  await waitFor(() => assert.ok(screen.getByText('Child')));
  fireEvent.click(screen.getByRole('button', { name: /Hide the accounts inside Parent/i }));
  assert.equal(screen.queryByText('Child'), null);
  view.rerender(<ChartOfAccountsView accounts={accounts.map(a => ({ ...a, balanceCents: 1 }))} searchTerm="" formatCurrency={String} onDrillDown={() => {}} onDeleteAccount={() => {}} />);
  await act(async () => {});
  assert.equal(screen.queryByText('Child'), null);
});

test('a row change before the scroll timer still reveals the focused phone card', async () => {
  const oldWidth = window.innerWidth;
  const oldScroll = Element.prototype.scrollIntoView;
  const scrolled: string[] = [];
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  Element.prototype.scrollIntoView = function () { scrolled.push((this as HTMLElement).dataset.gridRowKeyboard || ''); };
  try {
    const rows = Array.from({ length: 70 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}` }));
    const columns = [{ id: 'name', header: 'Name', accessorFn: (row: typeof rows[number]) => row.name }];
    const view = render(<TanStackDataGrid caption="Items" data={rows} columns={columns} pageSize={100} focusRowId="i60" />);
    await waitFor(() => assert.ok(screen.getByText('Item 60')));
    view.rerender(<TanStackDataGrid caption="Items" data={[{ id: 'new', name: 'New' }, ...rows]} columns={columns} pageSize={100} focusRowId="i60" />);
    await waitFor(() => assert.ok(scrolled.includes('i60')));
  } finally { Element.prototype.scrollIntoView = oldScroll; Object.defineProperty(window, 'innerWidth', { value: oldWidth, configurable: true }); }
});
