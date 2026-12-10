import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { RecentRecordName } from '../components/layout/RecentRecordName';
import CommandPalette from '../components/layout/CommandPalette';
import { useRecentRecordsStore } from '../stores/useRecentRecordsStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { loadGuestCompany } from '../lib/guestCompany';
import { endGuestDatabase, startGuestDatabase, initializeGuestDatabase } from '../lib/db/guestDatabase';
import type { RecordType } from '../lib/recordLinks';

const originalFetch = globalThis.fetch;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let row: Record<string, unknown> | null;
let requests: string[];
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  row = null; requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return reply(row ? [{ id: 'r1', data: row }] : []);
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); useAuthStore.getState().setIsGuest(false); globalThis.fetch = originalFetch; await getSupabase().auth.dispose(); });

for (const [type, collection, fields, expected] of [
  ['estimate', 'estimates', { number: 'EST-1' }, 'Estimate EST-1'],
  ['purchaseOrder', 'purchaseOrders', { poNumber: 'PO-1' }, 'Purchase order PO-1'],
  ['payment', 'payments', { number: 'PAY-1' }, 'Payment PAY-1'],
  ['creditNote', 'creditNotes', { number: 'CR-1' }, 'Credit note CR-1'],
  ['vendorCredit', 'vendorCredits', { number: 'VC-1' }, 'Vendor credit VC-1'],
  ['asset', 'fixedAssets', { name: 'Machine' }, 'Machine'],
  ['loan', 'loans', { lender: 'Bank' }, 'Bank'],
  ['journalEntry', 'journalEntries', { description: 'Adjustment' }, 'Adjustment'],
  ['taxRate', 'taxRates', { name: 'Sales tax' }, 'Tax code Sales tax'],
  ['period', 'periods', { periodId: '2026-01' }, 'Period 2026-01'],
  ['document', 'documents', { name: 'Receipt' }, 'Receipt'],
  ['reconciliation', 'reconciliations', { statementDate: '2026-01-31' }, 'Reconciliation 2026-01-31'],
  ['stockMove', 'stockMoves', { itemName: 'Chair' }, 'Stock move Chair'],
  ['budget', 'budgets', { period: '2026' }, 'Budget 2026'],
] as const) {
  test(`recent ${type} resolves only the exact scoped ${collection} record`, async () => {
    row = { workspaceId: 'component-workspace', ...fields, secret: 'never show' };
    render(<RecentRecordName record={{ type: type as RecordType, id: 'r1' }} fallback="Unavailable" />);
    assert.ok(await screen.findByText(expected));
    assert.equal(screen.queryByText('never show'), null);
    assert.ok(requests.some(url => url.includes(`/rest/v1/${collection}`) && new URL(url).searchParams.has('id')));
    assert.ok(requests.every(url => url.includes(`/rest/v1/${collection}`)), 'no whole additional collections');
  });
}

test('missing, foreign and failing lookups do not reveal another book', async () => {
  row = { workspaceId: 'another-workspace', number: 'SECRET' };
  const view = render(<RecentRecordName record={{ type: 'payment', id: 'r1' }} fallback="Payment r1" />);
  await waitFor(() => assert.ok(requests.length));
  assert.ok(screen.getByText('Payment r1'));
  assert.equal(screen.queryByText(/SECRET/), null);
  view.unmount();
  globalThis.fetch = (async () => reply({ message: 'offline' }, 500)) as typeof fetch;
  render(<RecentRecordName record={{ type: 'payment', id: 'r2' }} fallback="Payment r2" />);
  assert.ok(await screen.findByText('Payment r2'));
});

test('identity and workspace changes immediately hide a previously loaded name', async () => {
  row = { workspaceId: 'component-workspace', number: 'OLD' };
  render(<RecentRecordName record={{ type: 'payment', id: 'r1' }} fallback="Payment r1" />);
  assert.ok(await screen.findByText('Payment OLD'));
  row = null;
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.getState().setUser(user));
  assert.equal(screen.queryByText('Payment OLD'), null);
  assert.ok(screen.getByText('Payment r1'));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-book' }));
  assert.equal(screen.queryByText('Payment OLD'), null);
});

test('guest restart does not read live books while sample tables are unavailable', async () => {
  useAuthStore.setState({ user: null, isGuest: false });
  useAuthStore.getState().setIsGuest(true);
  loadGuestCompany();
  render(<RecentRecordName record={{ type: 'payment', id: 'r1' }} fallback="Payment r1" />);
  act(() => endGuestDatabase());
  act(() => startGuestDatabase());
  await act(async () => { await Promise.resolve(); });
  assert.deepEqual(requests, []);
  assert.ok(screen.getByText('Payment r1'));
  act(() => initializeGuestDatabase({ payments: { r1: { workspaceId: 'guest', number: 'SAMPLE-1' } } }));
  assert.ok(await screen.findByText('Payment SAMPLE-1'));
  assert.deepEqual(requests, []);
});


test('the open palette displays the scoped recent name and does not load the whole collection', async () => {
  row = { workspaceId: 'component-workspace', number: 'PAY-27' };
  useRecentRecordsStore.setState({ records: [{ type: 'payment', id: 'r1' }] });
  render(<CommandPalette isOpen onClose={() => {}} />);
  assert.ok(await screen.findByText('Payment PAY-27'));
  const paymentReads = requests.filter(url => url.includes('/rest/v1/payments'));
  assert.ok(paymentReads.length > 0);
  assert.ok(paymentReads.every(url => new URL(url).searchParams.has('id')));
  act(() => useRecentRecordsStore.setState({ records: [] }));
});
