/** The Budgets screen shows edit controls only to people the server would let through, and owners choose who that is. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BudgetManager from '../components/planning/BudgetManager';
import { inlineEditName } from './helpers/inlineEditName';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const budget = { id: 'b', uid: 'test-user', workspaceId: 'component-workspace', targetId: 'cash', targetType: 'account' as const, amountCents: 10000, period: 'monthly', createdAt: '2026-01-01' };
type Role = Parameters<typeof setComponentWorkspace>[0];

function show(role: Role, budgetEditors?: 'owners' | 'bookkeepers') {
  setComponentWorkspace(role);
  markComponentCollectionsLoaded('budgets');
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, budgetEditors })) }));
  useLedgerStore.setState({ budgets: [budget], transactions: [], accounts: [] });
  render(<BudgetManager />);
}
const controls = () => [
  screen.queryByRole('button', { name: 'Define Target' }),
  screen.queryByRole('button', { name: 'Edit budget for cash' }),
  screen.queryByRole('button', { name: 'Delete budget for cash' }),
  screen.queryByRole('button', { name: inlineEditName('Edit Amount of budget cash') }),
  screen.queryByRole('button', { name: inlineEditName('Edit Name of budget cash') }),
];
const setting = () => screen.getByLabelText('Who can edit budgets') as HTMLSelectElement;

test('an accountant or bookkeeper sees no edit control until the owner allows it', () => {
  for (const role of ['accountant', 'bookkeeper'] as const) {
    show(role);
    assert.deepEqual(controls(), [null, null, null, null, null], role);
    assert.equal(setting().value, 'owners');
    assert.equal(setting().disabled, true);
    cleanup();
    show(role, 'bookkeepers');
    assert.ok(controls().every(Boolean), role);
    assert.equal(setting().disabled, true, 'only an owner changes the choice');
    cleanup();
  }
  show('viewer', 'bookkeepers');
  assert.deepEqual(controls(), [null, null, null, null, null]);
});

test('an owner allows accountants and bookkeepers, and the workspace keeps the choice', async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  show('owner');
  assert.ok(controls().every(Boolean));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/commands/')) sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  await act(async () => { fireEvent.change(setting(), { target: { value: 'bookkeepers' } }); });
  await waitFor(() => assert.equal(useAuthStore.getState().workspaces[0].budgetEditors, 'bookkeepers'));
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /workspace\.budgeteditors/);
  assert.deepEqual(sent[0].body, { workspaceId: 'component-workspace', input: { budgetEditors: 'bookkeepers' } });
});

test('a refusal from the server leaves the stored choice in place', async () => {
  show('owner');
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 })) as typeof fetch;
  await act(async () => { fireEvent.change(setting(), { target: { value: 'bookkeepers' } }); });
  await waitFor(() => assert.equal(setting().disabled, false));
  assert.equal(setting().value, 'owners');
  assert.equal(useAuthStore.getState().workspaces[0].budgetEditors, undefined);
});
