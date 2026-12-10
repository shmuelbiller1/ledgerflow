import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Projects from '../components/projects/Projects';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase, guestSession, writeGuestBatch } from '../lib/db/guestDatabase';
import { loadGuestCompany } from '../lib/guestCompany';

const oldFetch = globalThis.fetch;
let record: Record<string, unknown> | null;
let failure: boolean;
const value = (workspaceId = 'component-workspace') => ({ workspaceId, name: 'Office fit-out', type: 'general', status: 'active', description: 'Renovation', budgetCents: 990000 });
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('projects', 'transactions', 'accounts', 'bills', 'budgets', 'vendors');
  useLedgerStore.setState({ projects: [], transactions: [], accounts: [], bills: [], vendors: [], budgets: [], truncatedCollections: { projects: true, transactions: true } });
  useUIStore.setState({ focusRecord: { type: 'project', id: 'p1' } });
  record = null; failure = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/rest/v1/projects')) return reply(failure ? { message: 'Offline' } : record ? [{ id: 'p1', data: record }] : [], failure ? 400 : 200);
    return reply({});
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = oldFetch; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); await getSupabase().auth.dispose(); });

test('opens an exact project beyond the capped list without exposing incomplete figures or edits', async () => {
  record = value();
  render(<Projects />);
  assert.ok(screen.getByText('Loading the linked project…'));
  assert.ok(await screen.findByRole('heading', { name: 'Office fit-out' }));
  assert.ok(screen.getByText(/Figures are omitted/));
  assert.doesNotMatch(document.body.textContent || '', /9,900|990000/);
  assert.equal(screen.queryByRole('button', { name: /edit|delete/i }), null);
  assert.equal(screen.getByRole('heading', { name: 'Office fit-out' }).closest('[aria-current]')?.getAttribute('aria-current'), 'true');
});

test('rejects a foreign record, even when the stale list contains it', async () => {
  record = value('other-workspace');
  useLedgerStore.setState({ projects: [{ ...value('other-workspace'), id: 'p1' } as never] });
  render(<Projects />);
  assert.ok(await screen.findByText('That project was not found in these books.'));
  assert.equal(screen.queryByText('Office fit-out'), null);
});

test('an error is retryable, and changing book or identity immediately invalidates the result', async () => {
  failure = true;
  render(<Projects />);
  assert.ok(await screen.findByText(/could not be checked/));
  failure = false; record = value();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByRole('heading', { name: 'Office fit-out' }));
  const user = useAuthStore.getState().user!;
  record = null;
  act(() => useAuthStore.setState({ user: { ...user, uid: 'other-user' } }));
  assert.equal(screen.queryByText('Office fit-out'), null);
  assert.ok(await screen.findByText('That project was not found in these books.'));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.equal(screen.queryByText('Office fit-out'), null);
});

test('late project reads cannot populate a different workspace', async () => {
  let resolveFirst: ((response: Response) => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/rest/v1/projects')) {
      if (!resolveFirst) return new Promise<Response>(resolve => { resolveFirst = resolve; });
      return reply([]);
    }
    return reply({});
  }) as typeof fetch;
  render(<Projects />);
  await waitFor(() => assert.ok(resolveFirst));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  await act(async () => resolveFirst!(reply([{ id: 'p1', data: value() }])));
  assert.ok(await screen.findByText('That project was not found in these books.'));
  assert.equal(screen.queryByText('Office fit-out'), null);
});

test('All projects leaves the record view and clears its URL', async () => {
  record = value();
  act(() => useUIStore.getState().openRecord({ type: 'project', id: 'p1' }));
  render(<Projects />);
  assert.ok(await screen.findByRole('heading', { name: 'Office fit-out' }));
  fireEvent.click(screen.getByRole('button', { name: 'All projects' }));
  assert.equal(useUIStore.getState().focusRecord, null);
  assert.equal(window.location.hash, '#projects');
  assert.ok(screen.getByRole('heading', { name: 'Project & Initiative Tracking' }));
});


test('a new guest session invalidates and re-reads the linked project without an auth transition', async () => {
  useAuthStore.setState({ user: null, isGuest: false });
  useAuthStore.getState().setIsGuest(true);
  loadGuestCompany();
  writeGuestBatch([{ op: 'set', table: 'projects', id: 'p1', data: value('guest') }], guestSession()!);
  render(<Projects />);
  assert.ok(await screen.findByRole('heading', { name: 'Office fit-out' }));
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => { requests.push(String(input)); return reply([]); }) as typeof fetch;
  act(() => endGuestDatabase());
  assert.equal(screen.queryByText('Office fit-out'), null);
  assert.ok(screen.getByText('Loading the linked project…'));
  await act(async () => { await Promise.resolve(); });
  assert.equal(requests.some(url => url.includes('/rest/v1/projects')), false, 'closed sample must not fall through to live reads');
  act(() => startGuestDatabase());
  await act(async () => { await Promise.resolve(); });
  assert.ok(screen.getByText('Loading the linked project…'));
  assert.equal(screen.queryByText('That project was not found in these books.'), null);
  assert.equal(screen.queryByText(/could not be checked/), null);
  assert.equal(requests.some(url => url.includes('/rest/v1/projects')), false, 'uninitialized sample must not fall through to live reads');
  act(() => initializeGuestDatabase({ workspaces: { guest: { id: 'guest' } }, projects: { p1: { ...value('guest'), name: 'New sample project' } } }));
  assert.equal(screen.queryByText('Office fit-out'), null);
  assert.ok(await screen.findByRole('heading', { name: 'New sample project' }));
  act(() => useAuthStore.getState().setIsGuest(false));
});


test('signing in again as the same user hides the previous record until a fresh read', async () => {
  record = value();
  render(<Projects />);
  assert.ok(await screen.findByRole('heading', { name: 'Office fit-out' }));
  let resolveNext: ((response: Response) => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/rest/v1/projects')
    ? new Promise<Response>(resolve => { resolveNext = resolve; }) : reply({})) as typeof fetch;
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.getState().setUser(user));
  assert.equal(screen.queryByText('Office fit-out'), null);
  assert.ok(screen.getByText('Loading the linked project…'));
  await waitFor(() => assert.ok(resolveNext));
  await act(async () => resolveNext!(reply([])));
  assert.ok(await screen.findByText('That project was not found in these books.'));
});
