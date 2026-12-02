import { stubFetch } from './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, act, within } from '@testing-library/react';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Transaction } from '../types';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

function setup(homeCurrency = 'USD', overrides: Partial<Transaction> = {}) {
  stubFetch(200, []); setComponentWorkspace('owner', homeCurrency);
  useLedgerStore.setState({ dimensionNodes: [], projects: [] });
  const accounts = [
    makeChartAccount({ id: 'bank', workspaceId: 'component-workspace', name: 'Bank', type: 'asset' }),
    makeChartAccount({ id: 'ar', workspaceId: 'component-workspace', name: 'Receivable', type: 'asset' }),
    makeChartAccount({ id: 'fx', workspaceId: 'component-workspace', name: 'Realized exchange gain/loss', type: 'income' }),
    makeChartAccount({ id: 'other', workspaceId: 'other-workspace', name: 'Another book account', type: 'income' }),
    makeChartAccount({ id: 'archived', workspaceId: 'component-workspace', name: 'Archived gain/loss', type: 'income', isArchived: true }),
  ];
  const transaction = makeTransaction({ id: 'mixed-rates', workspaceId: 'component-workspace', status: 'pending', description: 'Foreign settlement',
    currency: 'EUR', originalCurrency: 'EUR', exchangeRate: 1.08,
    lines: [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1 }], ...overrides });
  return { accounts, transaction };
}

for (const [currency, amounts, difference] of [['USD', [10800, -11000, 200], '$2.00'], ['JPY', [108, -110, 2], '¥2'], ['KWD', [108000, -110000, 2000], 'KWD\u00a02.000']] as const) {
  test(`${currency}: choosing an account and approving the preview saves one explicit balancing line`, async () => {
    const { accounts, transaction } = setup(currency);
    const original = structuredClone(transaction);
    const updates: Partial<Transaction>[] = []; let closed = 0;
    render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => { closed++; }}
      onUpdate={async (_id, update) => { updates.push(update); return true; }} />);
    const region = screen.getByRole('region', { name: 'Review exchange difference' });
    assert.ok(region.textContent?.includes(difference));
    assert.equal(within(region).queryByRole('option', { name: 'Another book account' }), null);
    const save = screen.getByRole('button', { name: 'Record synchronized changes' });
    await act(async () => { fireEvent.click(save); });
    assert.equal(updates.length, 0, 'there is no implicit adjustment');
    fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
    assert.equal(updates.length, 0, 'choosing an account is not approval or posting');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
    await act(async () => { fireEvent.click(save); });
    await waitFor(() => assert.equal(updates.length, 1));
    assert.equal(updates[0].currency, currency);
    assert.equal(updates[0].originalCurrency, 'EUR');
    assert.equal(updates[0].totalAmountCents, -amounts[1]);
    assert.deepEqual(updates[0].lines?.map(line => line.amountCents), amounts);
    assert.deepEqual(updates[0].lines?.map(line => line.baseAmountCents), amounts);
    assert.equal(updates[0].lines?.[2].accountId, 'fx');
    assert.deepEqual((updates[0].metadata?.exchangeDifference as { sourceLines: unknown[] }).sourceLines, [
      { accountId: 'bank', currency: 'EUR', amountCents: 10000, exchangeRate: 1.08 },
      { accountId: 'ar', currency: 'EUR', amountCents: -10000, exchangeRate: 1.1 },
    ]);
    assert.equal(closed, 1); assert.deepEqual(transaction, original);
  });
}

test('changing the draft invalidates approval; refusal preserves the reviewed draft and Cancel writes nothing', async () => {
  const { accounts, transaction } = setup(); let calls = 0;
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={async () => { calls++; return false; }} />);
  fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
  let approve = screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }) as HTMLInputElement;
  fireEvent.click(approve);
  fireEvent.change(screen.getByLabelText('Amount for line 1'), { target: { value: '200' } });
  fireEvent.change(screen.getByLabelText('Amount for line 2'), { target: { value: '-200' } });
  approve = screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }) as HTMLInputElement;
  assert.equal(approve.checked, false);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' })); });
  assert.equal(calls, 0);
  fireEvent.click(approve);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' })); });
  assert.equal(calls, 1);
  assert.ok(screen.getByRole('region', { name: 'Review exchange difference' }));
  assert.equal((screen.getByLabelText('Amount for line 1') as HTMLInputElement).value, '200.00');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.equal(calls, 1);
});

