/**
 * EU-C2: guesses reviewed from the keyboard. Two guesses, Corner Cafe (Meals) and Deli (Meals): J moves from the
 * first to the second, K back; A on the first accepts it — one batch save with Meals — and focus moves on.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeTransaction } from './fixtures';
import { expenseAccounts } from './helpers/expenseAccounts';
import InboxView from '../components/ledger/InboxView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';

const accounts = expenseAccounts('meals');
const guess = (id: string, description: string) => makeTransaction({
  id, workspaceId: 'component-workspace', date: '2026-11-10', description, payee: description, status: 'draft', totalAmountCents: 1500,
  lines: [{ accountId: 'meals', amountCents: 1500 }, { accountId: 'bank', amountCents: -1500 }],
});
const realFetch = globalThis.fetch;
let sent: Array<{ url: string; body: { updates?: Array<{ id: string; data: { lines: Array<{ accountId: string }> } }> } }> = [];
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    return new Response('{}', { status: String(url).includes('/transactions/batch') ? 200 : 500 });
  }) as typeof fetch;
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts');
  useLedgerStore.setState({ accounts, transactions: [guess('cafe', 'Corner Cafe'), guess('deli', 'Deli')] });
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ transactions: [] }); });

/** The review rows (the account select on each row also carries role=option, so scope to the listbox). */
function reviewRows(): HTMLElement[] {
  return Array.from(screen.getByRole('listbox', { name: 'Guesses to review' }).querySelectorAll<HTMLElement>('[data-review-row]'));
}

test('EU-C2: J and K move between guesses; A accepts the focused one and moves on', async () => {
  render(<InboxView />);
  const rows = reviewRows();
  assert.equal(rows.length, 2);
  rows[0].focus();
  fireEvent.keyDown(rows[0], { key: 'j' });
  assert.equal(document.activeElement, rows[1]);
  fireEvent.keyDown(rows[1], { key: 'k' });
  assert.equal(document.activeElement, rows[0]);
  await act(async () => { fireEvent.keyDown(rows[0], { key: 'a' }); });
  const batch = sent.find(s => s.url.includes('/transactions/batch'));
  assert.ok(batch, 'saved');
  assert.deepEqual(batch!.body.updates!.map(u => u.id), ['cafe']);
  assert.ok(batch!.body.updates![0].data.lines.some(l => l.accountId === 'meals'));
});

test('EU-C2: keys typed with Ctrl, or inside the "Always do this" box, do nothing', async () => {
  render(<InboxView />);
  const rows = reviewRows();
  await act(async () => { fireEvent.keyDown(rows[0], { key: 'a', ctrlKey: true }); });
  const box = rows[0].querySelector('input');
  if (box) await act(async () => { fireEvent.keyDown(box, { key: 'a' }); });
  assert.equal(sent.filter(s => s.url.includes('/transactions/batch')).length, 0);
});

test('EU-C2: a held A (key repeat), or A again while the save is on its way, accepts once', async () => {
  let finish!: () => void;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    if (String(url).includes('/transactions/batch')) await new Promise<void>(r => { finish = r; });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  useLedgerStore.setState({ transactions: [guess('cafe', 'Corner Cafe')] });
  render(<InboxView />);
  const [row] = reviewRows();
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  await act(async () => { fireEvent.keyDown(row, { key: 'a', repeat: true }); });
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  assert.equal(sent.filter(s => s.url.includes('/transactions/batch')).length, 1);
  await act(async () => { finish(); });
});

test('EU-C2: C changes the account, L sets a label and R marks a rule — all from the keyboard', async () => {
  // a workspace with one label axis and one value (the row only shows the label box when an axis exists)
  const state = useAuthStore.getState();
  const ws = state.getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: state.workspaces.map(w => (w.id === ws.id ? { ...w, dimensions: [{ id: 'property', name: 'Property' }] } : w)) });
  useLedgerStore.setState({
    accounts: expenseAccounts('meals', 'office'),
    dimensionNodes: [{ id: 'maui', dimensionId: 'property', description: 'Maui house' }],
  });
  render(<InboxView />);
  const [row] = reviewRows();
  row.focus();

  // C: focus the account box and pick another account
  fireEvent.keyDown(row, { key: 'c' });
  const account = screen.getByLabelText('Account for Corner Cafe') as HTMLSelectElement;
  assert.equal(document.activeElement, account, 'C moves to the account box');
  fireEvent.change(account, { target: { value: 'office' } });

  // L: focus the label value and type the existing value
  fireEvent.keyDown(row, { key: 'l' });
  const label = screen.getByLabelText('Label value for Corner Cafe') as HTMLInputElement;
  assert.equal(document.activeElement, label, 'L moves to the label box');
  fireEvent.change(label, { target: { value: 'Maui house' } });

  // R: the row says a rule will be saved when it is accepted
  fireEvent.keyDown(row, { key: 'r' });
  assert.match(row.textContent || '', /Always do this for Corner|Rule on accept/);

  // A: the choice is what gets filed — the new account on the guessed line, the label's node id on every line
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const batch = sent.find(s => s.url.includes('/transactions/batch'));
  assert.ok(batch, 'saved');
  const lines = batch!.body.updates![0].data.lines;
  assert.ok(lines.some(l => l.accountId === 'office'), 'the C choice, not the original suggestion');
  assert.ok(!lines.some(l => l.accountId === 'meals'), 'the old suggestion no longer holds');
  assert.ok(lines.every(l => (l as { dimensions?: Record<string, string> }).dimensions?.property === 'maui'),
    'the L choice as the label node id on every line');
  // the rule saved with it carries the same node id, not the typed description (Codex P2)
  await waitFor(() => assert.ok(sent.find(s => s.url.includes('autorule.create')), 'the rule save went out'));
  const ruleBody = JSON.stringify(sent.find(s => s.url.includes('autorule.create'))!.body);
  assert.ok(ruleBody.includes('"property":"maui"'), 'the rule stores the label node id');
  assert.ok(!ruleBody.includes('Maui house'), 'not the typed description');
});

