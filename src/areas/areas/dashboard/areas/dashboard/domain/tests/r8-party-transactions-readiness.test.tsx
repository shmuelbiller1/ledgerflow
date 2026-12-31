import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import TransactionsByCustomerView from '../components/reporting/TransactionsByCustomerView';
import TransactionsByVendorView from '../components/reporting/TransactionsByVendorView';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { makeBill, makeCustomer, makeInvoice, makeVendor } from './fixtures';

const period = { startDate: '2026-03-01', endDate: '2026-03-31' };
const originalNeeds = useDataNeedsStore.getState();
afterEach(() => { cleanup(); useDataNeedsStore.setState(originalNeeds); useLedgerStore.setState({ truncatedCollections: {} }); });
for (const side of ['customer', 'vendor'] as const) {
  const keys = side === 'customer' ? ['customers', 'invoices', 'payments', 'creditNotes'] as const : ['vendors', 'bills', 'payments', 'vendorCredits'] as const;
  const setup = () => {
    setComponentWorkspace('owner', 'USD'); markComponentCollectionsLoaded(...keys);
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({ customers: [makeCustomer({ id: 'c1', name: 'Acme', workspaceId: 'component-workspace' })], vendors: [makeVendor({ id: 'v1', name: 'Paper Co', workspaceId: 'component-workspace' })], invoices: [], bills: [], payments: [], creditNotes: [], vendorCredits: [], truncatedCollections: {} });
  };
  const show = () => render(side === 'customer' ? <TransactionsByCustomerView {...period} /> : <TransactionsByVendorView {...period} />);
  const empty = side === 'customer' ? 'No customer transactions found matching search filter.' : 'No vendor transactions found matching search filter.';

  test(`R-8 ${side} transactions wait for all current-book records and retry failure`, () => {
    setup();
    const input = keys[0];
    useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, [input]: false } }));
    show();
    assert.ok(screen.getByText('Loading report records…'));
    assert.equal(screen.queryByRole('table'), null);
    assert.equal(screen.queryByText(empty), null);
    const retried: string[] = [];
    act(() => useDataNeedsStore.setState({ failed: { [input]: 'Offline' }, retry: key => { retried.push(key); } }));
    assert.match(screen.getByText(/Couldn't load/).textContent || '', /Offline|customers|vendors/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.deepEqual(retried, [input]);
    assert.equal(screen.queryByRole('button', { name: 'Export CSV' }), null);
    act(() => { useDataNeedsStore.setState({ loadedWorkspaceId: 'old-books', failed: {} }); });
    assert.ok(screen.getByText('Loading report records…'));
    assert.equal(screen.queryByRole('table'), null);
  });

  test(`R-8 ${side} transactions distinguish complete empty from capped preview and block incomplete CSV`, () => {
    setup(); show();
    assert.ok(screen.getByText(empty));
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
    act(() => useLedgerStore.setState({ truncatedCollections: { [keys[1]]: true } }));
    assert.equal(screen.queryByText(empty), null);
    assert.ok(screen.getByText(/No matching transactions are in the loaded preview/));
    assert.ok(screen.getByTestId('transactions-by-party-capped'));
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
  });

  test(`R-8 ${side} transactions retain rows and mark capped figures provisional`, () => {
    setup();
    if (side === 'customer') useLedgerStore.setState({ invoices: [makeInvoice({ id: 'i1', number: 'INV-9', customerId: 'c1', date: '2026-03-12', amountCents: 10000, status: 'sent' })] });
    else useLedgerStore.setState({ bills: [makeBill({ id: 'b1', number: 'B-9', vendorId: 'v1', date: '2026-03-12', amountCents: 10000, status: 'pending' })] });
    show();
    assert.ok(screen.getByText(side === 'customer' ? 'INV-9' : 'B-9'));
    act(() => useLedgerStore.setState({ truncatedCollections: { payments: true } }));
    assert.match(screen.getByTestId('transactions-by-party-capped').textContent || '', /payments.*may be incomplete/);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    assert.ok(screen.getByText(side === 'customer' ? 'INV-9' : 'B-9'));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'other-books' }));
    assert.equal(screen.queryByText(side === 'customer' ? 'INV-9' : 'B-9'), null);
  });
}
