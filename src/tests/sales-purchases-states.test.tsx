import './helpers/dom';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { stubFetch } from './helpers/dom';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import { getLocalDateISO } from '../lib/utils';

const realFetch = globalThis.fetch;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-31T12:00:00Z') });
  useUIStore.setState({ language: 'en', listSortRequest: null });
  setComponentWorkspace();
  stubFetch(404);
  useLedgerStore.setState({
    accounts: [], bills: [], creditNotes: [], customers: [], inventory: [], invoices: [], payments: [], recurring: [], taxRates: [], vendors: [],
  });
});
afterEach(async () => { cleanup(); mock.timers.reset(); globalThis.fetch = realFetch; await getSupabase().auth.dispose(); });

test('Sales primary screen controls render the selected Hebrew language and RTL direction', () => {
  useUIStore.setState({ language: 'he' });
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  const { rerender } = render(<Sales />);
  const salesRegion = screen.getByText('חשבוניות ששלחת והכספים שהלקוחות חייבים לך.').closest('[dir="rtl"]');
  assert.ok(salesRegion);
  assert.equal(salesRegion?.getAttribute('lang'), 'he');
  assert.ok(screen.getByRole('heading', { name: 'מכירות' }));
  assert.ok(screen.getByRole('button', { name: 'חשבוניות' }));
  assert.ok(screen.getByRole('button', { name: 'לקוחות' }));
  assert.ok(screen.getByRole('button', { name: 'הוספת חשבונית' }));
  assert.ok(screen.getByText('לתשלום ב־30 הימים הקרובים'));
  // U-3: when empty, column headers and tools stay hidden behind EmptyState.
  assert.equal(screen.queryAllByRole('columnheader').length, 0);
  assert.ok(screen.getByRole('heading', { name: 'אין עדיין חשבוניות' }));

  fireEvent.click(screen.getByRole('button', { name: 'לקוחות' }));
  assert.equal(screen.queryAllByRole('columnheader').length, 0);
  assert.ok(screen.getByRole('heading', { name: 'אין עדיין לקוחות' }));

  // When data exists, Hebrew RTL column headers render for both invoices and customers.
  useLedgerStore.setState({
    invoices: [{
      id: 'inv-he-1', uid: 'u1', workspaceId: 'component-workspace', customerId: 'cust-he-1',
      customerName: 'לקוח א', number: '1001', amountCents: 10000, date: '2026-10-01', dueDate: '2026-10-30', status: 'sent',
    }],
    customers: [{
      id: 'cust-he-1', uid: 'u1', workspaceId: 'component-workspace', name: 'לקוח א', status: 'active', balanceCents: 10000,
    }],
  });
  rerender(<Sales />);
  fireEvent.click(screen.getByRole('button', { name: 'חשבוניות' }));
  assert.ok(screen.getByRole('columnheader', { name: 'מספר' }));
  assert.ok(screen.getByRole('columnheader', { name: 'לקוח' }));
  assert.ok(screen.getByRole('columnheader', { name: 'מצב' }));
  fireEvent.click(screen.getByRole('button', { name: 'לקוחות' }));
  assert.ok(screen.getByRole('columnheader', { name: 'פרטי לקוח' }));
  assert.ok(screen.getByRole('columnheader', { name: 'פרטי קשר' }));
  assert.ok(screen.getByRole('columnheader', { name: 'יתרת לקוחות נטו' }));
});

