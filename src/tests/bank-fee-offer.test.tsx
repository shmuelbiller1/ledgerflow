/**
 * Step 4 later part: a clear bank-fee line offers once to add a Bank Fees account or use an
 * existing one, and to add a rule for next month's fee. Nothing is saved before the person
 * confirms, and the separate Create entry button still posts the entry to the chosen account.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import type { BankStatementLine } from '../types';
import { makeChartAccount } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { FetchCall } from './helpers/dom';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'platform', name: 'Platform Fees (Shopify/Stripe)', code: '5200', type: 'expense', category: 'Fees' }),
  makeChartAccount({ id: 'rent', name: 'Rent', code: '6000', type: 'expense', category: 'Expenses' }),
];
const line = (overrides: Partial<BankStatementLine>): BankStatementLine => ({
  id: 'b', workspaceId: 'component-workspace', date: '2026-10-20', description: '', amountCents: 0, status: 'pending', accountId: 'bank', ...overrides,
} as BankStatementLine);
const bankLines = [
  line({ id: 'fee', description: 'MONTHLY ACCOUNT FEE', amountCents: -1500 }),
  line({ id: 'supplies', description: 'OFFICE SUPPLIES', amountCents: -2500 }),
  line({ id: 'interest', description: 'LOAN INTEREST PAID', amountCents: -50000 }),
];
let calls: FetchCall[] = [];

function stubServer() {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.includes('/bank-lines/matches')) return Response.json({ matches: [] });
    calls.push({ url, method, body });
    if (url.endsWith('/api/v1/commands/chartaccount.create')) {
      const payload = body as { workspaceId: string; input: { code: string; name: string; type: string } };
      return Response.json({ status: 'success', command: 'chartaccount.create', data: { id: 'new-fee', code: payload.input.code, name: payload.input.name, created: true }, replayed: false });
    }
    if (url.endsWith('/api/v1/commands/autorule.create')) {
      const payload = body as { workspaceId: string; input: { rule: Record<string, unknown> } };
      return Response.json({ status: 'success', command: 'autorule.create', data: { rule: { id: 'rule-fee', ...payload.input.rule, workspaceId: payload.workspaceId } }, replayed: false });
    }
    if (url.includes('/api/v1/transactions/reconcile')) return Response.json({ status: 'ok' });
    return Response.json({});
  }) as typeof fetch;
}
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const commandCalls = (name: string) => calls.filter(call => call.url.endsWith(`/api/v1/commands/${name}`));
const reconcileCalls = () => calls.filter(call => call.url.includes('/api/v1/transactions/reconcile'));
const offerGroup = () => screen.queryByRole('group', { name: 'This looks like a bank fee' });

beforeEach(() => {
  window.localStorage.clear();
  stubServer();
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts', 'customers', 'vendors');
  useLedgerStore.setState({ accounts, transactions: [], bankLines, autoRules: [], customers: [], vendors: [] });
});
afterEach(() => cleanup());

test('a clear bank fee offers a Bank Fees account and a rule; nothing is saved until the person confirms', async () => {
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  const offer = offerGroup();
  assert.ok(offer, 'the fee offer is shown for a small negative line whose description says fee');
  assert.match(offer.textContent || '', /Add a Bank Fees account, or use an existing account/);
  assert.match(offer.textContent || '', /Add a rule for next month's fee/);
  assert.equal((screen.getByLabelText('Account') as HTMLSelectElement).value, 'platform', 'the account is not guessed or changed before confirmation');
  assert.equal(commandCalls('chartaccount.create').length, 0, 'no account is added by opening the offer');
  assert.equal(commandCalls('autorule.create').length, 0, 'no rule is added by opening the offer');

  await act(async () => { fireEvent.change(screen.getByLabelText('Account code'), { target: { value: '6100' } }); });
  assert.equal(commandCalls('chartaccount.create').length, 0, 'typing a code saves nothing yet');
  assert.equal(commandCalls('autorule.create').length, 0, 'typing a code saves no rule yet');

  await click(screen.getByRole('button', { name: 'Add account and add rule' }));
  await waitFor(() => assert.equal(commandCalls('chartaccount.create').length, 1));
  const accountInput = (commandCalls('chartaccount.create')[0].body as { input: Record<string, unknown> }).input;
  assert.deepEqual(accountInput, { code: '6100', name: 'Bank Fees', type: 'expense', category: 'Expenses' });
  await waitFor(() => assert.equal(commandCalls('autorule.create').length, 1));
  const rule = (commandCalls('autorule.create')[0].body as { input: { rule: { condition: unknown; action: unknown } } }).input.rule;
  assert.deepEqual(rule.condition, { descriptionContains: 'MONTHLY ACCOUNT FEE' });
  assert.deepEqual(rule.action, { type: 'categorize', targetAccountId: 'new-fee', targetCategory: 'Bank Fees' });
  assert.equal(reconcileCalls().length, 0, 'the offer does not post the entry');

  await waitFor(() => assert.equal((screen.getByLabelText('Account') as HTMLSelectElement).value, 'new-fee'));
  assert.equal(offerGroup(), null, 'the offer closes after the person confirms');
  await click(screen.getByRole('button', { name: 'Create entry' }));
  await waitFor(() => assert.equal(reconcileCalls().length, 1));
  const operations = (reconcileCalls()[0].body as { operations: Array<{ type: string; data: { lines: Array<{ accountId: string }> } }> }).operations;
  assert.equal(operations.find(op => op.type === 'createTransaction')!.data.lines[0].accountId, 'new-fee');
});

test('when the account was saved and the rule failed, a retry adds only the rule', async () => {
  const base = globalThis.fetch;
  let ruleAttempts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/commands/autorule.create')) {
      ruleAttempts++;
      if (ruleAttempts === 1) return Response.json({ error: 'Temporary failure' }, { status: 500 });
    }
    return base(input, init);
  }) as typeof fetch;
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  await act(async () => { fireEvent.change(screen.getByLabelText('Account code'), { target: { value: '6100' } }); });
  await click(screen.getByRole('button', { name: 'Add account and add rule' }));
  await waitFor(() => assert.equal(commandCalls('chartaccount.create').length, 1));
  await waitFor(() => assert.equal(ruleAttempts, 1));
  assert.ok(offerGroup(), 'the offer stays open while the rule is missing');
  await click(screen.getByRole('button', { name: 'Add account and add rule' }));
  await waitFor(() => assert.equal(ruleAttempts, 2));
  await waitFor(() => assert.equal(offerGroup(), null));
  assert.equal(commandCalls('chartaccount.create').length, 1, 'the account already created is reused, not added again');
  const rule = (commandCalls('autorule.create')[0].body as { input: { rule: { action: { targetAccountId: string } } } }).input.rule;
  assert.equal(rule.action.targetAccountId, 'new-fee');
});

test('the person can use an existing account and still add the rule for next month', async () => {
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  await act(async () => { fireEvent.click(screen.getByLabelText('Use an existing account')); });
  await act(async () => { fireEvent.change(screen.getByLabelText('Existing account'), { target: { value: 'platform' } }); });
  await click(screen.getByRole('button', { name: 'Use account and add rule' }));
  await waitFor(() => assert.equal(commandCalls('autorule.create').length, 1));
  assert.equal(commandCalls('chartaccount.create').length, 0, 'using an existing account adds no account');
  const rule = (commandCalls('autorule.create')[0].body as { input: { rule: { action: { targetAccountId: string; targetCategory: string } } } }).input.rule;
  assert.equal(rule.action.targetAccountId, 'platform');
  assert.equal(rule.action.targetCategory, 'Platform Fees (Shopify/Stripe)');
  assert.equal(offerGroup(), null);
  assert.equal((screen.getByLabelText('Account') as HTMLSelectElement).value, 'platform');
  assert.equal(reconcileCalls().length, 0);
});

test('an existing Bank Fees account is offered for reuse, and the rule can still be added for next month', async () => {
  const withFees = [...accounts, makeChartAccount({ id: 'fees', name: 'Bank Fees', code: '6100', type: 'expense', category: 'Expenses' })];
  useLedgerStore.setState({ accounts: withFees });
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  assert.ok(offerGroup());
  assert.equal((screen.getByLabelText('Existing account') as HTMLSelectElement).value, 'fees');
  await click(screen.getByRole('button', { name: 'Use account and add rule' }));
  await waitFor(() => assert.equal(commandCalls('autorule.create').length, 1));
  assert.equal(commandCalls('chartaccount.create').length, 0, 'the existing Bank Fees account is used, not added again');
  const rule = (commandCalls('autorule.create')[0].body as { input: { rule: { action: { targetAccountId: string } } } }).input.rule;
  assert.equal(rule.action.targetAccountId, 'fees');
  assert.equal((screen.getByLabelText('Account') as HTMLSelectElement).value, 'fees');
});

test('switching workspace during save does not append the account or close the offer in the new workspace', async () => {
  const base = globalThis.fetch;
  let resolveAccount!: (response: Response) => void;
  const accountResponse = new Promise<Response>(resolve => { resolveAccount = resolve; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/api/v1/commands/chartaccount.create')) {
      calls.push({ url: String(input), method: init?.method || 'POST', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return accountResponse;
    }
    return base(input, init);
  }) as typeof fetch;
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  await act(async () => { fireEvent.change(screen.getByLabelText('Account code'), { target: { value: '6100' } }); });
  await click(screen.getByRole('button', { name: 'Add account and add rule' }));
  await waitFor(() => assert.equal(commandCalls('chartaccount.create').length, 1));
  useAuthStore.setState({ currentWorkspaceId: 'other-workspace' });
  resolveAccount(Response.json({ status: 'success', command: 'chartaccount.create', data: { id: 'new-fee', code: '6100', name: 'Bank Fees', created: true }, replayed: false }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  assert.equal((useLedgerStore.getState().accounts || []).some(account => account.id === 'new-fee'), false, 'the old workspace account is not added to another workspace store');
  assert.equal(commandCalls('autorule.create').length, 0, 'no follow-up rule is saved after the workspace changed');
  assert.ok(offerGroup(), 'the old offer is not closed by the obsolete save');
});

test('Not now saves nothing and the offer is not shown again for the same fee description; other lines do not get the offer', async () => {
  render(<Reconciliation />);
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  assert.ok(offerGroup());
  await click(screen.getByRole('button', { name: 'Not now' }));
  assert.equal(offerGroup(), null);
  assert.equal(commandCalls('chartaccount.create').length, 0);
  assert.equal(commandCalls('autorule.create').length, 0);
  await click(screen.getByText('OFFICE SUPPLIES'));
  assert.equal(offerGroup(), null, 'a line without a fee word gets no offer');
  await click(screen.getByText('MONTHLY ACCOUNT FEE'));
  assert.equal(offerGroup(), null, 'the same fee description is offered only once');
  await click(screen.getByText('LOAN INTEREST PAID'));
  assert.equal(offerGroup(), null, 'a large interest line is not treated as a small bank fee');
});
