import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PartyDetailView } from '../components/common/PartyDetailView';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeCustomer, makeVendor, makeInvoice, makeBill, makePayment } from './fixtures';

const originalFetch = globalThis.fetch;
let answer: { id: string; data: Record<string, unknown> } | null = null;
let fail = false;
let calls = 0;
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendors');
  useLedgerStore.setState({ customers: [], vendors: [], invoices: [], bills: [], payments: [], accounts: [], truncatedCollections: { customers: true, vendors: true } });
  useUIStore.setState({ language: 'en' });
  answer = null; fail = false; calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    // #1029: a view-only member reads vendors from the list without bank account numbers, never the full table
    assert.ok(!url.includes('/rest/v1/vendors'), 'a viewer asked for full vendor rows');
    if (url.includes('/rest/v1/customers') || url.includes('/rest/v1/vendorDirectory')) {
      calls++;
      if (fail) return new Response(JSON.stringify({ message: 'Offline' }), { status: 400, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify(answer ? [answer] : []), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; await getSupabase().auth.dispose(); });

for (const side of ['customer', 'vendor'] as const) {
  test(`${side}: capped list loads the exact scoped record, then reports a missing record`, async () => {
    const party = side === 'customer' ? makeCustomer({ id: 'p1', name: 'Outside page', workspaceId: 'component-workspace' }) : makeVendor({ id: 'p1', name: 'Outside page', workspaceId: 'component-workspace' });
    answer = { id: 'p1', data: party as unknown as Record<string, unknown> };
    const view = render(<PartyDetailView side={side} partyId="p1" scopedLink onBack={() => {}} />);
    assert.ok(screen.getByText(`Loading ${side}…`));
    assert.ok(await screen.findByRole('heading', { name: 'Outside page', level: 1 }));
    assert.ok(calls > 0);
    answer = null;
    view.rerender(<PartyDetailView side={side} partyId="missing" scopedLink onBack={() => {}} />);
    assert.ok(await screen.findByRole('heading', { name: `${side === 'customer' ? 'Customer' : 'Vendor'} not found` }));
    assert.equal(screen.queryByRole('heading', { name: 'Outside page', level: 1 }), null);
  });
}

test('same user with access to another book cannot see a record from that book', async () => {
  const other = makeCustomer({ id: 'p1', name: 'Other book secret', workspaceId: 'other-workspace' });
  answer = { id: 'p1', data: other as unknown as Record<string, unknown> };
  render(<PartyDetailView side="customer" partyId="p1" scopedLink onBack={() => {}} />);
  assert.ok(await screen.findByRole('heading', { name: 'Customer not found' }));
  assert.equal(screen.queryByText('Other book secret'), null);
});

test('a failed single-record read offers retry instead of claiming it is missing', async () => {
  fail = true;
  render(<PartyDetailView side="customer" partyId="p1" scopedLink onBack={() => {}} />);
  assert.ok(await screen.findByRole('heading', { name: 'Customer unavailable' }));
  assert.equal(screen.queryByRole('heading', { name: 'Customer not found' }), null);
  fail = false;
  answer = { id: 'p1', data: makeCustomer({ id: 'p1', name: 'Recovered', workspaceId: 'component-workspace' }) as unknown as Record<string, unknown> };
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByRole('heading', { name: 'Recovered', level: 1 }));
});

test('switching workspace removes the previous record before a new read resolves', async () => {
  answer = { id: 'p1', data: makeCustomer({ id: 'p1', name: 'First book', workspaceId: 'component-workspace' }) as unknown as Record<string, unknown> };
  render(<PartyDetailView side="customer" partyId="p1" scopedLink onBack={() => {}} />);
  assert.ok(await screen.findByRole('heading', { name: 'First book', level: 1 }));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByRole('heading', { name: 'First book', level: 1 }), null);
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }));
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Customer not found' })));
  assert.equal(screen.queryByText('First book'), null);
});