test('switching workspaces invalidates review and prevents an old-entry write', async () => {
  const { accounts, transaction } = setup(); let calls = 0;
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={async () => { calls++; }} />);
  fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' })); });
  assert.equal(calls, 0);
});

test('document-backed entries do not offer draft exchange-difference assistance', () => {
  const { accounts, transaction } = setup('USD', { metadata: { invoiceId: 'invoice-1' } });
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}} onUpdate={() => { throw new Error('must not write'); }} />);
  assert.equal(screen.queryByRole('region', { name: 'Review exchange difference' }), null);
});


test('viewers cannot request an adjustment or save an entry', async () => {
  const { accounts, transaction } = setup(); let calls = 0;
  setComponentWorkspace('viewer', 'USD');
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={() => { calls++; }} />);
  assert.equal(screen.queryByRole('region', { name: 'Review exchange difference' }), null);
  assert.equal((screen.getByRole('button', { name: 'Record synchronized changes' }) as HTMLButtonElement).disabled, true);
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  await act(async () => {});
  assert.equal(calls, 0);
});


test('a pending reviewed save cannot be duplicated with Ctrl+Enter; a network refusal retains the draft', async () => {
  const { accounts, transaction } = setup(); let calls = 0;
  let refuse!: (error: Error) => void;
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={async () => { calls++; return new Promise<boolean>((_resolve, reject) => { refuse = reject; }); }} />);
  fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
  fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' }));
  await waitFor(() => assert.ok(refuse));
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
  assert.equal(calls, 1);
  await act(async () => { refuse(new Error('Server refused this posting')); });
  assert.ok(screen.getByRole('button', { name: 'Record synchronized changes' }));
  assert.equal((screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }) as HTMLInputElement).checked, true);
  assert.equal((screen.getByLabelText('Amount for line 1') as HTMLInputElement).value, '100.00');
});

test('CUR-3: the exchange-difference line takes the labels the source lines share; a change needs approval again and is saved', async () => {
  const { accounts, transaction } = setup('USD', {
    lines: [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08, class: 'Ops' }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1, class: 'Ops' }],
  });
  const updates: Partial<Transaction>[] = [];
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={async (_id, update) => { updates.push(update); return true; }} />);
  const classField = screen.getByLabelText('Class for the exchange-difference line') as HTMLInputElement;
  assert.equal(classField.value, 'Ops', 'prefilled with what both source lines agree on');
  fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
  fireEvent.change(classField, { target: { value: 'Admin' } });
  const approve = screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }) as HTMLInputElement;
  assert.equal(approve.checked, false, 'a label change needs the line approved again');
  fireEvent.click(approve);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' })); });
  await waitFor(() => assert.equal(updates.length, 1));
  const fxLine = updates[0].lines?.[2];
  assert.equal(fxLine?.accountId, 'fx');
  assert.equal(fxLine?.class, 'Admin');
});

test('a header project typed after approval asks for the difference to be approved again, and the saved line carries it', async () => {
  const { accounts, transaction } = setup(); const saved: Partial<Transaction>[] = [];
  render(<TransactionEditModal isOpen transaction={transaction} accounts={accounts} onClose={() => {}}
    onUpdate={async (_id, update) => { saved.push(update); return true; }} />);
  fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
  fireEvent.change(screen.getByLabelText('Custom Project Code'), { target: { value: 'P1' } });
  const approve = screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }) as HTMLInputElement;
  assert.equal(approve.checked, false, 'the project the review did not show must be approved');
  fireEvent.click(approve);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record synchronized changes' })); });
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].lines?.map(line => line.project), ['P1', 'P1', 'P1'], 'source lines and the difference line share the project');
});
