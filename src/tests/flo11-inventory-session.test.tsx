import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Inventory from '../components/inventory/Inventory';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { endGuestDatabase, guestSession, initializeGuestDatabase, startGuestDatabase, writeGuestBatch } from '../lib/db/guestDatabase';
import { loadGuestCompany } from '../lib/guestCompany';

const oldFetch = globalThis.fetch;
const oldScroll = Element.prototype.scrollIntoView;
const oldWidth = window.innerWidth;
let fail: boolean;
let records: Array<{ id: string; data: Record<string, unknown> }>;
let pending: ((response: Response) => void) | null;
const row = (name: string, workspaceId = 'component-workspace') => ({ id: 'item1', data: { workspaceId, name, sku: 'SKU', unitPriceCents: 100, unitCostCents: 50, quantityAtHand: 1, reorderPoint: 0 } });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  useLedgerStore.setState({ transactions: [], accounts: [], dimensionNodes: [], taxRates: [] });
  useUIStore.setState({ focusRecord: { type: 'item', id: 'item1' } });
  fail = false; records = []; pending = null;
  Element.prototype.scrollIntoView = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/inventory')) {
      if (fail) return response({ message: 'Offline' }, 400);
      return response(records);
    }
    return response({});
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); window.innerWidth = oldWidth; window.__ledgerBaseCurrency = useLedgerStore.getState().baseCurrency; globalThis.fetch = oldFetch; Element.prototype.scrollIntoView = oldScroll; useUIStore.setState({ focusRecord: null }); await getSupabase().auth.dispose(); });

test('a missing item is reported after the complete list arrives, without claiming an empty inventory', async () => {
  render(<Inventory />);
  assert.ok(await screen.findByText('That item was not found in these books.'));
  assert.equal(screen.queryByText('No items yet'), null);
});

test('an inventory failure is retryable, not an empty or missing result', async () => {
  fail = true;
  render(<Inventory />);
  assert.ok(await screen.findByText(/Inventory could not be loaded/));
  assert.equal(screen.queryByText('That item was not found in these books.'), null);
  assert.equal(screen.queryByText('No items yet'), null);
  records = [row('Chair')]; fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByText('Chair'));
});

test('a book switch immediately clears the prior item and ignores a late prior subscription', async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/rest/v1/inventory')) {
      if (!pending) return new Promise<Response>(resolve => { pending = resolve; });
      return response([row('Foreign', 'component-workspace')]);
    }
    return response({});
  }) as typeof fetch;
  render(<Inventory />);
  await waitFor(() => assert.ok(pending));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  await act(async () => { pending!(response([row('Stale')])); });
  assert.equal(screen.queryByText('Stale'), null);
  assert.equal(screen.queryByText('Foreign'), null);
  assert.ok(await screen.findByText('That item was not found in these books.'));
});

test('a linked item beyond the first database page is found in the full inventory', async () => {
  let pages = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.includes('/rest/v1/inventory')) {
      pages++;
      const offset = Number(url.searchParams.get('offset') || 0);
      if (offset === 0) return response(Array.from({ length: 1000 }, (_, i) => ({ ...row(`Item ${i}`), id: `i${String(i).padStart(4, '0')}` })));
      return response(offset === 1000 ? [row('Last item')] : []);
    }
    return response({});
  }) as typeof fetch;
  render(<Inventory />);
  assert.ok(await screen.findByText('Last item', {}, { timeout: 10000 }));
  assert.equal(screen.queryByText('That item was not found in these books.'), null);
  assert.ok(pages >= 2);
});

test('switching identity closes an old item editor even in the same book', async () => {
  setComponentWorkspace('owner', 'USD');
  records = [row('Chair')];
  render(<Inventory />);
  assert.ok(await screen.findByText('Chair'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit item Chair' }));
  assert.ok(await screen.findByRole('dialog'));
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.setState({ user: { ...user, uid: 'different-user' } }));
  assert.equal(screen.queryByRole('dialog'), null);
});

test('signing in again as the same user closes an item editor and reloads', async () => {
  setComponentWorkspace('owner', 'USD');
  records = [row('Chair')];
  render(<Inventory />);
  assert.ok(await screen.findByText('Chair'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit item Chair' }));
  assert.ok(await screen.findByRole('dialog'));
  records = [];
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.getState().setUser(user));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(screen.queryByText('Chair'), null);
  assert.ok(await screen.findByText('That item was not found in these books.'));
});

test('the phone card delete button renders its trash icon inside the button', async () => {
  setComponentWorkspace('owner', 'USD');
  window.innerWidth = 390; // Exercise the mobile card, not the desktop table.
  records = [row('Chair')];
  render(<Inventory />);
  const remove = await screen.findByRole('button', { name: 'Delete Chair' });
  assert.ok(remove.querySelector('svg'), 'the delete button must render a visible icon, not an empty button');
});

test('item card prices use the open book currency, including zero-decimal books', async () => {
  setComponentWorkspace('viewer', 'JPY');
  window.innerWidth = 390; // Exercise the mobile card, not the desktop table.
  window.__ledgerBaseCurrency = 'USD'; // A different global fallback must not override the book.
  records = [row('Chair')];
  render(<Inventory />);
  assert.ok(await screen.findByText('Chair'));
  assert.match(document.body.textContent || '', /[¥￥]100/);
});


test('restarting a guest session closes an open editor even when auth and book remain unchanged', async () => {
  useAuthStore.setState({ user: null, isGuest: false });
  useAuthStore.getState().setIsGuest(true);
  loadGuestCompany();
  writeGuestBatch([{ op: 'set', table: 'inventory', id: 'item1', data: { ...row('Old guest chair', 'guest').data } }], guestSession()!);
  render(<Inventory />);
  assert.ok(await screen.findByText('Old guest chair'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit item Old guest chair' }));
  assert.ok(await screen.findByRole('dialog'));
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => { requests.push(String(input)); return response([]); }) as typeof fetch;
  act(() => endGuestDatabase());
  assert.equal(screen.queryByRole('dialog'), null);
  assert.ok(screen.getByText('Loading the sample company…'));
  await act(async () => { await Promise.resolve(); });
  assert.equal(requests.some(url => url.includes('/rest/v1/inventory')), false, 'closed sample must not fall through to live reads');
  act(() => startGuestDatabase());
  await act(async () => { await Promise.resolve(); });
  assert.ok(screen.getByText('Loading the sample company…'));
  assert.equal(screen.queryByText(/Inventory could not be loaded/), null);
  assert.equal(requests.some(url => url.includes('/rest/v1/inventory')), false, 'uninitialized sample must not fall through to live reads');
  act(() => initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'New sample' } }, inventory: { item1: { ...row('New guest chair', 'guest').data } } }));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(screen.queryByText('Old guest chair'), null);
  assert.ok(await screen.findByText('New guest chair'));
  act(() => useAuthStore.getState().setIsGuest(false));
});