for (const side of ['customer', 'vendor'] as const) {
  test(`${side}: related figures use only this book and are withheld if the source list is capped`, async () => {
    const workspaceId = 'component-workspace';
    answer = { id: 'p1', data: (side === 'customer' ? makeCustomer({ id: 'p1', name: 'Figure party', workspaceId }) : makeVendor({ id: 'p1', name: 'Figure party', workspaceId })) as unknown as Record<string, unknown> };
    const own = side === 'customer' ? makeInvoice({ id: 'own', workspaceId, customerId: 'p1', amountCents: 10000, amountPaidCents: 3000, status: 'sent', number: 'OWN' })
      : makeBill({ id: 'own', workspaceId, vendorId: 'p1', amountCents: 10000, amountPaidCents: 3000, status: 'pending', number: 'OWN' });
    const other = { ...own, id: 'foreign', number: 'FOREIGN', workspaceId: 'other-workspace', amountCents: 900000 };
    const payments = [makePayment({ id: 'pay-own', workspaceId, contactId: 'p1', direction: side === 'customer' ? 'received' : 'made', amountCents: 3000 }),
      makePayment({ id: 'pay-other', workspaceId: 'other-workspace', contactId: 'p1', direction: side === 'customer' ? 'received' : 'made', amountCents: 500000 })];
    act(() => useLedgerStore.setState(side === 'customer' ? { invoices: [own as ReturnType<typeof makeInvoice>, other as ReturnType<typeof makeInvoice>], payments } : { bills: [own as ReturnType<typeof makeBill>, other as ReturnType<typeof makeBill>], payments }));
    render(<PartyDetailView side={side} partyId="p1" scopedLink onBack={() => {}} />);
    await screen.findByRole('heading', { name: 'Figure party', level: 1 });
    const metric = (label: string) => screen.getByText(label).parentElement!;
    assert.match(metric(side === 'customer' ? 'Outstanding Balance' : 'Outstanding Payable').textContent || '', /70\.00/);
    assert.match(metric(side === 'customer' ? 'Lifetime Sales' : 'Lifetime Purchases').textContent || '', /100\.00/);
    assert.match(metric(side === 'customer' ? 'Total Received Payments' : 'Total Disbursements').textContent || '', /30\.00/);
    assert.equal(screen.queryByText('#FOREIGN'), null);
    act(() => useLedgerStore.setState({ truncatedCollections: { customers: true, vendors: true, [side === 'customer' ? 'invoices' : 'bills']: true } }));
    assert.equal(within(metric(side === 'customer' ? 'Outstanding Balance' : 'Outstanding Payable')).getByText('Not available').textContent, 'Not available');
    assert.match(document.body.textContent || '', /lists below are only a preview/);
    assert.match(document.body.textContent || '', /Cannot check opening balance while the document list is incomplete/);
  });
}

test('switching away and back does not reuse a previous result before the new read', async () => {
  answer = { id: 'p1', data: makeCustomer({ id: 'p1', name: 'Previously loaded', workspaceId: 'component-workspace' }) as unknown as Record<string, unknown> };
  render(<PartyDetailView side="customer" partyId="p1" scopedLink onBack={() => {}} />);
  assert.ok(await screen.findByRole('heading', { name: 'Previously loaded', level: 1 }));
  act(() => useAuthStore.setState({ user: null, isGuest: false }));
  assert.equal(screen.queryByText('Previously loaded'), null);
  answer = null;
  act(() => { setComponentWorkspace('viewer', 'USD'); });
  assert.equal(screen.queryByText('Previously loaded'), null);
  assert.ok(await screen.findByRole('heading', { name: 'Customer not found' }));
});

test('guest direct subscription follows updates and deletion without returning a stale contact', async () => {
  const { startGuestDatabase, initializeGuestDatabase, endGuestDatabase } = await import('../lib/db/guestDatabase');
  const { doc, updateDoc, deleteDoc } = await import('../lib/db/firestore');
  const { db } = await import('../firebase');
  startGuestDatabase();
  initializeGuestDatabase({ workspaces: { guest: { id: 'guest', uid: 'owner-sample' } }, customers: { p1: { workspaceId: 'guest', name: 'Sample contact' } } });
  try {
    act(() => {
      useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest' });
      useDataNeedsStore.setState({ loadedWorkspaceId: 'guest', loaded: { customers: true, invoices: true, bills: true, payments: true, creditNotes: true, vendors: true, accounts: true } });
    });
    render(<PartyDetailView side="customer" partyId="p1" scopedLink onBack={() => {}} />);
    assert.ok(await screen.findByRole('heading', { name: 'Sample contact', level: 1 }));
    await act(async () => { await updateDoc(doc(db, 'customers', 'p1'), { name: 'Renamed sample' }); });
    assert.ok(await screen.findByRole('heading', { name: 'Renamed sample', level: 1 }));
    await act(async () => { await deleteDoc(doc(db, 'customers', 'p1')); });
    assert.ok(await screen.findByRole('heading', { name: 'Customer not found' }));
    assert.equal(screen.queryByText('Renamed sample'), null);
  } finally { cleanup(); endGuestDatabase(); }
});
