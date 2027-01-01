/** Step 17: a waiting bank line can go to one account with Categorize, without typing the whole amount again. */
import { stubBankPageFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { BankStatementLine } from '../types';
import { makeChartAccount } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney } from './helpers/currencyExpectations';

const accounts = [
  makeChartAccount({ id: 'bank', code: '1010', name: 'Operating Account', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'fees', code: '6100', name: 'Bank Fees', type: 'expense', category: 'Fees' }),
  makeChartAccount({ id: 'equity', code: '3000', name: "Owner's Equity", type: 'equity', category: 'Equity' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Product Sales', type: 'income', category: 'Sales' }),
];

const line = (overrides: Partial<BankStatementLine>): BankStatementLine => ({
  id: 'line', workspaceId: 'component-workspace', date: '2026-11-15', description: '',
  amountCents: 0, status: 'pending', accountId: 'bank', ...overrides,
} as BankStatementLine);

const feeLine = line({
  id: 'bl-fee', description: 'MONTHLY ACCOUNT FEE', amountCents: -2500,
  suggestion: { accountId: 'fees', accountName: 'Bank Fees', tags: [], dimensions: {}, ruleIds: ['rule-fee'] },
});
const ownerLine = line({ id: 'bl-owner', description: 'OWNER CAPITAL DEPOSIT', amountCents: 500000 });

const click = (el: Element) => act(async () => { fireEvent.click(el); });
let calls: ReturnType<typeof stubBankPageFetch>;

const openCategorize = async (description: string) => {
  const row = screen.getByText(description).closest('[data-bank-line-id]') as HTMLElement;
  await click(within(row).getByRole('button', { name: 'Categorize' }));
  return screen.getByRole('dialog', { name: 'Categorize this bank line' });
};

beforeEach(() => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
  useUIStore.setState({ activeTab: 'reconciliation' });
  useLedgerStore.setState({ accounts, transactions: [], bankLines: [feeLine, ownerLine], autoRules: [] } as never);
  calls = stubBankPageFetch(200, { status: 'success', data: {} });
});
afterEach(() => cleanup());

describe('Step 17: single-account Categorize on a waiting bank line', () => {
  test('shows the saved rule account and full line amount, and posts the line once', async () => {
    render(<Reconciliation />);
    const dialog = await openCategorize('MONTHLY ACCOUNT FEE');
    const account = within(dialog).getByLabelText('Account for this line') as HTMLSelectElement;
    assert.equal(account.value, 'fees', 'the saved rule suggestion is offered, not guessed');
    assert.ok(within(dialog).getByText('Suggested by your bank rules. Check it or change it.'));
    assert.ok(within(dialog).getByText(`Amount: ${expectedMoney(2500).replace(/\u00a0/g, ' ')}`));
    assert.equal(within(dialog).queryByLabelText('Amount for line 1'), null, 'the full line amount is not typed again');

    fireEvent.change(within(dialog).getByLabelText('Memo'), { target: { value: 'Monthly account fee' } });
    const form = dialog.querySelector('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    await waitFor(() => assert.equal(calls.length, 1, 'a second submit cannot post the same line twice'));
    assert.equal(calls[0].url, '/api/v1/transactions/bank-lines/bl-fee/split');
    assert.deepEqual(calls[0].body, {
      workspaceId: 'component-workspace', bankAccountId: 'bank',
      splits: [{ accountId: 'fees', amountCents: 2500, description: 'Monthly account fee' }],
    });
  });

  test('does not guess an account when there is no saved rule and asks before posting', async () => {
    render(<Reconciliation />);
    const dialog = await openCategorize('OWNER CAPITAL DEPOSIT');
    const account = within(dialog).getByLabelText('Account for this line') as HTMLSelectElement;
    assert.equal(account.value, '', 'no account is chosen for the person');
    const submit = within(dialog).getByRole('button', { name: 'Categorize' });
    await click(submit);
    assert.equal(calls.length, 0, 'nothing is posted until the person chooses an account');

    fireEvent.change(account, { target: { value: 'equity' } });
    await click(submit);
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0].body, {
      workspaceId: 'component-workspace', bankAccountId: 'bank',
      splits: [{ accountId: 'equity', amountCents: 500000 }],
    });
  });
});
