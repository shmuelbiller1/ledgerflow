/**
 * P4.2 inline edit walk: a negative item price is refused beside the field, and deleting a draft
 * bill asks first and names the bill.
 */
import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Inventory from '../components/inventory/Inventory';
import Purchases from '../components/purchases/Purchases';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { inlineEditName } from './helpers/inlineEditName';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { Bill, InventoryItem } from '../types';

const item: InventoryItem = {
  id: 'item1', uid: 'u', workspaceId: 'component-workspace', name: 'Chair', sku: 'CH',
  reorderPoint: 0, createdAt: '', unitPriceCents: 1000, unitCostCents: 500, quantityAtHand: 0,
};

describe('P4.2 inline edit walk', () => {
  const realConfirm = window.confirm;
  beforeEach(() => {
    useUIStore.setState({ language: 'en' });
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('inventory', 'bills', 'vendors', 'vendorCredits', 'payments', 'accounts', 'taxRates', 'invoices', 'customers');
  });
  afterEach(() => { cleanup(); window.confirm = realConfirm; });

  test('a negative item price shows a plain message and does not save', async () => {
    const calls = stubFetchWithBodies(200, [{ id: item.id, data: item }]);
    useLedgerStore.setState({ inventory: [item] });
    render(<Inventory />);
    assert.ok(await screen.findByText('Chair'));
    fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Price of Chair') }));
    const box = screen.getByLabelText('Price of Chair', { exact: true });
    fireEvent.change(box, { target: { value: '-5' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    assert.match(screen.getByRole('alert').textContent || '', /A price is zero or more/);
    assert.equal(useLedgerStore.getState().inventory[0].unitPriceCents, 1000);
    assert.equal(calls.filter(c => c.url.includes('/commands/')).length, 0);
  });

  test('deleting a draft bill asks first and names the bill; cancel keeps it', async () => {
    const confirmCalls: string[] = [];
    let answer = false;
    window.confirm = (message?: string) => { confirmCalls.push(String(message)); return answer; };
    stubFetchWithBodies(200, {});
    const draft = {
      id: 'd1', number: 'B-9', vendorId: 'v1', vendorName: 'North', date: '2026-12-01', dueDate: '2026-12-15',
      amountCents: 1200, amountPaidCents: 0, status: 'draft', currency: 'USD', exchangeRate: 1, items: [],
    } as unknown as Bill;
    useLedgerStore.setState({ bills: [draft], vendors: [], payments: [] });
    render(<Purchases />);
    const del = await screen.findByRole('button', { name: 'Delete draft bill B-9' });
    fireEvent.click(del);
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /Delete .*B-9.*North/);
    assert.equal(useLedgerStore.getState().bills.length, 1, 'cancel leaves the draft in place');
    assert.ok(screen.getByRole('button', { name: 'Delete draft bill B-9' }));
    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Delete draft bill B-9' }));
    await waitFor(() => assert.equal(useLedgerStore.getState().bills.length, 0));
  });
});
