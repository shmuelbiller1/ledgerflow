/**
 * Step 11 "Record the two vendor bills": the bill form remembers the vendor's usual account from
 * the books, shows one short review card (vendor, number, date, due date, lines, accounts and
 * total) before saving, never saves by itself, and stops before recording a bill that could be
 * the same as one already in the books.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BillModal, { type BillDraft } from '../components/purchases/BillModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Bill, Workspace } from '../types';
import { makeChartAccount, makeVendor } from './fixtures';

const vendors = [
  makeVendor({ id: 'v1', name: 'Northfield Flour Mill' }),
  makeVendor({ id: 'v2', name: 'Riverbend Dairy' }),
];
const accounts = [
  makeChartAccount({ id: 'cogs', code: '5000', name: 'Cost of Goods Sold', type: 'expense' }),
  makeChartAccount({ id: 'exp', code: '6100', name: 'Office supplies', type: 'expense' }),
];
const pastBill = {
  id: 'old-bill', uid: 'u1', workspaceId: 'w1', vendorId: 'v1', vendorName: 'Northfield Flour Mill',
  number: 'BIL-2026-0001', date: '2026-11-08', dueDate: '2026-11-22', status: 'approved', currency: 'USD',
  amountCents: 64250, lineSumCents: 64250,
  splits: [{ accountId: 'cogs', amountCents: 64250, description: 'Flour' }],
} as unknown as Bill;
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('Bill form reads the books and asks for one short review', () => {
  beforeEach(() => {
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({ bills: [pastBill], vendors, accounts, transactions: [], taxRates: [], inventory: [] });
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('picking a vendor shows the usual account as a suggestion; the button fills the line', async () => {
    const historyBills = [1, 2, 3].map(n => ({
      ...pastBill, id: `old-bill-${n}`, number: `BIL-2026-000${n}`, date: `2026-11-0${n}`,
    }));
    useLedgerStore.setState({ bills: historyBills });
    const saved: BillDraft[] = [];
    render(<BillModal isOpen onClose={() => {}} onSave={bill => { saved.push(bill); }} vendors={vendors} accounts={accounts} />);
    fireEvent.change(input('Vendor'), { target: { value: 'v1' } });
    assert.equal(input('Expense Account').value, '', 'picking the vendor does not fill the account');
    assert.ok(screen.getByText(/Three latest loaded bills agree/), 'the usual account is offered as a suggestion');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use suggested account and labels' })); });
    assert.equal(input('Expense Account').value, 'cogs', 'the button fills the suggested account');
    type(input('Description'), 'Flour');
    type(input(/^Amount \(/), '642.50');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].splits?.[0].accountId, 'cogs');
  });

  test('the review card shows vendor, number, dates, lines, accounts and total; nothing is saved by itself', async () => {
    useLedgerStore.setState({ bills: [pastBill] });
    const saved: BillDraft[] = [];
    render(<BillModal isOpen onClose={() => {}} onSave={bill => { saved.push(bill); }} vendors={vendors} accounts={accounts}
      initialBill={{
        vendorId: 'v2', vendorName: 'Riverbend Dairy', number: 'BIL-2026-0002', date: '2026-11-10', dueDate: '2026-11-24', status: 'pending',
        splits: [{ accountId: 'cogs', description: 'Milk', amountCents: 31875 }],
      }} />);
    const card = screen.getByRole('region', { name: 'Review bill' });
    const text = card.textContent || '';
    for (const expected of ['Riverbend Dairy', 'BIL-2026-0002', '2026-11-10', '2026-11-24', 'Milk', 'Cost of Goods Sold', '$318.75', 'Nothing is saved until you press one of the buttons below.']) {
      assert.ok(text.includes(expected), `the review card shows ${expected}`);
    }
    assert.equal(saved.length, 0, 'the card does not save, approve or pay anything by itself');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    await waitFor(() => assert.equal(saved.length, 1));
  });

  test('a bill that could be the same as one in the books is not recorded until the person says it is different', async () => {
    const saved: BillDraft[] = [];
    render(<BillModal isOpen onClose={() => {}} onSave={bill => { saved.push(bill); }} vendors={vendors} accounts={accounts} />);
    fireEvent.change(input('Vendor'), { target: { value: 'v1' } });
    type(input('Description'), 'Flour');
    type(input(/^Amount \(/), '642.50');
    type(input('Bill Date'), '2026-11-09');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.equal(saved.length, 0, 'nothing is recorded while it may be the same bill');
    const stop = screen.getByText('This could be the same bill').closest('[role="alert"]');
    assert.match(stop?.textContent || '', /BIL-2026-0001/, 'the existing bill is named');
    assert.match(stop?.textContent || '', /Nothing was saved/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'This is a different bill — save it' })); });
    await waitFor(() => assert.equal(saved.length, 1));
  });
});
