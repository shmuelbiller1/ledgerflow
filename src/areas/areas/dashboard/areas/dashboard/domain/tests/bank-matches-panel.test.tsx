/** Bank page: the waiting lines that pay an open invoice or bill (PLAN §20), recorded only when a person presses. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { BankLineMatch } from '../areas/banking/domain/bankLineMatches';
import type { BankStatementLine } from '../types';
import { makeChartAccount } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const TITLE = 'Bank lines that pay an open invoice or bill';
const match = (id: string, over: Partial<BankLineMatch> = {}, cents = 45000): BankLineMatch => ({
  line: { id, date: '2026-12-10', description: `LINE ${id}`, amountCents: cents, currency: 'USD', accountId: 'bank' },
  documents: [{ id: `inv-${id}`, kind: 'invoice', number: `INV-${id}`, partyId: 'c1', partyName: 'Blue Heron Catering', currency: 'USD', dueCents: cents }],
  homeCents: Math.abs(cents), verdict: 'clear', reasons: [], ...over,
});
const calls: Array<{ url: string; method: string; body?: unknown }> = [];
let answer: { matches: BankLineMatch[]; incomplete?: boolean };
let refuse: string | null;

function open(matches: BankLineMatch[], role: 'owner' | 'viewer' = 'owner') {
  answer = { matches };
  setComponentWorkspace(role);
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts', 'invoices', 'bills');
  useLedgerStore.setState({
    transactions: [], invoices: [], bills: [], accounts: [makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' })],
    bankLines: matches.map(({ line }) => ({ ...line, workspaceId: 'component-workspace', status: 'pending' }) as BankStatementLine),
  });
  return render(<Reconciliation />);
}
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const pays = () => calls.filter(call => call.method === 'POST' && call.url.endsWith('/pay'));

beforeEach(() => {
  calls.length = 0; refuse = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method || 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const refused = refuse && url.includes(refuse);
    const body = url.includes('/bank-lines/matches') ? answer : refused ? { error: 'The period is locked' } : { status: 'ok' };
    return new Response(JSON.stringify(body), { status: refused ? 409 : 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(cleanup);

test('a certain match says what it pays, and one press records exactly that', async () => {
  open([match('a')]);
  const panel = await screen.findByRole('region', { name: TITLE });
  assert.match(panel.textContent || '', /1 is ready to record/);
  assert.match(panel.textContent || '', /pays invoice INV-a of Blue Heron Catering/);
  assert.equal(pays().length, 0, 'nothing is recorded by opening the page');
  await click(within(panel).getByRole('button', { name: /^Record payment: LINE a/ }));
  await waitFor(() => assert.equal(pays().length, 1));
  assert.match(pays()[0].url, /bank-lines\/a\/pay$/);
  assert.deepEqual(pays()[0].body, { workspaceId: 'component-workspace', bankAccountId: 'bank', allocations: [{ documentId: 'inv-a', amountCents: 45000 }] });
});

test('"Record all" takes only the certain ones and stops at the first refusal', async () => {
  open([match('a'), match('b', {}, 100), match('c', {}, 200), match('d', { verdict: 'ask', reasons: ['notNamed'] }, 300)]);
  const panel = await screen.findByRole('region', { name: TITLE });
  refuse = '/b/pay';
  await click(within(panel).getByRole('button', { name: 'Record all 3' }));
  await waitFor(() => assert.equal(calls.filter(call => call.url.includes('/matches')).length, 2, 'the list is asked again'));
  assert.deepEqual(pays().map(call => call.url.split('/').at(-2)), ['a', 'b']);
});

test('an uncertain line gives its reasons and no way to record it in one press', async () => {
  open([
    match('a', { verdict: 'ask', reasons: ['severalDocuments', 'notNamed'], documents: [match('x').documents[0], match('y').documents[0]] }),
    match('b', { verdict: 'ask', reasons: ['alreadyRecorded'] }, 100),
  ]);
  const panel = await screen.findByRole('region', { name: TITLE });
  assert.match(panel.textContent || '', /None is certain/);
  assert.match(panel.textContent || '', /INV-x · Blue Heron Catering, INV-y · Blue Heron Catering\. More than one has this amount\. The bank does not say who it is\./);
  assert.equal(within(panel).queryByRole('button', { name: /^Record/ }), null);
  assert.ok(within(panel).getByRole('button', { name: /^Show the line: LINE b/ }), 'money that may be in the books already is matched, not paid again');
  await click(within(panel).getByRole('button', { name: /^Choose what it pays: LINE a/ }));
  assert.ok(await screen.findByRole('dialog', { name: /Pay invoices with this deposit/ }));
});

test('while matches are checked, the panel says what is waiting and marks busy', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts', 'invoices', 'bills');
  const m = match('a');
  answer = { matches: [m] };
  let release!: (response: Response) => void;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/bank-lines/matches')) return new Promise<Response>(resolve => { release = resolve; });
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  useLedgerStore.setState({
    transactions: [], invoices: [], bills: [], accounts: [makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' })],
    bankLines: [{ ...m.line, workspaceId: 'component-workspace', status: 'pending' } as BankStatementLine],
  });
  render(<Reconciliation />);
  const loading = await screen.findByRole('status', { name: TITLE });
  assert.match(loading.textContent || '', /Checking for matches/);
  assert.equal(loading.getAttribute('aria-busy'), 'true');
  assert.match(loading.className, /\bsr-only\b/, 'the loading message is for screen readers, with no visible card to appear and disappear');
  await act(async () => { release(new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
  await waitFor(() => assert.match(screen.getByRole('region', { name: TITLE }).textContent || '', /1 is ready to record/));
});

test('a viewer sees the matches and no buttons; no match shows nothing', async () => {
  open([match('a')], 'viewer');
  const panel = await screen.findByRole('region', { name: TITLE });
  assert.equal(within(panel).queryAllByRole('button').length, 0);
  cleanup(); calls.length = 0;
  open([match('z')]); answer = { matches: [] };
  await waitFor(() => assert.ok(calls.some(call => call.url.includes('/matches'))));
  await waitFor(() => assert.equal(screen.queryByRole('region', { name: TITLE }), null));
});