test('EU-C2: L keeps the legacy location field in step with the dimensions (Codex P2)', async () => {
  const state = useAuthStore.getState();
  const ws = state.getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: state.workspaces.map(w => (w.id === ws.id ? { ...w, dimensions: [{ id: 'location', name: 'Location' }] } : w)) });
  useLedgerStore.setState({ dimensionNodes: [{ id: 'tlv', dimensionId: 'location', description: 'Tel Aviv' }] });
  render(<InboxView />);
  const [row] = reviewRows();
  row.focus();
  fireEvent.keyDown(row, { key: 'l' });
  const label = screen.getByLabelText('Label value for Corner Cafe') as HTMLInputElement;
  fireEvent.change(label, { target: { value: 'Tel Aviv' } });
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const batch = sent.find(s => s.url.includes('/transactions/batch'));
  assert.ok(batch, 'saved');
  const lines = batch!.body.updates![0].data.lines as Array<{ accountId: string; dimensions?: Record<string, string>; location?: string }>;
  const meals = lines.find(l => l.accountId === 'meals');
  assert.equal(meals?.dimensions?.location, 'tlv', 'the dimensions store the node id');
  assert.equal(meals?.location, 'Tel Aviv', 'the legacy location field carries the display label — grouping and rows agree');
});

test('EU-C2: a rule made with a changed account keeps the labels of the entry\'s category line, even with the bank line first (Codex P2 on #1160)', async () => {
  useLedgerStore.setState({
    accounts: expenseAccounts('meals', 'office'),
    transactions: [makeTransaction({
      id: 'cafe', workspaceId: 'component-workspace', date: '2026-11-10', description: 'Corner Cafe', payee: 'Corner Cafe', status: 'draft', totalAmountCents: 1500,
      // the bank line first; the Meals line carries the property
      lines: [{ accountId: 'bank', amountCents: -1500 }, { accountId: 'meals', amountCents: 1500, dimensions: { property: 'maui' } }],
    })],
  });
  render(<InboxView />);
  const [row] = reviewRows();
  row.focus();
  fireEvent.keyDown(row, { key: 'c' });
  fireEvent.change(screen.getByLabelText('Account for Corner Cafe'), { target: { value: 'office' } });
  fireEvent.keyDown(row, { key: 'r' });
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const filed = sent.find(s => s.url.includes('/transactions/batch'))!.body.updates![0].data.lines as Array<{ accountId: string; dimensions?: Record<string, string> }>;
  assert.equal(filed.find(l => l.accountId === 'office')?.dimensions?.property, 'maui', 'the entry keeps the property on its category line');
  await waitFor(() => assert.ok(sent.find(s => s.url.includes('autorule.create')), 'the rule save went out'));
  const rule = JSON.stringify(sent.find(s => s.url.includes('autorule.create'))!.body);
  assert.ok(rule.includes('"property":"maui"'), `the rule carries the property too: ${rule}`);
});

test('EASE P-21: a swipe accepts a guess, the other way goes to its account', async () => {
  render(<InboxView />);
  const push = async (row: HTMLElement, from: number, to: number) => { await act(async () => {
    fireEvent.touchStart(row, { touches: [{ clientX: from, clientY: 50 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: to, clientY: 50 }] });
    fireEvent.touchEnd(row, { touches: [] });
  }); };
  await push(reviewRows()[1], 300, 180);
  assert.equal(document.activeElement, screen.getByLabelText('Account for Deli'));
  assert.equal(sent.some(s => s.url.includes('/transactions/batch')), false);
  await push(reviewRows()[1], 100, 220);
  assert.deepEqual(sent.find(s => s.url.includes('/transactions/batch'))?.body.updates?.map(u => u.id), ['deli']);
});
