import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import FirstWeekChecklist from '../components/dashboard/FirstWeekChecklist';
import { evaluateFirstWeekChecklist, firstWeekStorageKey } from '../lib/firstWeekChecklist';
import { forgetSetupAskedFor, requestSetupReopen } from '../lib/setupReopen';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import type { BankStatementLine, ChartAccount, Customer, Invoice, Payment } from '../types';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
const ws = 'component-workspace';
const account = (overrides: Partial<ChartAccount> = {}): ChartAccount => ({
  id: 'bank-1', uid: 'test-user', workspaceId: ws, code: '1000', name: 'Checking account', type: 'asset',
  subtype: 'checking', balanceCents: 0, ...overrides,
});
const customer = (overrides: Partial<Customer> = {}): Customer => ({
  id: 'customer-1', uid: 'test-user', workspaceId: ws, name: 'Acme', category: 'customer', ...overrides,
} as Customer);
const invoice = (status: Invoice['status'], overrides: Partial<Invoice> = {}): Invoice => ({
  id: 'invoice-1', uid: 'test-user', workspaceId: ws, customerId: 'customer-1', amountCents: 1000,
  dueDate: '2026-12-01', status, ...overrides,
});
const payment = (overrides: Partial<Payment> = {}): Payment => ({
  id: 'payment-1', uid: 'test-user', workspaceId: ws, direction: 'received', contactId: 'customer-1', date: '2026-11-11',
  amountCents: 1000, method: 'bank_transfer', depositAccountId: 'bank-1', allocations: [], unappliedCents: 1000,
  status: 'posted', createdAt: '2026-11-11T12:00:00.000Z', ...overrides,
});
const bankLine = (overrides: Partial<BankStatementLine> = {}): BankStatementLine => ({
  id: 'line-1', uid: 'test-user', workspaceId: ws, date: '2026-11-10', description: 'Deposit',
  amountCents: 1000, status: 'pending', ...overrides,
});

