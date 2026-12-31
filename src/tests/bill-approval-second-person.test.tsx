/**
 * Step 12 "Approve each bill": one press on Approve Bill records and approves a bill in one step
 * for an owner or accountant, and it never pays the bill. When another approver exists, a bill
 * entered by the same person says plainly, once, that someone else must approve it instead of
 * offering an approval the server will refuse.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import BillModal from '../components/purchases/BillModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Bill, Workspace } from '../types';
import { makeChartAccount, makeVendor } from './fixtures';

const vendors = [makeVendor({ id: 'v1', name: 'Northfield Flour Mill' })];
const accounts = [makeChartAccount({ id: 'cogs', code: '5000', name: 'Cost of Goods Sold', type: 'expense' })];
const workspace = (over: Record<string, unknown> = {}) =>
  ({ id: 'w1', name: 'W', currency: 'USD', uid: 'owner', members: ['owner', 'acc'], roles: { acc: 'accountant' }, ...over }) as unknown as Workspace;
const pendingBill = (over: Record<string, unknown> = {}) => ({
  id: 'b1', uid: 'owner', workspaceId: 'w1', number: 'BIL-2026-0001', vendorId: 'v1', vendorName: 'Northfield Flour Mill',
  status: 'pending', date: '2026-11-08', dueDate: '2026-11-22', currency: 'USD', amountCents: 600000, lineSumCents: 600000,
  splits: [{ accountId: 'cogs', amountCents: 600000, description: 'Flour' }],
  metadata: { approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'owner', requestedAt: '2026-11-08T00:00:00.000Z' } },
  ...over,
} as unknown as Bill);
const asOwner = (ws: Workspace = workspace()) => useAuthStore.setState({
  currentWorkspaceId: 'w1', workspaces: [ws], user: { uid: 'owner', email: 'owner@example.test' } as never,
});
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;

describe('Bill approval says once who decides', () => {
  beforeEach(() => {
    stubFetch(404);
    asOwner();
    useLedgerStore.setState({ bills: [], vendors, accounts, transactions: [], taxRates: [], inventory: [] });
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the person who entered a held bill over the limit is not offered an approval someone else must make', () => {
    render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} initialBill={pendingBill()} />);
    assert.equal(screen.queryByText('Approve Bill'), null, 'no approval button that the server will refuse');
    assert.ok(screen.getByText('Someone else must approve this bill: you entered it.'));
  });

  test('another approver sees Approve Bill and is told it records and approves in one step without paying', () => {
    const others = pendingBill({ metadata: { approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'acc', requestedAt: '2026-11-08T00:00:00.000Z' } } });
    render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} initialBill={others} />);
    assert.ok(screen.getByText('Approve Bill'));
    assert.ok(screen.getByText('Approve Bill records and approves this bill in one step. It does not pay it.'));
  });

  test('the only approver may approve the bill they entered themselves', () => {
    asOwner(workspace({ members: ['owner'], roles: {} }));
    render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} initialBill={pendingBill()} />);
    assert.ok(screen.getByText('Approve Bill'));
    assert.equal(screen.queryByText('Someone else must approve this bill: you entered it.'), null);
  });

  test('a new bill over the limit says someone else must approve it; under the limit it can be approved at once', () => {
    render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} />);
    fireEvent.change(input('Vendor'), { target: { value: 'v1' } });
    fireEvent.change(input(/^Amount \(/), { target: { value: '6000' } });
    assert.equal(screen.queryByText('Approve Bill'), null);
    assert.ok(screen.getByText('Someone else must approve this bill: you entered it.'));
    cleanup();
    render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} />);
    fireEvent.change(input('Vendor'), { target: { value: 'v1' } });
    fireEvent.change(input(/^Amount \(/), { target: { value: '60' } });
    assert.ok(screen.getByText('Approve Bill'));
  });
});
