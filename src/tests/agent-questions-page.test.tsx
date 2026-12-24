/** What connected apps ask, answered together (#1470 E17): nothing shown when nothing waits, and an answer can become a rule. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import SandboxReviewView from '../components/ledger/SandboxReviewView';

const savedFetch = globalThis.fetch;
const line = { date: '2026-03-11', description: 'HARBOR PRINT SHOP 4412', amountCents: -2500, currency: 'JPY' };
let apps: unknown[] = [];
let calls: Array<{ url: string; body?: { answers?: unknown[]; input?: { rule: { condition: unknown; action: { targetAccountId: string } } } } }> = [];

describe('questions of connected apps', () => {
  beforeEach(() => {
    calls = [];
    apps = [{ grantId: 'g1', app: 'Bills helper', questions: [
      { id: 'q1', question: 'What was this for?', askedAt: '2026-03-12', line, choices: [{ label: 'Office supplies', accountId: 'exp' }, { label: 'A private purchase' }] },
      { id: 'q2', question: 'Who is Riverside?', askedAt: '2026-03-12' },
      { id: 'q3', question: 'Which month?', askedAt: '2026-03-12' },
    ] }];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input); const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.endsWith('/answers')) { const saved = (body.answers as Array<{ id: string }>).map(row => row.id); apps = []; return Response.json({ status: 'success', saved }); }
      if (url.endsWith('/agent-questions')) return Response.json({ status: 'success', apps });
      return Response.json({ sandboxes: [], status: 'success', data: {} });
    }) as typeof fetch;
    useAuthStore.setState({ isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', name: 'Harbor Bakery', uid: 'u1', currency: 'USD', roles: { u1: 'owner' } }, { id: 'w2', name: 'Willow Studio', uid: 'u1', currency: 'EUR', roles: { u1: 'owner' } }] as never });
    useLedgerStore.setState({ accounts: [{ id: 'exp', name: 'Office Supplies', code: '6000', type: 'expense' }] as never });
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; window.history.replaceState(null, '', '/'); });

  test('one press sends what was answered, and the rule the person ticked', async () => {
    render(<SandboxReviewView />);
    await screen.findByText('What was this for?');
    assert.ok(screen.getByText(/2,500/), 'yen has no cents');
    assert.equal(screen.queryByRole('checkbox', { name: /^Suggest this account/ }), null, 'a rule needs an account');
    fireEvent.click(screen.getByRole('radio', { name: 'Office supplies' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Suggest this account from now on when a bank line says/ }));
    fireEvent.click(screen.getAllByRole('radio', { name: 'I do not know' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 of 3 answers' }));
    await waitFor(() => assert.ok(calls.some(call => call.url.includes('autorule.create'))));
    assert.deepEqual(calls.find(call => call.url.endsWith('/answers'))?.body, { answers: [
      { grantId: 'g1', id: 'q1', answer: 'Office supplies', accountId: 'exp' }, { grantId: 'g1', id: 'q2', skip: true },
    ] });
    assert.equal(calls.find(call => call.url.includes('autorule.create'))?.body?.input?.rule.action.targetAccountId, 'exp');
    await waitFor(() => assert.equal(screen.queryByText('What was this for?'), null));
  });

  test('a typed reply is enough, with or without an account', async () => {
    render(<SandboxReviewView />);
    await screen.findByText('What was this for?');
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send 0 of 3 answers' });
    assert.equal(send.disabled, true);
    const words = screen.getAllByLabelText('In your own words');
    fireEvent.change(words[0], { target: { value: 'Flyers' } });
    fireEvent.change(screen.getByLabelText('Which account it belongs to (optional)'), { target: { value: 'exp' } });
    fireEvent.change(words[1], { target: { value: 'A customer' } });
    fireEvent.change(words[2], { target: { value: 'March' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send all answers' }));
    await waitFor(() => assert.deepEqual(calls.find(call => call.url.endsWith('/answers'))?.body?.answers, [
      { grantId: 'g1', id: 'q1', answer: 'Flyers', accountId: 'exp' }, { grantId: 'g1', id: 'q2', answer: 'A customer' }, { grantId: 'g1', id: 'q3', answer: 'March' },
    ]));
    assert.equal(calls.some(call => call.url.includes('autorule.create')), false, 'never a rule by itself');
  });

  test('more answers than one request may hold are sent in parts', async () => {
    apps = [1, 2, 3].map(n => ({ grantId: `g${n}`, app: `App ${n}`, questions: Array.from({ length: 40 }, (_, i) => ({ id: `g${n}q${i}`, question: `Question ${n}-${i}?`, askedAt: '2026-03-12' })) }));
    render(<SandboxReviewView />);
    await screen.findByText('Question 3-39?');
    for (const skip of document.querySelectorAll<HTMLInputElement>('input[type="radio"]')) fireEvent.click(skip);
    fireEvent.click(screen.getByRole('button', { name: 'Send all answers' }));
    await waitFor(() => assert.deepEqual(calls.filter(call => call.url.endsWith('/answers')).map(call => call.body?.answers?.length), [100, 20]));
  });

  test('the drafts page says nothing about questions when none wait; the link of an app does', async () => {
    apps = [];
    const page = render(<SandboxReviewView />);
    await screen.findByRole('heading', { name: 'Assistant drafts' });
    assert.equal(screen.queryByText('Questions from your connected apps'), null);
    page.unmount();
    window.history.replaceState(null, '', `/?${new URLSearchParams({ sandboxId: 'questions', workspaceId: 'w2', draft: 'questions' })}#sandbox-review`);
    render(<SandboxReviewView />);
    await screen.findByText('No question waits for you.');
    assert.equal(useAuthStore.getState().currentWorkspaceId, 'w2', 'the link opens the right books');
    assert.ok(screen.getByRole('heading', { name: 'Questions for you' }));
    fireEvent.click(screen.getByRole('button', { name: 'See everything that waits' }));
    await screen.findByRole('heading', { name: 'Assistant drafts' });
    assert.equal(screen.queryByText('The draft you asked for is closed or has expired.'), null);
  });
});
