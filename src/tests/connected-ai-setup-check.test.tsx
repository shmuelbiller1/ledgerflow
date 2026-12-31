/**
 * Test-month gap step 5: the setup screen says "ready" only after the server finds an active
 * connected assistant. A copied address is not a connection; a person must finish Allow first.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SetupWizard from '../components/onboarding/SetupWizard';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Workspace } from '../types';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount } from './fixtures';

const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function stubServer() {
  const state = {
    grants: [] as Array<Record<string, unknown>>,
    connectedChecks: 0,
    addresses: [] as Array<{ url: string; method: string }>,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    state.addresses.push({ url, method });
    if (url.includes('/connected-apps') && method === 'GET') {
      state.connectedChecks += 1;
      return new Response(JSON.stringify({
        status: 'success',
        assistantAddress: 'https://books.example.test/.well-known/oauth-protected-resource',
        grants: state.grants,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/commands/workspace.settings')) {
      return new Response(JSON.stringify({ status: 'success', data: { changed: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/commands/workspace.dimensionaxes')) {
      return new Response(JSON.stringify({ status: 'success', data: { dimensions: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return state;
}

function openWorkspace() {
  const workspace = {
    id: 'w1', uid: 'u1', name: 'Northwind Ltd', currency: 'USD', timezone: deviceZone,
    fiscalYearStartMonth: 1, roles: { u1: 'owner' },
  } as unknown as Workspace;
  useAuthStore.setState({
    user: { uid: 'u1', getIdToken: async () => 'token' } as never,
    isGuest: false,
    currentWorkspaceId: workspace.id,
    workspaces: [workspace],
  });
}

beforeEach(() => {
  openWorkspace();
  useLedgerStore.setState({ accounts: [
    makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: 'loan', name: 'Bank Loan', type: 'liability', category: 'Long-term' }),
  ] });
});
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

describe('Setup: connected AI is checked on the server before setup is done', () => {
  test('Continue stays on the AI step until the server lists an active connection', async () => {
    const server = stubServer();
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);

    fireEvent.click(screen.getByLabelText('Services', { exact: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    assert.ok(screen.getByRole('heading', { name: 'Connect your own AI' }));

    fireEvent.click(screen.getByRole('button', { name: 'Yes, show me' }));
    await waitFor(() => assert.ok(screen.getByText(/Press Copy address below/)));
    const before = server.connectedChecks;

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    await waitFor(() => assert.match(screen.getByRole('status').textContent || '', /No assistant is connected/i));
    assert.ok(server.connectedChecks > before, 'Continue asks the server');
    assert.ok(screen.getByRole('heading', { name: 'Connect your own AI' }), 'not ready while no connection exists');
    assert.equal(screen.queryByRole('heading', { name: 'Your books are set up' }), null);

    server.grants = [{ id: 'g1', status: 'active', operations: ['capabilities.read'] }];
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Your books are set up' })));
  });
});
