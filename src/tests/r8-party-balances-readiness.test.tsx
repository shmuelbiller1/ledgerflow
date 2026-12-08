import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CustomerBalanceSummaryView from '../components/reporting/CustomerBalanceSummaryView';
import VendorBalanceSummaryView from '../components/reporting/VendorBalanceSummaryView';
import ContactBalanceSummaryView from '../components/reporting/ContactBalanceSummaryView';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { makeCustomer, makeVendor } from './fixtures';

const originalFetch = globalThis.fetch;
const originalNeeds = useDataNeedsStore.getState();
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; useDataNeedsStore.setState(originalNeeds); useLedgerStore.setState({ truncatedCollections: {}, isDataTruncated: false }); });
for (const side of ['customer', 'vendor', 'contact'] as const) {
  const keys = side === 'customer' ? ['customers', 'invoices', 'payments', 'creditNotes'] as const : side === 'vendor' ? ['vendors', 'bills', 'payments', 'vendorCredits'] as const : ['customers', 'vendors', 'invoices', 'bills', 'payments', 'creditNotes', 'vendorCredits'] as const;
  const field = side === 'customer' ? 'customerRows' : side === 'vendor' ? 'vendorRows' : 'contactRows';
  const setup = () => {
    setComponentWorkspace('owner', 'USD'); markComponentCollectionsLoaded(...keys);
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({ customers: [], vendors: [], invoices: [], bills: [], payments: [], creditNotes: [], vendorCredits: [], truncatedCollections: {}, isDataTruncated: false });
  };
  const show = () => render(side === 'customer' ? <CustomerBalanceSummaryView asOfDate="2026-03-31" /> : side === 'vendor' ? <VendorBalanceSummaryView asOfDate="2026-03-31" /> : <ContactBalanceSummaryView asOfDate="2026-03-31" />);

  test(`R-8 ${side} balances wait for current records and offer retry on failure`, () => {
    setup();
    useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, [keys[0]]: false } }));
    show(); assert.ok(screen.getByText('Loading report records…')); assert.equal(screen.queryByRole('table'), null);
    const retried: string[] = [];
    act(() => useDataNeedsStore.setState({ failed: { [keys[0]]: 'Offline' }, retry: key => { retried.push(key); } }));
    assert.ok(screen.getByText(/Couldn't load/));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.deepEqual(retried, [keys[0]]);
    assert.equal(screen.queryByRole('button', { name: 'Export CSV' }), null);
    act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'another-book', failed: {} }));
    assert.ok(screen.getByText('Loading report records…')); assert.equal(screen.queryByRole('table'), null);
  });

  test(`R-8 ${side} balances keep capped preview provisional until a complete server response`, async () => {
    setup(); useLedgerStore.setState({ truncatedCollections: { [keys[0]]: true } });
    let answer!: (response: Response) => void;
    globalThis.fetch = (() => new Promise<Response>(resolve => { answer = resolve; })) as typeof fetch;
    show(); await waitFor(() => assert.ok(answer));
    assert.ok(screen.getByText('No matching contacts are in the loaded preview. The list may be incomplete.'));
    assert.ok(screen.getByText(/Figures are provisional; CSV export is disabled/));
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await act(async () => answer(Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
    assert.equal(screen.queryByText(/No matching contacts are in the loaded preview/), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
  });

  test(`R-8 ${side} balances discard a late old-book server response`, async () => {
    setup(); useLedgerStore.setState({ truncatedCollections: { [keys[0]]: true } });
    const replies: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => { replies.push(resolve); })) as typeof fetch;
    show(); await waitFor(() => assert.equal(replies.length, 1));
    act(() => { useAuthStore.setState({ currentWorkspaceId: 'other-book' }); useDataNeedsStore.setState({ loadedWorkspaceId: 'other-book' }); });
    await waitFor(() => assert.equal(replies.length, 2));
    await act(async () => replies[0](Response.json({ [field]: [] })));
    assert.equal(screen.queryByText('These balances were read from the server.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await act(async () => replies[1](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
  });

  test(`R-8 ${side} balances discard a previous session's server answer`, async () => {
    setup(); useLedgerStore.setState({ truncatedCollections: { [keys[0]]: true } });
    const replies: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => { replies.push(resolve); })) as typeof fetch;
    show(); await waitFor(() => assert.equal(replies.length, 1));
    const user = useAuthStore.getState().user!;
    act(() => { useAuthStore.setState({ user: { ...user, uid: 'different-user' } }); useAuthStore.setState({ user }); });
    await waitFor(() => assert.equal(replies.length, 2));
    await act(async () => replies[0](Response.json({ [field]: [] })));
    assert.equal(screen.queryByText('These balances were read from the server.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await act(async () => replies[1](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
  });

  test(`R-8 ${side} balances do not reuse a completed answer after reauthentication`, async () => {
    setup(); useLedgerStore.setState({ truncatedCollections: { [keys[0]]: true } });
    const replies: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => { replies.push(resolve); })) as typeof fetch;
    show(); await waitFor(() => assert.equal(replies.length, 1));
    await act(async () => replies[0](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
    const user = useAuthStore.getState().user!;
    act(() => useAuthStore.setState({ user: { ...user, getIdToken: async () => 'refreshed-token' } }));
    assert.equal(replies.length, 1, 'ordinary token refresh keeps the current report');
    act(() => { useAuthStore.setState({ user: null }); useAuthStore.setState({ user }); });
    assert.equal(screen.queryByText('These balances were read from the server.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await waitFor(() => assert.equal(replies.length, 2));
    await act(async () => replies[1](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
  });

  test(`R-8 ${side} balances invalidate a server result on a party name edit`, async () => {
    setup();
    useLedgerStore.setState({ customers: [makeCustomer({ id: 'c1', name: 'Old name', workspaceId: 'component-workspace' })], vendors: [makeVendor({ id: 'v1', name: 'Old name', workspaceId: 'component-workspace' })], truncatedCollections: { [keys[0]]: true } });
    const replies: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => { replies.push(resolve); })) as typeof fetch;
    show(); await waitFor(() => assert.equal(replies.length, 1));
    await act(async () => replies[0](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
    const collection = side === 'vendor' ? 'vendors' : 'customers';
    act(() => useLedgerStore.setState(s => ({ [collection]: s[collection].map(p => ({ ...p, name: 'New name' })) })));
    assert.equal(screen.queryByText('These balances were read from the server.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await waitFor(() => assert.equal(replies.length, 2));
    await act(async () => replies[1](Response.json({ [field]: [] })));
    await screen.findByText('These balances were read from the server.');
  });

  test(`R-8 ${side} balances do not export a failed or unspecified-cap fallback or show stale data after switch`, async () => {
    setup();
    useLedgerStore.setState({ customers: [makeCustomer({ id: 'c1', name: 'Acme', workspaceId: 'component-workspace' })], vendors: [makeVendor({ id: 'v1', name: 'Paper Co', workspaceId: 'component-workspace' })], isDataTruncated: true });
    globalThis.fetch = (async () => new Response('{}', { status: 403 })) as typeof fetch;
    show();
    assert.ok(screen.getByText('Loaded records may be incomplete. Figures are provisional; CSV export is disabled.'));
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await act(async () => {});
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    act(() => useAuthStore.setState({ currentWorkspaceId: 'different-book' }));
    assert.ok(screen.getByText('Loading report records…'));
    assert.equal(screen.queryByRole('table'), null);
  });
}

test('R-8: sample balances wait for seed publication and ignore failures from a previous signed-in session', () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ customers: [makeCustomer({ id: 'private', name: 'Private Customer', workspaceId: 'component-workspace' })], vendors: [], invoices: [], bills: [], payments: [], creditNotes: [], vendorCredits: [], truncatedCollections: {}, isDataTruncated: false });
  markComponentCollectionsLoaded('customers', 'invoices', 'payments', 'creditNotes');
  render(<CustomerBalanceSummaryView asOfDate="2026-03-31" />);
  assert.ok(screen.getByText('Private Customer'));
  act(() => useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest' }));
  assert.equal(screen.queryByText('Private Customer'), null);
  assert.ok(screen.getByText('Loading report records…'));
  act(() => { useDataNeedsStore.setState({ loadedWorkspaceId: 'guest', loaded: {}, failed: { invoices: 'old failure' } }); });
  assert.ok(screen.getByText('Loading report records…'));
  act(() => { useLedgerStore.setState({ customers: [makeCustomer({ id: 'demo', name: 'Sample Customer', workspaceId: 'guest' })] }); useDataNeedsStore.setState({ loaded: { customers: true, invoices: true, payments: true, creditNotes: true } }); });
  assert.ok(screen.getByText('Sample Customer'));
  assert.equal(screen.queryByText(/Figures are provisional/), null);
  assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
});
