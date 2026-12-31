/**
 * EU-B6 on screen: with two bank accounts the palette never posts "paid 40 gas" from the first one. It asks for the
 * expense account and the bank account, shows both choosers, and the preview names the chosen bank before anything
 * can post. Amounts are in the workspace's currency (the test suite's books currency, yen/KWD runs included).
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CommandPalette from '../components/layout/CommandPalette';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';

afterEach(() => cleanup());

test('EU-B6: two banks — the palette asks which one and previews the chosen bank', async () => {
  const workspace = setComponentWorkspace('owner');
  useLedgerStore.setState({
    baseCurrency: workspace.currency,
    transactions: [],
    accounts: [
      makeChartAccount({ id: 'bank', code: '1000', name: 'Main Bank', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'chase', code: '1010', name: 'Chase Checking', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'fuel', code: '6100', name: 'Fuel', type: 'expense', category: 'Expenses' }),
    ],
  });
  markComponentCollectionsLoaded('bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines');
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'paid 40 gas' } });
  });
  // nothing known about "gas": both choosers are shown, the first bank is not assumed
  assert.ok(screen.getByLabelText('Account for the typed entry'));
  const bankChooser = screen.getByLabelText('Bank, cash or card account for the typed entry') as HTMLSelectElement;
  assert.deepEqual([...bankChooser.options].map(o => o.value), ['', 'bank', 'chase']);
  await act(async () => { fireEvent.change(screen.getByLabelText('Account for the typed entry'), { target: { value: 'fuel' } }); });
  assert.match(screen.getByText(/Which account did the money come from\?/).textContent || '', /more than one bank/);
  await act(async () => { fireEvent.change(screen.getByLabelText('Bank, cash or card account for the typed entry'), { target: { value: 'chase' } }); });
  const preview = screen.getByTestId('typed-entry-preview').textContent || '';
  assert.match(preview, /^Fuel · .+ from Chase Checking$/);
  // Codex on #1122: the chooser stays, so a wrong pick can be corrected before posting
  const stays = screen.getByLabelText('Bank, cash or card account for the typed entry') as HTMLSelectElement;
  assert.equal(stays.value, 'chase');
  await act(async () => { fireEvent.change(stays, { target: { value: 'bank' } }); });
  assert.match(screen.getByTestId('typed-entry-preview').textContent || '', /^Fuel · .+ from Main Bank$/);
});

test('EU-B6: a choice belongs to its draft — new text or closing the palette clears it, so a named account wins', async () => {
  const workspace = setComponentWorkspace('owner');
  useLedgerStore.setState({
    baseCurrency: workspace.currency,
    transactions: [],
    accounts: [
      makeChartAccount({ id: 'bank', code: '1000', name: 'Main Bank', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'chase', code: '1010', name: 'Chase Checking', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'fuel', code: '6100', name: 'Fuel', type: 'expense', category: 'Expenses' }),
    ],
  });
  markComponentCollectionsLoaded('bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines');
  const type = async (text: string) => act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: text } });
  });
  const view = render(<CommandPalette isOpen onClose={() => {}} />);
  await type('paid 40 gas');
  await act(async () => { fireEvent.change(screen.getByLabelText('Bank, cash or card account for the typed entry'), { target: { value: 'bank' } }); });
  await type('paid 40 gas chase');
  assert.equal((screen.getByLabelText('Bank, cash or card account for the typed entry') as HTMLSelectElement).value, 'chase', 'the text names the account; the old pick is gone, and the chooser shows the named one');
  await act(async () => { fireEvent.change(screen.getByLabelText('Account for the typed entry'), { target: { value: 'fuel' } }); });
  assert.match(screen.getByTestId('typed-entry-preview').textContent || '', /^Fuel · .+ from Chase Checking$/);
  // cancel and reopen: nothing chosen carries over
  await type('paid 40 gas');
  await act(async () => { fireEvent.change(screen.getByLabelText('Bank, cash or card account for the typed entry'), { target: { value: 'bank' } }); });
  view.rerender(<CommandPalette isOpen={false} onClose={() => {}} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  view.rerender(<CommandPalette isOpen onClose={() => {}} />);
  await type('paid 40 gas');
  assert.equal((screen.getByLabelText('Bank, cash or card account for the typed entry') as HTMLSelectElement).value, '');
});
