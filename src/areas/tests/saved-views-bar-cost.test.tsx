/**
 * #1333 P1.11: the bar of saved views sits on the Dashboard, the Journal Entries and every list with views. It counted
 * every view over every entry each time it was drawn (each key typed in the search box beside it), also where it shows no
 * figures, and made those screens load every invoice and bill for nothing.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import SavedViewsBar from '../components/ui/SavedViewsBar';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useSavedViewsStore } from '../stores/useSavedViewsStore';
import type { ChartAccount, Transaction } from '../types';
import { formatCurrency } from '../lib/moneyFormat';
import { TEST_CURRENCY } from './helpers/testCurrency';

const shows = (text: string | null, minor: number) => assert.ok((text || '').includes(formatCurrency(minor, TEST_CURRENCY)), `${formatCurrency(minor, TEST_CURRENCY)} in: ${text}`);

let reads = 0;
const entry = (id: string, amount: number): Transaction => {
  const tx = { id, date: '2026-05-01', description: 'Consulting', type: 'journal', currency: TEST_CURRENCY, lines: [
    { accountId: 'bank', amountCents: amount }, { accountId: 'fees', amountCents: -amount }] };
  Object.defineProperty(tx, 'status', { enumerable: true, get: () => { reads += 1; return 'posted'; } });
  return tx as unknown as Transaction;
};
const accounts = [{ id: 'bank', code: '1000', name: 'Bank', type: 'asset' }, { id: 'fees', code: '4000', name: 'Fees', type: 'income' }] as unknown as ChartAccount[];
const before = useSavedViewsStore.getState().views;

describe('the saved views bar costs only what it shows', () => {
  beforeEach(() => {
    useDataNeedsStore.setState({ asked: [] });
    useLedgerStore.setState({ accounts, transactions: [entry('t1', 12_345)] });
    useSavedViewsStore.setState({ views: [{ id: 'v1', name: 'Work', isPinned: true, isDefault: false, filter: {} }] as unknown as typeof before });
    reads = 0;
  });
  afterEach(() => { cleanup(); useSavedViewsStore.setState({ views: before }); useLedgerStore.setState({ accounts: [], transactions: [] }); });

  test('names only: no entry is read; and no screen loads invoices or bills for it', async () => {
    await act(async () => { render(<SavedViewsBar compact currentSearchTerm="a" />); });
    assert.ok(screen.getByText('Work'));
    assert.equal(reads, 0);
    assert.deepEqual(useDataNeedsStore.getState().asked, []);
  });

  test('with figures: counted once, not again for every key typed, and again when the books change', async () => {
    let shown!: ReturnType<typeof render>;
    await act(async () => { shown = render(<SavedViewsBar currentSearchTerm="" />); });
    shows(document.body.textContent, 12_345);
    const once = reads;
    assert.ok(once > 0);
    for (const typed of ['c', 'co', 'con']) await act(async () => { shown.rerender(<SavedViewsBar currentSearchTerm={typed} />); });
    assert.equal(reads, once);
    await act(async () => { useLedgerStore.setState({ transactions: [entry('t1', 12_345), entry('t2', 10_000)] }); });
    shows(document.body.textContent, 22_345);
    assert.deepEqual(useDataNeedsStore.getState().asked, []);
  });

  test('the window of all views loads when asked for, opens, and closes', async () => {
    await act(async () => { render(<SavedViewsBar compact />); });
    assert.equal(screen.queryByRole('dialog'), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Manage All Views/ })); });
    const dialog = await screen.findByRole('dialog');
    shows(dialog.textContent, 12_345);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close saved views dialog' })); });
    assert.equal(screen.queryByRole('dialog'), null);
  });
});
