import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Dashboard from '../components/Dashboard';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async input => new Response(JSON.stringify(String(input).includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
});
// Close the database client opened by the screen so the test process can finish.
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; window.history.replaceState({}, '', '/'); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('first-run decision waits for both collections from the current workspace', async () => {
  const ws = setComponentWorkspace();
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  render(<Dashboard />);

  assert.match(screen.getByRole('status').textContent || '', /Loading your books/);
  assert.equal(screen.queryByText('Set up your books'), null);

  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); });
  assert.match(screen.getByRole('status').textContent || '', /Loading your books/,
    'an empty transaction snapshot alone does not establish that setup is needed');

  await act(async () => { useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(screen.getByRole('heading', { name: 'Set up your books' }));

  // A workspace switch clears the ledger cache synchronously, before the new load effect.
  const next = { ...ws, id: 'other-books', name: 'Other books' };
  await act(async () => { useAuthStore.getState().setWorkspaces([ws, next]); useAuthStore.getState().setCurrentWorkspaceId(next.id); });
  assert.match(screen.getByRole('status').textContent || '', /Loading your books/,
    'ready flags from previous books must never choose a setup screen');
  await act(async () => { useDataNeedsStore.getState().resetLoaded(next.id); });
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(screen.getByRole('heading', { name: 'Set up your books' }));
});

test('a previously completed empty workspace stays a dashboard, not first-time onboarding', async () => {
  const ws = setComponentWorkspace();
  useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z' }]);
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  render(<Dashboard />);

  assert.match(screen.getByRole('status').textContent || '', /Loading your books/);
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(screen.getByRole('region', { name: 'Dashboard widgets' }));
  assert.equal(screen.queryByText('Set up your books'), null);
  assert.equal(screen.queryByText('Your Ledger is Ready.'), null);
});

test('a failed core collection shows a working retry rather than guessing new books', async () => {
  const ws = setComponentWorkspace();
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  render(<Dashboard />);
  await act(async () => { useDataNeedsStore.getState().markFailed('transactions', 'offline'); });
  assert.match(screen.getByRole('alert').textContent || '', /Could not load your books/);
  assert.equal(screen.queryByText('Set up your books'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.equal(useDataNeedsStore.getState().failed.transactions, undefined);
});

test('a setupReview link opens the waiting plan on books that are already set up', async () => {
  const ws = setComponentWorkspace();
  useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' }]);
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  const plan = { business: { currency: 'USD', summary: 'Waiting plan on existing books.' }, labels: [], accounts: [], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/setup-plan/pending/p1')) {
      return new Response(JSON.stringify({ status: 'success', pending: { id: 'p1', plan } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?setupReview=p1');
  render(<Dashboard />);
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(await screen.findByRole('heading', { name: 'Let Flo set up your books' }));
  assert.ok(await screen.findByText('Waiting plan on existing books.'));
  assert.equal(screen.queryByRole('region', { name: 'Dashboard widgets' }), null);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Use this plan' })));
});

test('approving a setupReview plan on set-up books returns to the dashboard', async () => {
  const ws = setComponentWorkspace();
  useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' }]);
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  const plan = { business: { currency: 'USD', summary: 'Waiting plan on existing books.' }, labels: [], accounts: [], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };
  let approved = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/setup-plan/pending/p1/approve') && init?.method === 'POST') {
      approved = true;
      return new Response(JSON.stringify({ status: 'success', accounts: 0, labels: 0, values: 0, rules: 0, notSaved: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/setup-plan/pending/p1')) {
      return new Response(JSON.stringify({ status: 'success', pending: { id: 'p1', plan } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?setupReview=p1');
  render(<Dashboard />);
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(await screen.findByRole('heading', { name: 'Let Flo set up your books' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Use this plan' })));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this plan' })); });
  await waitFor(() => assert.ok(screen.getByRole('region', { name: 'Dashboard widgets' })));
  assert.equal(approved, true);
  assert.equal(screen.queryByRole('heading', { name: 'Let Flo set up your books' }), null);
  assert.equal(new URL(window.location.href).searchParams.has('setupReview'), false);
});

test('back from a setupReview link returns to the dashboard without approving', async () => {
  const ws = setComponentWorkspace();
  useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' }]);
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  const plan = { business: { currency: 'USD', summary: 'Waiting plan on existing books.' }, labels: [], accounts: [], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };
  let approved = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/setup-plan/pending/p1/approve') && init?.method === 'POST') {
      approved = true;
      return new Response(JSON.stringify({ status: 'success', accounts: 0, labels: 0, values: 0, rules: 0, notSaved: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/setup-plan/pending/p1')) {
      return new Response(JSON.stringify({ status: 'success', pending: { id: 'p1', plan } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?setupReview=p1');
  render(<Dashboard />);
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  assert.ok(await screen.findByRole('heading', { name: 'Let Flo set up your books' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Use this plan' })));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back' })); });
  await waitFor(() => assert.ok(screen.getByRole('region', { name: 'Dashboard widgets' })));
  assert.equal(approved, false);
  assert.equal(screen.queryByRole('heading', { name: 'Let Flo set up your books' }), null);
  assert.equal(new URL(window.location.href).searchParams.has('setupReview'), false);
});

test('a setupReview link with a workspace opens that workspace when the person has it', async () => {
  const first = setComponentWorkspace();
  const second = { ...first, id: 'second-books', name: 'Second books', setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' };
  useAuthStore.setState({ workspaces: [{ ...first, setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' }, second], currentWorkspaceId: first.id });
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(first.id);
  const plan = { business: { currency: 'USD', summary: 'Waiting plan on the second business.' }, labels: [], accounts: [], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] };
  let asked = '';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/setup-plan/pending/p1')) {
      asked = url;
      return new Response(JSON.stringify({ status: 'success', pending: { id: 'p1', plan } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?setupReview=p1&workspaceId=second-books');
  render(<Dashboard />);
  await waitFor(() => assert.equal(useAuthStore.getState().currentWorkspaceId, 'second-books'));
  await act(async () => {
    const data = useDataNeedsStore.getState();
    data.resetLoaded('second-books');
    data.markLoaded('transactions');
    data.markLoaded('accounts');
  });
  assert.ok(await screen.findByRole('heading', { name: 'Let Flo set up your books' }));
  assert.ok(await screen.findByText('Waiting plan on the second business.'));
  assert.match(asked, /\/workspaces\/second-books\/setup-plan\/pending\/p1$/);
  assert.equal(new URL(window.location.href).searchParams.get('workspaceId'), 'second-books');
  assert.equal(useAuthStore.getState().currentWorkspaceId, 'second-books');
});

test('a setupReview link for books the person does not have says plainly what is wrong', async () => {
  const ws = setComponentWorkspace();
  useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z', currency: 'USD' }]);
  useLedgerStore.setState({ transactions: [], accounts: [] });
  useDataNeedsStore.getState().resetLoaded(ws.id);
  let asked = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/setup-plan/')) asked = true;
    return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : { banks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?setupReview=p1&workspaceId=gone-books');
  render(<Dashboard />);
  await act(async () => { useDataNeedsStore.getState().markLoaded('transactions'); useDataNeedsStore.getState().markLoaded('accounts'); });
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent || '', /not available|do not have access/);
  assert.equal(asked, false, 'no review request goes to books this person does not have');
  assert.ok(screen.getByRole('button', { name: 'Back' }));
});
