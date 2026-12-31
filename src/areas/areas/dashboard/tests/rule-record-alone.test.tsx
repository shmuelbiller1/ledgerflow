/** Settings → Rules: an owner lets one rule record alone after seeing what it would do; others only see that it does. */
import './helpers/dom';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RuleRecordAlone } from '../components/platform/settings/RuleRecordAlone';
import { ruleTerms } from '../areas/banking/domain/bankLineRules';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { AutoRule } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const W = 'component-workspace';
const rule = (over: Partial<AutoRule> = {}): AutoRule => ({ id: 'r', uid: 'u', workspaceId: W, name: 'Phone company', condition: { descriptionContains: 'NORTHWIND' }, action: { targetAccountId: 'phone' }, confidence: 1, isHardened: true, createdAt: '2026-12-01', ...over });

function start(role: 'owner' | 'bookkeeper', row: AutoRule) {
  setComponentWorkspace(role, 'USD');
  useLedgerStore.setState({ accounts: [{ id: 'phone', workspaceId: W, name: 'Phone', code: '6100', type: 'expense' }], autoRules: [row] } as never);
  const sent: Array<{ url: string; body: { input: unknown } }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const at = String(url);
    sent.push({ url: at, body: JSON.parse(String(init.body)) });
    const answer = at.endsWith('/preview') ? { preview: { title: 't', lines: ['2026-12-10 CARD NORTHWIND, -$45.00: Phone', 'Always asks'], counts: { recorded: 1, asked: 2 } } }
      : { status: 'ok', data: { rule: { ...row, recordAlone: { byUid: 'x', at: 'now', terms: ruleTerms(row, W) } } } };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as never;
  render(<RuleRecordAlone rule={row} />);
  return sent;
}

test('an owner sees what would be recorded before saying yes', async () => {
  const sent = start('owner', rule());
  fireEvent.click(screen.getByRole('button', { name: /Record what Phone company covers/ }));
  await screen.findByText('2026-12-10 CARD NORTHWIND, -$45.00: Phone');
  assert.ok(screen.getByText(/still wait for you: 2/));
  assert.ok(screen.getByText(/off for these books/), 'and that nothing happens while the switch is off');
  assert.equal(sent.length, 1, 'looking saves nothing');
  fireEvent.click(screen.getByRole('button', { name: 'Yes, record them' }));
  await waitFor(() => assert.equal(sent.length, 2));
  assert.deepEqual(sent[1].body.input, { id: 'r', on: true });
  await waitFor(() => assert.ok((useLedgerStore.getState().autoRules as AutoRule[])[0].recordAlone));
});

test('a rule that can never record alone, or a person who is no owner, gets no button', () => {
  start('owner', rule({ condition: { exactAmount: 45 } }));
  assert.equal(screen.queryByRole('button'), null);
  cleanup();
  start('bookkeeper', rule());
  assert.equal(screen.queryByRole('button'), null);
});

test('a rule changed after it was approved says that it asks again', () => {
  start('bookkeeper', rule({ recordAlone: { byUid: useAuthStore.getState().user?.uid ?? 'x', at: '', terms: 'older' } }));
  assert.ok(screen.getByText(/It asks again/));
});
