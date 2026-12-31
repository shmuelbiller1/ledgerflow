/** "Who did what" (#1470 E13): agents by name and colour, people plain, and undo as the person's own command. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import WhoDidWhat from '../components/forensics/WhoDidWhat';
import { undoOf, type WhoDidWhat as Answer, type WhoRow } from '../lib/whoDidWhat';

const savedFetch = globalThis.fetch;
const savedConfirm = window.confirm;
const entry = (n: number): WhoRow => ({
  id: `log${n}`, at: `2026-03-2${n}T10:00:00.000Z`, who: 'app:g1', yes: 'dana@example.test', action: 'TRANSACTION_CREATED', text: `Entry ${n}`,
  record: { type: 'transaction', id: `tx${n}` }, draft: { id: 'd1', changes: 2 }, undo: { command: 'journal.reverse', input: { id: `tx${n}` } },
});
const ANSWER: Answer = {
  who: [
    { key: 'app:g1', kind: 'app', name: 'Claude', colour: 2, count: 2, waiting: 3, accepted: 40, corrected: 3 },
    { key: 'person:u1', kind: 'person', name: 'dana@example.test', role: 'owner', count: 1 },
  ],
  rows: [entry(2), entry(1), { id: 'log0', at: '2026-03-20T10:00:00.000Z', who: 'person:u1', action: 'CUSTOMER_UPDATED', text: 'Phone number changed', record: { type: 'customer', id: 'c1' } }],
};
// recorded alone by the daily work: three on one local day, one the day before
const local = (day: number, hour: number) => new Date(2026, 2, day, hour).toISOString();
const alone = (n: number, day: number, hour: number): WhoRow => ({ id: `alone${n}`, at: local(day, hour), who: 'self', yes: 'dana@example.test', alone: true, action: 'BANK_LINE_SPLIT', text: `Rule ${n}`, undo: { command: 'journal.reverse', input: { id: `al${n}`, reversalDate: '2026-03-10' } } });
const NIGHT: Answer = {
  who: [{ key: 'self', kind: 'self', name: '', count: 4 }],
  rows: [alone(4, 11, 5), alone(3, 11, 4), alone(2, 11, 3), alone(1, 10, 3)],
};
let answer: Answer = ANSWER;
let asked: string[] = []; let commands: Array<{ url: string; body: { input: { id: string } } }> = []; let refuse = '';

function open(role = 'owner') {
  useAuthStore.setState({ isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'w1',
    workspaces: [{ id: 'w1', name: 'Harbor Bakery', uid: role === 'owner' ? 'u1' : 'other', roles: { u1: role } }] as never });
  render(<WhoDidWhat />);
}
const rowOf = async (text: string) => (await screen.findByText(text)).closest('li')!;

describe('who did what', () => {
  beforeEach(() => {
    asked = []; commands = []; refuse = ''; answer = ANSWER;
    window.confirm = () => true;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/who-did-what')) {
        asked.push(url);
        const alone = new URL(url, 'http://books.test').searchParams;
        const rows = alone.get('alone') ? answer.rows.filter(row => row.alone && row.at >= alone.get('from')! && row.at < alone.get('until')!) : answer.rows;
        return Response.json({ status: 'success', data: { ...answer, rows } });
      }
      if (url.includes('journal')) {
        const body = JSON.parse(String(init?.body));
        commands.push({ url, body });
        return body.input.id === refuse ? Response.json({ status: 'error', code: 'PERIOD_CLOSED', message: 'That month is closed.' }, { status: 409 }) : Response.json({ status: 'success', data: {} });
      }
      return Response.json({});
    }) as typeof fetch;
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; window.confirm = savedConfirm; });

  test('says who prepared it and who said yes, and colours only agents', async () => {
    open();
    const prepared = await rowOf('Entry 2');
    assert.match(prepared.textContent!, /Claude.*dana@example\.test said yes/);
    assert.ok(prepared.getAttribute('style'), 'an agent has its light colour');
    const typed = await rowOf('Phone number changed');
    assert.equal(typed.getAttribute('style'), null, 'a person is plain');
    assert.doesNotMatch(typed.textContent!, /said yes/);
    assert.equal(within(typed).queryByRole('button', { name: /^Undo/ }), null);
    assert.ok(within(typed).getByRole('button', { name: 'Open: Phone number changed' }));
    assert.match(screen.getByRole('button', { name: 'Show only Claude' }).textContent!, /2 changes · 3 waiting for a yes · 3 of 40 corrected before the yes/);
  });

  test('an owner is one press from an app’s work to its switches; nobody else sees the button', async () => {
    open();
    const before = useUIStore.getState();
    fireEvent.click(await screen.findByRole('button', { name: 'What Claude may do by itself' }));
    assert.deepEqual([useUIStore.getState().activeTab, useUIStore.getState().activeSettingsTab], ['settings', 'developer']);
    useUIStore.setState({ activeTab: before.activeTab, activeSettingsTab: before.activeSettingsTab });
    cleanup();
    open('bookkeeper');
    await rowOf('Entry 2');
    assert.equal(screen.queryByRole('button', { name: 'What Claude may do by itself' }), null);
  });

  test('choosing an agent asks the server for only that agent, and again for everyone', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Show only Claude' }));
    await waitFor(() => assert.match(asked.at(-1)!, /who=app%3Ag1/));
    fireEvent.click(screen.getByRole('button', { name: 'Show only Claude' }));
    await waitFor(() => assert.doesNotMatch(asked.at(-1)!, /who=/));
  });

  test('undo runs the entry\'s own command once agreed, and not when the person says no', async () => {
    open();
    const undo = within(await rowOf('Entry 1')).getByRole('button', { name: 'Undo: Entry 1' });
    window.confirm = () => false;
    fireEvent.click(undo);
    await waitFor(() => assert.equal((undo as HTMLButtonElement).disabled, false));
    assert.equal(commands.length, 0);
    window.confirm = () => true;
    fireEvent.click(undo);
    await waitFor(() => assert.equal(commands.length, 1));
    assert.deepEqual(commands[0].body.input, { id: 'tx1' });
  });

  test('a whole draft is undone newest first and stops at the first refusal', async () => {
    refuse = 'tx2';
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo all 2 from this draft' }));
    await waitFor(() => assert.equal(commands.length, 1));
    assert.ok(asked.some(url => url.includes('draft=d1')), 'it asks for the whole draft, not only what is on screen');
    await waitFor(() => assert.ok(asked.length >= 3));
    assert.deepEqual(commands.map(command => command.body.input.id), ['tx2']);
  });

  test('what was recorded alone on one day is undone together: once agreed, only that day, and a refusal stops nothing else', async () => {
    answer = NIGHT; refuse = 'al3';
    const said: string[] = [];
    window.confirm = question => { said.push(String(question)); return said.length > 1; };
    open();
    const buttons = await screen.findAllByRole('button', { name: /^Undo all recorded alone on/ });
    assert.equal(buttons.length, 1, 'one button for the day with three; a day with one thing has its own Undo');
    assert.ok((await rowOf('Rule 4')).contains(buttons[0]), 'on the newest one');
    fireEvent.click(buttons[0]);
    await waitFor(() => assert.equal(said.length, 1));
    await waitFor(() => assert.equal((buttons[0] as HTMLButtonElement).disabled, false));
    assert.equal(commands.length, 0, 'no was no');
    assert.match(said[0], /Undo 3 things that “By itself \(daily work\)” recorded alone/);
    fireEvent.click(screen.getByRole('button', { name: /^Undo all recorded alone on/ }));
    await waitFor(() => assert.deepEqual(commands.map(command => command.body.input.id), ['al4', 'al3', 'al2']));
    assert.ok(asked.some(url => url.includes('who=self') && url.includes('alone=1') && url.includes('from=') && url.includes('until=')));
  });

  test('a person who may only look sees the history without undo', async () => {
    open('viewer');
    await rowOf('Entry 1');
    assert.equal(screen.queryByRole('button', { name: /^Undo/ }), null);
  });
});

test('only something new has an undo, and always the one its own page uses', () => {
  const of = (action: string, entityType: string, paymentId?: string) => undoOf({ action, entityType, entityId: 'x1', paymentId })?.command;
  assert.equal(of('PAYMENT_RECORDED', 'payment'), 'payment.void');
  assert.deepEqual(undoOf({ action: 'BANK_LINE_PAID', entityType: 'bankLine', entityId: 'l1', paymentId: 'p1' })?.input, { paymentId: 'p1' });
  assert.equal(of('BANK_LINE_PAID', 'bankLine'), undefined);
  assert.equal(of('INVOICE_CREATED', 'invoices'), 'invoice.delete');
  assert.equal(of('INVOICE_UPDATED', 'invoices'), undefined);
  assert.equal(of('BANK_LINE_SPLIT', 'transaction'), undefined);
  assert.deepEqual(undoOf({ action: 'BANK_LINE_SPLIT', entityType: 'bank_line', entityId: 'l1', transactionId: 't1', entryDate: '2026-12-10' })?.input, { id: 't1', reversalDate: '2026-12-10' });
  assert.equal(of('toString', 'invoices'), undefined);
});
