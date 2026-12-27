/**
 * The list, its order, its files and the rules learned from it say what an entry was for, wherever the bank's line stands.
 * Imports and hand-made entries write the bank first as often as last; reading "the first line" made half of them "Checking".
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { categoryLine, linesOnAccount, whatEntriesAreFor } from '../areas/accounting/domain/accountForEntry';
import TransactionRow from '../components/transactions/TransactionRow';
import { createEntryActions } from '../hooks/transactionActions/entryActions';
import { useLedgerComputation } from '../hooks/useLedgerComputation';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Transaction } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }), makeChartAccount({ id: 'save', code: '1010', name: 'Savings', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', code: '1200', name: 'Receivables', type: 'asset', category: 'Accounts Receivable' }), makeChartAccount({ id: 'loan', code: '2700', name: 'Van loan', type: 'liability', category: 'Long-term Liability' }),
  makeChartAccount({ id: 'fuel', code: '6200', name: 'Fuel', type: 'expense' }), makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense' }),
  makeChartAccount({ id: 'interest', code: '6900', name: 'Interest', type: 'expense' }), makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income' }),
];
const entry = (id: string, lines: Array<[string, number, Record<string, string>?]>) => makeTransaction({
  id, date: '2026-05-01', description: `Entry ${id}`, status: 'completed', totalAmountCents: 1000,
  lines: lines.map(([accountId, amountCents, dimensions]) => ({ accountId, accountName: 'Old name', amountCents, ...(dimensions ? { dimensions } : {}) })),
});
const fuel = entry('fuel', [['bank', -1000], ['fuel', 1000]]);
const loan = entry('loan', [['bank', -1000], ['loan', 800], ['interest', 200]]);
const invoice = entry('invoice', [['ar', 1000], ['sales', -1000]]);
const paid = entry('paid', [['bank', 1000], ['ar', -1000]]);
const moved = entry('moved', [['bank', -1000], ['save', 1000]]);

const realFetch = globalThis.fetch;
beforeEach(() => { setComponentWorkspace('owner'); useLedgerStore.setState({ accounts, transactions: [], autoRules: [], lockDate: null }); });
afterEach(() => { globalThis.fetch = realFetch; cleanup(); });

test('an entry says every account it was for, by its name today, and its bank only when there is nothing else', () => {
  const said = [fuel, loan, invoice, paid, moved].map(whatEntriesAreFor(accounts).text);
  assert.deepEqual(said, ['Fuel', 'Van loan; Interest', 'Sales', 'Receivables', 'Checking; Savings']);
});

test('the list is ordered by what its rows say, for the account and for a class on any line', () => {
  const order = (key: string, entries: Transaction[]) => renderHook(() => useLedgerComputation(entries, null, '', accounts, { key, direction: 'asc' })).result.current.smartFilteredTransactions.map(t => t.id);
  assert.deepEqual(order('category', [loan, invoice, moved, fuel, paid]), ['moved', 'fuel', 'paid', 'invoice', 'loan']);
  const north = entry('north', [['bank', -1000], ['fuel', 1000, { class: 'North' }]]), east = entry('east', [['bank', -1000], ['fuel', 1000, { class: 'East' }]]);
  assert.deepEqual(order('class', [north, east]), ['east', 'north']);
});

test('an invoice\'s row shows the sale, not the customer\'s debt', () => {
  render(<TransactionRow tx={{ ...invoice, balanceCents: 0 }} isSelected={false} isSetA={false} isSetB={false} isFocused={false} isEven focusedField={null} onToggleSelection={() => {}} onVoid={() => {}} onUpdate={() => {}}
    onCreateRule={() => {}} onProjectClick={() => {}} onSplit={() => {}} formatCurrency={c => String(c)} gridColumns="1fr" />);
  assert.ok(screen.getAllByTitle('Sales · Receivables').length);
});

test('a rule is made for the account an entry was for, never for its bank, and for none when it was for several', () => {
  assert.equal(categoryLine(fuel, accounts)?.accountId, 'fuel');
  assert.equal(categoryLine(moved, accounts), undefined);
  // the sweep puts an account on the side that waits, though the bank's line is first
  const waits = entry('waits', [['bank', -1000], ['uncategorized', 1000]]);
  assert.deepEqual(linesOnAccount(waits, { id: 'rent', name: 'Rent' }, accounts)?.map(l => l.accountId), ['bank', 'rent']);
});

test('changing an entry teaches the program its account, not the bank it was paid from', async () => {
  const learned: string[] = [], tx = { ...fuel, workspaceId: 'A' };
  useAuthStore.setState({ currentWorkspaceId: 'A' });
  useLedgerStore.setState({ transactions: [tx] });
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  const actions = createEntryActions({ user: { uid: 'u1', getIdToken: async () => 't' }, currentWorkspaceId: 'A', accounts, setTransactions: useLedgerStore.getState().setTransactions, setIsSyncing: () => {}, recordAudit: async () => {}, isPeriodLocked: () => false } as never,
    { recordRulePattern: async (_words: string, accountId: string) => { learned.push(accountId); }, balanceTransactionLines: (l: unknown) => l } as never, { handleAddRule: async () => {} } as never);
  const lines = tx.lines.map(l => ({ ...l, description: 'Pump House', ...(l.accountId === 'fuel' ? { accountId: 'rent', accountName: 'Rent' } : { accountName: 'Checking' }) }));
  assert.equal(await actions.handleUpdateTransaction('fuel', { lines }), true);
  assert.deepEqual(learned, ['rent']);
});
