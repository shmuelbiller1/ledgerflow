/** A loss on the P&L must keep the card's label and words readable on the red background. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const accounts = [
  makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'rent', code: '6000', name: 'Rent', type: 'expense', category: 'Operating Expenses' }),
];
const transactions = [
  makeTransaction({ id: 'sale', date: '2026-06-10', status: 'completed', lines: [{ accountId: 'cash', amountCents: 50000 }, { accountId: 'sales', amountCents: -50000 }] } as never),
  makeTransaction({ id: 'rent', date: '2026-06-15', status: 'completed', lines: [{ accountId: 'rent', amountCents: 52000 }, { accountId: 'cash', amountCents: -52000 }] } as never),
];

beforeEach(() => {
  const ws = setComponentWorkspace('owner', 'USD');
  useDataNeedsStore.getState().resetLoaded(ws.id);
  for (const key of ['accounts', 'transactions'] as const) useDataNeedsStore.getState().markLoaded(key);
  useLedgerStore.setState({ accounts, transactions });
  stubFetch(503);
});
afterEach(cleanup);

test('a loss keeps the net profit label, Loss and Entries readable on the red card', async () => {
  await act(async () => { render(<ProfitAndLossView startDate="2026-06-01" endDate="2026-06-30" />); });
  const label = screen.getAllByText('Net profit').find(el => el.tagName === 'P' && el.classList.contains('uppercase'));
  assert.ok(label, 'the net profit card label is shown');
  assert.ok(label!.classList.contains('text-[var(--on-neg)]'), label!.className);
  assert.equal(label!.className.includes('/80'), false, 'the label uses full opacity on the red card');
  const loss = screen.getByText('Loss');
  assert.ok(loss.classList.contains('text-[var(--on-neg)]'), loss.className);
  const entries = label!.closest('div.p-5')?.querySelector('button');
  assert.ok(entries?.classList.contains('text-[var(--on-neg)]'), entries?.className);
});