test('late-only invoices show only open late ones, oldest first, and keep part payments', () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  const today = getLocalDateISO();
  useLedgerStore.setState({
    invoices: [
      { id: 'inv-old', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Old', number: '1', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'sent', currency: 'USD' },
      { id: 'inv-part', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Part', number: '2', amountCents: 1000, amountPaidCents: 400, date: '2000-01-01', dueDate: '2000-02-01', status: 'partially_paid', currency: 'USD' },
      { id: 'inv-paid', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Paid', number: '3', amountCents: 1000, amountPaidCents: 1000, date: '2000-01-01', dueDate: '2000-01-01', status: 'paid', currency: 'USD' },
      { id: 'inv-draft', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Draft', number: '4', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'draft', currency: 'USD' },
      { id: 'inv-void', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Void', number: '5', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'void', currency: 'USD' },
      { id: 'inv-future', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Future', number: '6', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2999-01-01', status: 'sent', currency: 'USD' },
      { id: 'inv-today', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Today', number: '7', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: today, status: 'sent', currency: 'USD' },
    ] as never,
  });
  useUIStore.setState({ listSortRequest: { tab: 'sales', columnId: 'dueDate', direction: 'asc', lateOnly: true, at: 1 } });
  render(<Sales />);
  assert.deepEqual([...document.querySelectorAll('tr[id^="record-invoice-"]')].map(row => row.id), ['record-invoice-inv-old', 'record-invoice-inv-part']);
  assert.ok(screen.getByText('Showing late invoices only'));
  assert.ok(screen.getByRole('button', { name: 'Show all' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  assert.equal(useUIStore.getState().listSortRequest, null);
  assert.equal(screen.queryByText('Showing late invoices only'), null);
  assert.ok(document.querySelector('tr[id="record-invoice-inv-paid"]'));
  assert.ok(document.querySelector('tr[id="record-invoice-inv-draft"]'));
  assert.ok(document.querySelector('tr[id="record-invoice-inv-void"]'));
});

test('late-only bills show only open late ones, oldest first, with Show all and menu clearing the line', () => {
  markComponentCollectionsLoaded('bills', 'recurring', 'vendors');
  const today = getLocalDateISO();
  useLedgerStore.setState({
    bills: [
      { id: 'bill-old', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Old', number: 'B1', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'pending', currency: 'USD' },
      { id: 'bill-part', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Part', number: 'B2', amountCents: 1000, amountPaidCents: 400, date: '2000-01-01', dueDate: '2000-02-01', status: 'partially_paid', currency: 'USD' },
      { id: 'bill-paid', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Paid', number: 'B3', amountCents: 1000, amountPaidCents: 1000, date: '2000-01-01', dueDate: '2000-01-01', status: 'paid', currency: 'USD' },
      { id: 'bill-draft', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Draft', number: 'B4', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'draft', currency: 'USD' },
      { id: 'bill-void', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Void', number: 'B5', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2000-01-01', status: 'void', currency: 'USD' },
      { id: 'bill-future', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Future', number: 'B6', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: '2999-01-01', status: 'pending', currency: 'USD' },
      { id: 'bill-today', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Today', number: 'B7', amountCents: 1000, amountPaidCents: 0, date: '2000-01-01', dueDate: today, status: 'pending', currency: 'USD' },
    ] as never,
  });
  useUIStore.setState({ listSortRequest: { tab: 'purchases', columnId: 'dueDate', direction: 'asc', lateOnly: true, at: 2 } });
  render(<Purchases />);
  assert.deepEqual([...document.querySelectorAll('tr[id^="record-bill-"]')].map(row => row.id), ['record-bill-bill-old', 'record-bill-bill-part']);
  assert.ok(screen.getByText('Showing late bills only'));
  act(() => {
    useUIStore.getState().setActiveTab('dashboard');
    useUIStore.getState().setActiveTab('purchases');
  });
  assert.equal(useUIStore.getState().listSortRequest, null);
  assert.equal(screen.queryByText('Showing late bills only'), null);
  assert.ok(document.querySelector('tr[id="record-bill-bill-paid"]'));
});

test('sample company late-only lists have the first-page counts: 16 invoices and 8 bills', t => {

  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-31T12:00:00Z') }); // the sample year restarts each January, so the counts depend on the day
  const fixture = buildSampleBusinessYear({ today: getLocalDateISO(), workspaceId: 'component-workspace' });
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  markComponentCollectionsLoaded('bills', 'recurring', 'vendors');
  useLedgerStore.setState({ invoices: fixture.invoices, bills: fixture.bills, customers: fixture.customers, vendors: fixture.vendors } as never);
  useUIStore.setState({ listSortRequest: { tab: 'sales', columnId: 'dueDate', direction: 'asc', lateOnly: true, at: 3 } });
  const { unmount } = render(<Sales />);
  assert.equal(document.querySelectorAll('tr[id^="record-invoice-"]').length, 16);
  assert.ok(screen.getByText('Showing late invoices only'));
  unmount();
  useUIStore.setState({ listSortRequest: { tab: 'purchases', columnId: 'dueDate', direction: 'asc', lateOnly: true, at: 4 } });
  render(<Purchases />);
  assert.equal(document.querySelectorAll('tr[id^="record-bill-"]').length, 8);
  assert.ok(screen.getByText('Showing late bills only'));
});

test('list sort request puts the oldest due invoice and bill first', () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  markComponentCollectionsLoaded('bills', 'recurring', 'vendors');
  useLedgerStore.setState({
    invoices: [
      { id: 'inv-newer', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Newer', number: '2', amountCents: 100, amountPaidCents: 0, date: '2026-02-01', dueDate: '2026-03-01', status: 'sent', currency: 'USD' },
      { id: 'inv-older', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Older', number: '1', amountCents: 100, amountPaidCents: 0, date: '2026-01-01', dueDate: '2026-01-15', status: 'overdue', currency: 'USD' },
    ],
    bills: [
      { id: 'bill-newer', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Newer', number: 'B2', amountCents: 100, amountPaidCents: 0, date: '2026-02-01', dueDate: '2026-03-01', status: 'unpaid', currency: 'USD' },
      { id: 'bill-older', uid: 'u1', workspaceId: 'component-workspace', vendorId: 'v1', vendorName: 'Older', number: 'B1', amountCents: 100, amountPaidCents: 0, date: '2026-01-01', dueDate: '2026-01-15', status: 'overdue', currency: 'USD' },
    ],
  } as never);
  useUIStore.setState({ listSortRequest: { tab: 'sales', columnId: 'dueDate', direction: 'asc', at: 1 } });
  const { unmount } = render(<Sales />);
  assert.deepEqual([...document.querySelectorAll('tr[id^="record-invoice-"]')].map(row => row.id), ['record-invoice-inv-older', 'record-invoice-inv-newer']);
  unmount();
  useUIStore.setState({ listSortRequest: { tab: 'purchases', columnId: 'dueDate', direction: 'asc', at: 2 } });
  render(<Purchases />);
  assert.deepEqual([...document.querySelectorAll('tr[id^="record-bill-"]')].map(row => row.id), ['record-bill-bill-older', 'record-bill-bill-newer']);
});

test('empty invoices offer a working first-invoice action', () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  render(<Sales />);
  assert.ok(screen.getByText('No invoices yet'));
  fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
  assert.ok(screen.getByRole('dialog'));
});

test('empty customers replace the misleading offline message with a working add-customer action', () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  render(<Sales />);
  fireEvent.click(screen.getByRole('button', { name: 'Customers' }));
  assert.ok(screen.getByText('No customers yet'));
  assert.equal(screen.queryByText('Supplier Registry Offline'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Add first customer' }));
  assert.ok(screen.getByRole('dialog'));
});

test('empty bills offer a working first-bill action', () => {
  markComponentCollectionsLoaded('bills', 'recurring', 'vendors');
  render(<Purchases />);
  assert.ok(screen.getByText('No bills yet'));
  fireEvent.click(screen.getByRole('button', { name: 'Record first bill' }));
  assert.ok(screen.getByRole('dialog'));
});

test('a refused vendor.create command keeps the vendor form draft open', async () => {
  markComponentCollectionsLoaded('bills', 'recurring', 'vendors');
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ url, body });
    return Response.json({ message: 'Vendor create refused' }, { status: 403 });
  }) as typeof fetch;
  render(<Purchases />);
  fireEvent.click(screen.getByRole('button', { name: 'Vendors (0)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add first vendor' }));
  const name = screen.getByLabelText('Vendor Name') as HTMLInputElement;
  fireEvent.change(name, { target: { value: 'Retain this vendor' } });
  await act(async () => { fireEvent.submit(name.closest('form')!); });
  // the page also reads (the vendor uploads inbox); the refused write is the one command sent
  const commands = () => calls.filter(call => call.url.includes('/api/v1/commands/'));
  await waitFor(() => assert.equal(commands().length, 1));
  assert.equal(commands()[0].url, '/api/v1/commands/vendor.create');
  assert.ok(screen.getByRole('dialog', { name: 'Add Vendor' }));
  assert.equal((screen.getByLabelText('Vendor Name') as HTMLInputElement).value, 'Retain this vendor');
});

/*
 * A-259 as a component contract: Escape must return focus to the row button that opened the dialog.
 *
 * The grid used to hand React a rebuilt `cell` function on every render, which React reads as a new element
 * type: the row's buttons were remounted (the action button a dialog had recorded was gone), so `useDialog`'s
 * restore found a disconnected node and focus fell to the body. These two legs keep the row node stable.
 */
async function escapeReturnsFocusToRow(renderScreen: () => void, triggerName: string, actionName: string) {
  renderScreen();
  const opener = screen.getByRole('button', { name: triggerName });
  opener.focus();
  assert.equal(document.activeElement, opener, 'the row actions button holds focus');
  await act(async () => { opener.click(); await Promise.resolve(); });
  const action = await screen.findByRole('menuitem', { name: actionName });
  action.focus();
  assert.equal(document.activeElement, action, 'the row action holds focus');
  await act(async () => { action.click(); await Promise.resolve(); });
  const dialog = await screen.findByRole('dialog');
  assert.ok(dialog.contains(document.activeElement), 'focus moved into the dialog');
  assert.ok(opener.isConnected, 'the row actions button is still the node the dialog must return to');
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await Promise.resolve();
  });
  assert.equal(screen.queryByRole('dialog'), null, 'Escape closed the dialog');
  assert.equal(document.activeElement, opener, 'focus returned to the row actions button that opened the dialog');
}

test('A-259 Sales: Escape returns focus to the invoice row button', async () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  useLedgerStore.setState({
    customers: [{ id: 'cust-1', uid: 'u1', workspaceId: 'component-workspace', name: 'Acme Corp', status: 'active' }],
    invoices: [{
      id: 'inv-1001', uid: 'u1', workspaceId: 'component-workspace', customerId: 'cust-1', customerName: 'Acme Corp',
      number: '1001', amountCents: 118000, date: '2026-09-05', dueDate: '2026-10-05', status: 'sent',
    }],
  });
  await escapeReturnsFocusToRow(() => render(<Sales />), 'More actions for invoice 1001', 'Edit invoice 1001');
});

test('A-259 Purchases: Escape returns focus to the bill row button', async () => {
  markComponentCollectionsLoaded('accounts', 'bills', 'recurring', 'vendors');
  useLedgerStore.setState({
    accounts: [{ id: 'exp-5000', uid: 'u1', workspaceId: 'component-workspace', code: '5000', name: 'Office costs', type: 'expense', category: 'Expenses', balanceCents: 0 }],
    vendors: [{ id: 'vendor-parts', uid: 'u1', workspaceId: 'component-workspace', name: 'Parts Ltd', status: 'active', category: 'Supplies' }],
    bills: [{
      id: 'bill-2001', uid: 'u1', workspaceId: 'component-workspace', number: '2001', vendorId: 'vendor-parts', vendorName: 'Parts Ltd',
      status: 'pending', date: '2026-09-08', dueDate: '2026-09-20', amountCents: 42000, amountPaidCents: 0, currency: 'USD',
      splits: [{ amountCents: 42000, accountId: 'exp-5000', description: 'Widgets' }],
    }],
  });
  await escapeReturnsFocusToRow(() => render(<Purchases />), 'Actions for bill 2001', 'Edit bill 2001');
});