beforeEach(() => {
  setComponentWorkspace();
  globalThis.fetch = (async input => String(input).includes('/rest/v1/')
    ? new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  useLedgerStore.setState({ transactions: [{ id: 'entry-1', workspaceId: ws } as never], accounts: [], customers: [], invoices: [], payments: [], bankLines: [], truncatedCollections: {} });
  useDataNeedsStore.setState({ loadedWorkspaceId: ws, failed: {} });
  markComponentCollectionsLoaded('accounts', 'customers', 'invoices', 'payments', 'bankLines');
  localStorage.removeItem(firstWeekStorageKey('test-user', ws));
  localStorage.removeItem(`${firstWeekStorageKey('test-user', ws)}:pnl`);
  localStorage.removeItem(`${firstWeekStorageKey('test-user', ws)}:fresh`);
});

afterEach(async () => {
  cleanup();
  forgetSetupAskedFor();
  globalThis.fetch = realFetch;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function evaluate(overrides: Partial<Parameters<typeof evaluateFirstWeekChecklist>[0]> = {}) {
  return evaluateFirstWeekChecklist({ workspaceId: ws, accounts: [], customers: [], invoices: [], payments: [], bankLines: [], profitAndLossVisited: false, ...overrides });
}

describe('N-1 first-week checklist signals', () => {
  test('workspace-scoped cash/bank account and saved customer are the only matching records', () => {
    const result = evaluate({
      accounts: [account({ name: 'Petty cash', subtype: 'cash' }), account({ id: 'bank-2', workspaceId: 'other-books' })],
      customers: [customer({ workspaceId: 'other-books' })],
    });
    assert.equal(result.find(step => step.id === 'bank')?.done, false, 'petty cash is not a bank account and other books are excluded');
    assert.equal(result.find(step => step.id === 'customer')?.done, false, 'other books are excluded');
  });

  test('a bank account, a saved customer, and an issued invoice count, but a draft or void invoice does not', () => {
    assert.equal(evaluate({ accounts: [account()], customers: [customer()], invoices: [invoice('draft'), invoice('void', { id: 'void' })] }).filter(step => step.done).length, 2);
    assert.equal(evaluate({ invoices: [invoice('sent')] }).find(step => step.id === 'invoice')?.done, true);
    assert.equal(evaluate({ invoices: [invoice('paid')] }).find(step => step.id === 'invoice')?.done, true);
  });

  test('only a posted customer receipt counts as a recorded payment', () => {
    for (const row of [payment({ status: 'draft' }), payment({ status: 'void' }), payment({ direction: 'made' }), payment({ workspaceId: 'other-books' })]) {
      assert.equal(evaluate({ payments: [row] }).find(step => step.id === 'payment')?.done, false);
    }
    assert.equal(evaluate({ payments: [payment()] }).find(step => step.id === 'payment')?.done, true);
  });

  test('the report step reflects the explicit report action, independently of accounting records', () => {
    assert.equal(evaluate({ profitAndLossVisited: false }).find(step => step.id === 'profit-and-loss')?.done, false);
    assert.equal(evaluate({ profitAndLossVisited: true }).find(step => step.id === 'profit-and-loss')?.done, true);
  });

  test('EU-A3: an imported bank line ticks its own step — the account alone does not', () => {
    assert.equal(evaluate({ accounts: [account()] }).find(step => step.id === 'bank-line')?.done, false,
      'a bank account is not a statement import');
    assert.equal(evaluate({ bankLines: [bankLine()] }).find(step => step.id === 'bank-line')?.done, true);
    assert.equal(evaluate({ bankLines: [bankLine({ workspaceId: 'other-books' })] }).find(step => step.id === 'bank-line')?.done, false,
      'another workspace’s lines are excluded');
  });
});

describe('N-1 first-week checklist UI', () => {
  test('shows actionable incomplete steps and updates from saved workspace records', async () => {
    render(<FirstWeekChecklist />);
    assert.ok(screen.getByRole('heading', { name: 'Set up your books, step by step' }));
    assert.ok(screen.getByText('Setup: 0 of 8 done — Show'));
    fireEvent.click(screen.getByText('Setup: 0 of 8 done — Show'));
    assert.ok(screen.getByRole('button', { name: 'Open Customers' }));
    await act(async () => {
      useLedgerStore.setState({
        accounts: [account()], customers: [customer()], invoices: [invoice('sent')], payments: [payment()],
        bankLines: [bankLine()],
      });
    });
    assert.match(screen.getByText('6 of 8 steps complete').textContent || '', /6 of 8/);
    fireEvent.click(screen.getByRole('button', { name: 'Not needed' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open profit and loss' })); });
    assert.equal(useUIStore.getState().activeTab, 'reports');
    assert.equal(useUIStore.getState().activeReportTab, 'pnl');
    assert.equal(screen.queryByRole('heading', { name: 'Set up your books, step by step' }), null, 'all completed steps clear the checklist');
    assert.equal(localStorage.getItem(`${firstWeekStorageKey('test-user', ws)}:pnl`), 'visited');
  });

  test('hiding the checklist is persisted per user and workspace', async () => {
    render(<FirstWeekChecklist />);
    fireEvent.click(screen.getByText('Setup: 0 of 8 done — Show'));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the setup list' }));
    assert.equal(screen.queryByRole('heading', { name: 'Set up your books, step by step' }), null);
    assert.equal(localStorage.getItem(firstWeekStorageKey('test-user', ws)), 'dismissed');
    assert.notEqual(firstWeekStorageKey('test-user', ws), firstWeekStorageKey('other-user', ws));
    assert.notEqual(firstWeekStorageKey('test-user', ws), firstWeekStorageKey('test-user', 'other-books'));
  });

  test('a failed document read reports uncertainty and retries instead of treating the list as empty', async () => {
    render(<FirstWeekChecklist />);
    await act(async () => { useDataNeedsStore.getState().markFailed('payments', 'offline'); });
    assert.match(screen.getByRole('alert').textContent || '', /progress is not shown/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry checklist' }));
    assert.equal(useDataNeedsStore.getState().failed.payments, undefined);
  });

  test('guest preview does not present sample records as a real first-week checklist', () => {
    useAuthStore.setState({ isGuest: true, user: null });
    render(<FirstWeekChecklist />);
    assert.equal(screen.queryByRole('heading', { name: 'Set up your books, step by step' }), null);
  });

  test('new books start with the question what to do first and an open list; with work in them it is one line', () => {
    useLedgerStore.setState({ transactions: [] });
    const first = render(<FirstWeekChecklist />);
    assert.ok(screen.getByRole('heading', { name: 'What do you want to do?' }));
    assert.equal(first.container.querySelector('details')!.open, true);
    first.unmount();
    useLedgerStore.setState({ transactions: [{ id: 'entry-1', workspaceId: ws } as never] });
    const second = render(<FirstWeekChecklist />);
    assert.equal(screen.queryByRole('heading', { name: 'What do you want to do?' }), null);
    assert.equal(second.container.querySelector('details')!.open, false);
  });

  test('only who may set up the books sees the accounts and the opening balances', () => {
    for (const [role, total] of [['owner', 8], ['accountant', 8], ['bookkeeper', 6], ['viewer', 6]] as const) {
      setComponentWorkspace(role);
      render(<FirstWeekChecklist />);
      assert.ok(screen.getByText(`Setup: 0 of ${total} done — Show`), role);
      assert.equal(Boolean(screen.queryByText("Bring in last year's numbers")), total === 8, role);
      cleanup();
    }
  });

  test('opening balances open inside the list; "Not needed" counts the step and stays, and the button stays too', () => {
    render(<FirstWeekChecklist />);
    fireEvent.click(screen.getByRole('button', { name: 'Not needed' }));
    assert.ok(screen.getByText('Not needed here'));
    assert.ok(screen.getByText('1 of 8 steps complete'));
    cleanup();
    render(<FirstWeekChecklist />);
    assert.ok(screen.getByText('1 of 8 steps complete'), 'kept for the next visit');
    fireEvent.click(screen.getByRole('button', { name: 'Add opening balances' }));
    assert.ok(screen.getByRole('heading', { name: 'Opening balances' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.ok(screen.getByRole('button', { name: 'Add opening balances' }));
  });

  test('SF-08: a finished list asked for by hand comes back, so a step marked "Not needed" can still be done', () => {
    useLedgerStore.setState({ accounts: [account()], customers: [customer()], invoices: [invoice('sent')], payments: [payment()], bankLines: [bankLine()] });
    localStorage.setItem(`${firstWeekStorageKey('test-user', ws)}:pnl`, 'visited');
    localStorage.setItem(`${firstWeekStorageKey('test-user', ws)}:fresh`, 'yes');
    render(<FirstWeekChecklist />);
    assert.equal(screen.queryByText('8 of 8 steps complete'), null);
    act(() => requestSetupReopen('test-user', ws));
    assert.ok(screen.getByText('8 of 8 steps complete'));
    cleanup();
    render(<FirstWeekChecklist />); // asked for on another page: the Overview opens afterwards
    fireEvent.click(screen.getByRole('button', { name: 'Add opening balances' }));
    assert.ok(screen.getByRole('heading', { name: 'Opening balances' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the setup list' }));
    cleanup();
    render(<FirstWeekChecklist />);
    assert.equal(screen.queryByText('8 of 8 steps complete'), null);
  });

  test('saved opening balances tick the step without any mark of the person', () => {
    const steps = evaluate({ setup: { openingRecorded: true, startsFresh: false } });
    assert.deepEqual(steps.slice(0, 2).map(step => [step.id, step.done, Boolean(step.skipped)]), [['accounts', false, false], ['opening', true, false]]);
    assert.equal(evaluate().some(step => step.id === 'opening'), false);
  });
});
