/**
 * An account chosen for an entry goes on the side that waits for one, never on the bank side. The old lists put it on the
 * first line without an account or with a positive amount, which for money received is the bank.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { drawingsAccount, linesOnAccount, waitsForAccount } from '../areas/accounting/domain/accountForEntry';
import AskLoop from '../components/ledger/AskLoop';
import InboxView from '../components/ledger/InboxView';
import { evaluateCalibratedAutoPost } from '../lib/practiceAutomation';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { ChartAccount, Transaction, TransactionLine } from '../types';
import { makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const account = (id: string, name: string, type: string, extra: Partial<ChartAccount> = {}) => ({ id, name, type, code: id, workspaceId: 'component-workspace', ...extra }) as ChartAccount;
const chart = [
  account('bank', 'Checking', 'asset', { subtype: 'bank' }), account('till', 'Cash box', 'asset', { subtype: 'cash' }),
  account('card', 'Company card', 'liability', { subtype: 'credit_card' }), account('loan', 'Van loan', 'liability', { subtype: 'loan' }),
  account('lessons', 'Lesson income', 'income'), account('fuel', 'Fuel', 'expense'), account('paper', 'Paper and ink', 'expense'),
  account('hold', 'Uncategorized Expense', 'expense'), account('draw', "Owner's draw", 'equity'), account('capital', 'Capital', 'equity'),
];
const entry = (id: string, lines: Array<[string, number]>, extra: Partial<Transaction> = {}) => makeTransaction({
  id, workspaceId: 'component-workspace', date: '2026-11-10', description: id, payee: id, status: 'draft',
  totalAmountCents: lines.reduce((sum, [, cents]) => sum + Math.max(cents, 0), 0),
  lines: lines.map(([accountId, amountCents]) => ({ accountId, accountName: chart.find(a => a.id === accountId)?.name, amountCents })) as TransactionLine[], ...extra,
});
const placed = (lines: Array<[string, number]>, to: string) => linesOnAccount(entry('x', lines), chart.find(a => a.id === to)!, chart)?.map(line => [line.accountId, line.amountCents]) ?? null;

test('the bank, card and loan side stays, whichever way the money went and whatever the order of the lines', () => {
  for (const money of ['bank', 'till', 'card']) for (const cents of [500, -500]) for (const open of ['', 'uncategorized', 'unassigned', 'hold', 'paper']) {
    const out: Array<[string, number]> = [[money, -cents], [open, cents]];
    assert.deepEqual(placed(out, 'fuel'), [[money, -cents], ['fuel', cents]], `${money} ${cents} "${open}"`);
    assert.deepEqual(placed([...out].reverse(), 'fuel'), [['fuel', cents], [money, -cents]], `${money} ${cents} "${open}" turned`);
  }
  assert.deepEqual(placed([['bank', -900], ['loan', 900]], 'fuel'), [['bank', -900], ['fuel', 900]], 'one side that is not money');
});

test('where it is not clear which line is meant nothing changes', () => {
  assert.equal(placed([], 'fuel'), null, 'no lines: no cash account is made up');
  assert.equal(placed([['', 500], ['uncategorized', -500]], 'fuel'), null, 'both sides open');
  assert.equal(placed([['bank', -900], ['fuel', 500], ['paper', 400]], 'lessons'), null, 'two categories');
  assert.equal(placed([['bank', -900], ['till', 900]], 'fuel'), null, 'a transfer');
  assert.equal(placed([['bank', -900], ['uncategorized', 900]], 'bank'), null, 'against itself');
  assert.deepEqual(placed([['bank', -900], ['fuel', 500], ['paper', 400]], 'fuel'), [['bank', -900], ['fuel', 500], ['paper', 400]], 'it is there already');
  assert.deepEqual(placed([['bank', -900], ['fuel', 500], ['', 400]], 'paper'), [['bank', -900], ['fuel', 500], ['paper', 400]], 'only the open line');
});

test('random entries: the amounts stay, the money side stays, and only open lines or the one category line change', () => {
  let seed = 7;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 3000; i++) {
    const lines = Array.from({ length: 1 + next(4) }, (): [string, number] => [['', 'uncategorized', ...chart.map(a => a.id)][next(chart.length + 2)], next(2001) - 1000]);
    const to = chart[next(chart.length)].id, after = placed(lines, to);
    if (!after) continue;
    assert.deepEqual(after.map(([, cents]) => cents), lines.map(([, cents]) => cents));
    lines.forEach(([was], at) => { if (['bank', 'till'].includes(was)) assert.equal(after[at][0], was); });
    const changed = lines.filter((line, at) => after[at][0] !== line[0]);
    assert.ok(changed.length <= 1 || changed.every(line => ['', 'uncategorized', 'hold'].includes(String(line[0]))), JSON.stringify([lines, to, after]));
    if (to !== 'hold') assert.equal(after.some(side => ['', 'uncategorized', 'hold'].includes(String(side[0]))), false, 'nothing is left open');
  }
});

test('the drawings account is offered only when the books have exactly one', () => {
  assert.equal(drawingsAccount(chart)?.id, 'draw');
  assert.equal(drawingsAccount(chart.filter(a => a.id !== 'draw')), undefined, 'capital is not drawings');
  assert.equal(drawingsAccount([...chart, account('draw2', 'Draws of the second partner', 'equity')]), undefined);
  assert.equal(waitsForAccount(entry('a', [['bank', 1], ['lessons', -1]]), chart), false);
});

test('payee history learns the account the money was for, not the bank', () => {
  const lesson = (n: number, lines: Array<[string, number]>) => ({ ...entry('Mira lessons', lines, { status: 'completed' }), id: `h${n}` });
  const same = Array.from({ length: 12 }, (_, n) => lesson(n, [['bank', 500], ['lessons', -500]]));
  const found = evaluateCalibratedAutoPost({ payee: 'Mira lessons' }, same, { accounts: chart });
  assert.deepEqual([found.suggestedAccountId, found.decision], ['lessons', 'auto_post']);
  const mixed = evaluateCalibratedAutoPost({ payee: 'Mira lessons' }, [...same, lesson(99, [['bank', 500], ['lessons', -300], ['fuel', -200]])], { accounts: chart });
  assert.deepEqual([mixed.sampleSize, mixed.unchangedCount, mixed.decision], [13, 12, 'needs_review'], 'one entry of several accounts: ask');
});

let sent: Array<{ url: string; body: Record<string, never> & { updates?: Array<{ id: string; data: { lines: TransactionLine[] } }>; transaction?: Transaction } }> = [];
const show = (...transactions: Transaction[]) => useLedgerStore.setState({ accounts: chart, transactions, truncatedCollections: {} } as never);
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts');
});
afterEach(async () => { cleanup(); useLedgerStore.setState({ transactions: [] }); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const sides = (lines: TransactionLine[]) => lines.map(line => [line.accountId, line.amountCents]);
const pick = async (description: string, accountId: string) => {
  fireEvent.change(screen.getByLabelText(`Account for ${description}`), { target: { value: accountId } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Use this account ${description}` })); });
};

test('Ask: money received is asked about as received, and the answer leaves the bank alone', async () => {
  show(entry('Deposit 1', [['bank', 50_000], ['uncategorized', -50_000]], { status: 'pending' }));
  render(<AskLoop />);
  assert.ok(screen.getByText('What was this money received for?'));
  assert.equal(screen.queryByRole('button', { name: /personal/ }), null, 'money received is no drawing');
  await pick('Deposit 1', 'lessons');
  const saved = sent.find(call => call.url.includes('/transactions/Deposit'))?.body.transaction;
  assert.deepEqual([sides(saved!.lines), saved!.status], [[['bank', 50_000], ['lessons', -50_000]], 'completed']);
});

test('Ask: only entries without an account are asked about; the others are counted and voided ones left out', async () => {
  show(entry('Paid 1', [['bank', -700], ['hold', 700]], { status: 'completed' }), entry('Confirm me', [['bank', -700], ['fuel', 700]]), entry('In the books', [['bank', -700], ['fuel', 700]], { status: 'pending' }),
    entry('Voided', [['bank', -700], ['', 700]], { status: 'void' }), entry('Both open', [['', -700], ['', 700]]));
  render(<AskLoop />);
  assert.deepEqual(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent), ['Paid 1', 'Both open']);
  assert.ok(screen.getByText('Entries that have their accounts and only wait to be confirmed: 1'));
  assert.ok(screen.getByText(/more than one side to choose for/));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: "It was personal: Owner's draw Paid 1" })); });
  const saved = sent.find(call => call.url.includes('/transactions/'))?.body.transaction;
  assert.deepEqual(sides(saved!.lines), [['bank', -700], ['draw', 700]]);
});

test('Review: an accepted account for money received goes on the other side of the bank', async () => {
  show(...[1, 2, 3].map(n => ({ ...entry('Mira lessons', [['bank', 500], ['lessons', -500]], { status: 'completed' }), id: `h${n}` })),
    entry('Mira lessons', [['bank', 800], ['uncategorized', -800]]));
  render(<InboxView />);
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Accept all/ })); });
  const updates = sent.find(call => call.url.includes('/transactions/batch'))?.body.updates;
  assert.deepEqual(updates?.map(update => sides(update.data.lines)), [[['bank', 800], ['lessons', -800]]]);
});

test('Review: a group of alike entries is answered once, with an account the person picks', async () => {
  show(...[1, 2].map(n => ({ ...entry('Parcel post', [['bank', -300 * n], ['uncategorized', 300 * n]]), id: `p${n}` })));
  render(<InboxView />);
  await act(async () => {});
  fireEvent.change(screen.getAllByLabelText('Account for Parcel post')[0], { target: { value: 'paper' } });
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Use this account Parcel post' })[0]); });
  const updates = sent.find(call => call.url.includes('/transactions/batch'))?.body.updates;
  assert.deepEqual(updates?.map(update => sides(update.data.lines)), [[['bank', -300], ['paper', 300]], [['bank', -600], ['paper', 600]]]);
});
