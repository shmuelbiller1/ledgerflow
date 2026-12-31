/** The page behind the link a connected app gives (#1470 E15): only the work it sent together, one button to accept it. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import { forgetConnectLink, onKeptLink, rememberConnectLink, takeConnectLink } from '../lib/pendingConnect';

const linkFor = (sandboxId: string, workspaceId = 'w2') => `/?${new URLSearchParams({ sandboxId, workspaceId, draft: 'dr_1' })}#sandbox-review`;
const savedFetch = globalThis.fetch;
const step = (id: string, title: string, state = 'pending', draft = 'dr_1') => ({
  id, position: 1, command: 'journal.create', input: {}, state, failureReason: null,
  preview: { title, lines: [], submittedApp: 'Month-end helper', submittedDraft: draft },
});
const all = ['ready', 'needsInput', 'duplicates', 'separateConfirmation', 'completed', 'needsRecheck', 'failed'];
const reviewOf = (sandboxId: string, steps: Array<ReturnType<typeof step>>) => ({
  id: sandboxId, revision: 'r1', outcome: 'review', accepted: [], skipped: [], steps,
  plan: { categories: { ...Object.fromEntries(all.map(key => [key, []])), ready: steps.filter(row => row.state === 'pending').map(row => row.id) }, skipped: [] },
});
let calls: Array<{ url: string; body?: unknown }> = []; let missing = false;

describe('work a connected app prepared', () => {
  beforeEach(() => {
    calls = []; missing = false;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input); const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      const id = /sandboxes\/([^/]+)/.exec(url)?.[1] ?? '';
      if (missing) return Response.json({ status: 'error', code: 'SANDBOX_NOT_FOUND', message: 'gone' }, { status: 404 });
      const other = step('s3', 'Work sent another day', 'pending', 'dr_2');
      if (url.endsWith('/accept')) return Response.json(reviewOf(id, [step('s1', 'Paper and pens', 'accepted'), step('s2', 'Water bill', 'accepted'), other]));
      if (/sandboxes\/[^/]+$/.test(url)) return Response.json(reviewOf(id, [step('s1', 'Paper and pens'), step('s2', 'Water bill'), other]));
      return Response.json({ sandboxes: [] });
    }) as typeof fetch;
    useAuthStore.setState({ isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', name: 'Harbor Bakery', uid: 'u1', currency: 'USD', roles: { u1: 'owner' } }, { id: 'w2', name: 'Willow Studio', uid: 'u1', currency: 'EUR', roles: { u1: 'owner' } }] as never });
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; forgetConnectLink(); window.history.replaceState(null, '', '/'); });

  test('opens the right books, shows only that work, and one press records exactly it', async () => {
    window.history.replaceState(null, '', linkFor('box-a'));
    render(<SandboxReviewView />);
    await screen.findByText('Paper and pens');
    assert.equal(useAuthStore.getState().currentWorkspaceId, 'w2');
    assert.ok(screen.getByText('In Willow Studio'));
    assert.ok(screen.getByRole('region', { name: 'Work Month-end helper prepared' }));
    assert.equal(screen.queryByText('Work sent another day'), null);
    fireEvent.click(screen.getByRole('button', { name: 'Accept all 2' }));
    await screen.findByText(/Done: 2 recorded, 0 not/);
    assert.deepEqual(calls.find(call => call.url.endsWith('/accept'))?.body, { revision: 'r1', stepIds: ['s1', 's2'] }, 'never the work of another day');
  });

  test('a change to a closed month is shown as a question, with no way to accept it', async () => {
    const kept = step('s1', 'Record a journal entry', 'failed');
    const answer = reviewOf('box-m', [{ ...kept, preview: { ...kept.preview, closedMonth: true } } as typeof kept, step('s2', 'Water bill')]);
    Object.assign(answer.plan.categories, { failed: ['s1'] });
    globalThis.fetch = (async (input: unknown) => Response.json(/sandboxes\/[^/]+$/.test(String(input)) ? answer : { sandboxes: [] })) as typeof fetch;
    window.history.replaceState(null, '', linkFor('box-m'));
    render(<SandboxReviewView />);
    await screen.findByText(/^This month is closed, so nothing was recorded\./);
    assert.equal(screen.getAllByRole('button', { name: 'Accept' }).length, 1, 'only the other change can be accepted');
    assert.equal(screen.getAllByRole('button', { name: 'Remove' }).length, 2);
  });

  test('says so when the work is gone, and leads to everything that waits', async () => {
    missing = true;
    window.history.replaceState(null, '', linkFor('box-b'));
    render(<SandboxReviewView />);
    await screen.findByText('The draft you asked for is closed or has expired.');
    fireEvent.click(screen.getByRole('button', { name: 'See everything that waits' }));
    await screen.findByRole('heading', { name: 'Assistant drafts' });
    assert.doesNotMatch(window.location.search, /draft=/);
  });

  test('books this account cannot open are named as the reason, and nothing is asked for them', async () => {
    window.history.replaceState(null, '', linkFor('box-c', 'w9'));
    render(<SandboxReviewView />);
    await screen.findByText('This work is in books you cannot open with this account.');
    assert.equal(useAuthStore.getState().currentWorkspaceId, 'w1');
    assert.equal(calls.some(call => call.url.includes('w9')), false);
  });

  test('coming back later does not switch the books again', async () => {
    window.history.replaceState(null, '', linkFor('box-d'));
    const first = render(<SandboxReviewView />);
    await waitFor(() => assert.equal(useAuthStore.getState().currentWorkspaceId, 'w2'));
    first.unmount();
    useAuthStore.setState({ currentWorkspaceId: 'w1' });
    render(<SandboxReviewView />);
    await screen.findByRole('heading', { name: 'Assistant drafts' });
    assert.equal(useAuthStore.getState().currentWorkspaceId, 'w1');
  });

  test('the link survives a sign-in that leaves the site, with only the parts it needs', () => {
    window.history.replaceState(null, '', linkFor('box-e').replace('#', '&next=https%3A%2F%2Felsewhere.example#'));
    assert.equal(onKeptLink(), true);
    rememberConnectLink(1_000);
    window.history.replaceState(null, '', '/');
    assert.equal(onKeptLink(), false);
    assert.equal(takeConnectLink(2_000), linkFor('box-e'));
    assert.equal(takeConnectLink(2_000), null);
  });
});
