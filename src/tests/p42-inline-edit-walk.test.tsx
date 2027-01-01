/**
 * P4.2 inline edit walk: a negative item price is refused beside the field, and deleting a draft
 * bill acts at once with Undo (no question).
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
import { setUndoWindowForTests, undoDelete } from '../lib/undoableDelete';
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
  afterEach(() => { cleanup(); window.confirm = realConfirm; setUndoWindowForTests(null); });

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

  test('deleting a draft bill needs no question and offers Undo', async () => {
    setUndoWindowForTests(200);
    const confirmCalls: string[] = [];
    window.confirm = (message?: string) => { confirmCalls.push(String(message)); return false; };
    stubFetchWithBodies(200, {});
    const draft = {
      id: 'd1', number: 'B-9', vendorId: 'v1', vendorName: 'North', date: '2026-12-01', dueDate: '2026-12-15',
      amountCents: 1200, amountPaidCents: 0, status: 'draft', currency: 'USD', exchangeRate: 1, items: [],
    } as unknown as Bill;
    useLedgerStore.setState({ bills: [draft], vendors: [], payments: [] });
    render(<Purchases />);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for bill B-9' }));
    const del = await screen.findByRole('menuitem', { name: 'Delete draft bill B-9' });
    fireEvent.click(del);
    await waitFor(() => assert.equal(useLedgerStore.getState().bills.length, 0));
    assert.equal(confirmCalls.length, 0, 'deleting a draft bill acts at once with Undo, no question');
    assert.equal(undoDelete('bills/d1'), true);
    await waitFor(() => assert.equal(useLedgerStore.getState().bills.length, 1));
  });
});
