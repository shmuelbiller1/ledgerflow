/**
 * Section E (#1470): the one-time consent code and connected-app list belong to one workspace and
 * one person. Switching workspace remounts the panel with clear state and ignores old responses.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DeveloperSettings from '../components/platform/settings/DeveloperSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const grant = (id: string, clientName: string) => ({
  id, clientId: 'partner-sample', clientName, purpose: 'Accounts payable assistant', status: 'active',
  policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code', expiresAt: '2027-01-21T10:00:00.000Z',
  createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z', revokedAt: null,
  operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
  budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null,
});

interface KindsApi { id: string; name: string; saved: string[]; patches: string[][]; refreshes: number }

const kindsApi = (api: KindsApi) => (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method || 'GET';
  const kindsPath = `/connected-apps/${api.id}/recording-groups`;
  if (url.includes(kindsPath) && method === 'GET') return json({ status: 'success', groups: api.saved });
  if (url.includes(kindsPath) && method === 'PATCH') {
    api.saved = (JSON.parse(String(init?.body)) as { groups: string[] }).groups;
    api.patches.push(api.saved);
    return json({ status: 'success', groups: api.saved });
  }
  if (url.includes('/workspaces/component-workspace/connected-apps') && method === 'GET') {
    api.refreshes += 1;
    return json({ grants: [{ ...grant(api.id, api.name), recording: { recordAlone: null, throughApp: null, groups: api.saved } }] });
  }
  return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
}) as typeof fetch;

describe('Connected external assistants settings', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('workspace switch clears the one-time consent code and ignores the old workspace answer', async () => {
    setComponentWorkspace('owner');
    let releaseOldList: (() => void) | null = null;
    let oldListCalls = 0;
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      calls.push({ url, method });
      if (url.includes('/workspaces/component-workspace/connected-apps') && method === 'GET') {
        oldListCalls += 1;
        if (oldListCalls === 1) {
          return new Promise<Response>(resolve => {
            releaseOldList = () => resolve(json({ grants: [grant('grant-old', 'Old workspace app')] }));
          });
        }
        return json({ grants: [grant('grant-old', 'Old workspace app')] });
      }
      if (url.includes('/workspaces/component-workspace/connected-apps') && method === 'POST') {
        return json({
          grant: grant('grant-old', 'Old workspace app'), authorizationCode: 'one-time-code-abc',
          codeExpiresAt: '2026-12-22T10:15:00.000Z', codeChallengeRequired: false,
          tokenEndpoint: '/api/v1/agent/v1/oauth/token', mcpEndpoint: '/api/v1/agent/mcp',
        }, 201);
      }
      if (url.includes('/workspaces/second-workspace/connected-apps') && method === 'GET') {
        return json({ grants: [grant('grant-new', 'New workspace app')] });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<DeveloperSettings />);
    await waitFor(() => assert.ok(calls.some(call => call.url.includes('/workspaces/component-workspace/connected-apps') && call.method === 'GET')));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give consent' })); });
    await waitFor(() => assert.ok(screen.getByText('one-time-code-abc')));
    assert.ok(screen.getAllByText('grant-old').length >= 1, 'the grant ID needed by the token exchange is shown');
    assert.ok(screen.getByText('Old workspace app'));

    await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'second-workspace' }); });
    assert.equal(screen.queryByText('one-time-code-abc'), null, 'the code from the old workspace is gone');
    await waitFor(() => assert.ok(screen.getByText('New workspace app')));
    await act(async () => { releaseOldList?.(); await Promise.resolve(); });
    assert.equal(screen.queryByText('Old workspace app'), null, 'a late answer from the old workspace is ignored');
    assert.equal(screen.queryByText('one-time-code-abc'), null);
    assert.ok(calls.some(call => call.url.includes('/workspaces/second-workspace/connected-apps')));
  });

  test('E19: the kinds switches show the saved kinds and save a change', async () => {
    setComponentWorkspace('owner', 'USD');
    const api: KindsApi = { id: 'grant-kinds', name: 'Kinds helper', saved: ['sales', 'bills'], patches: [], refreshes: 0 };
    globalThis.fetch = kindsApi(api);
    render(<DeveloperSettings />);
    const sales = await screen.findByRole('checkbox', { name: 'Sales: invoices, quotes and credit notes' }) as HTMLInputElement;
    const bills = screen.getByRole('checkbox', { name: 'Bills and vendor credits' }) as HTMLInputElement;
    const payments = screen.getByRole('checkbox', { name: 'Payments from customers' }) as HTMLInputElement;
    await waitFor(() => assert.equal(sales.checked, true));
    assert.deepEqual([sales.checked, bills.checked, payments.checked], [true, true, false]);
    await waitFor(() => assert.equal(payments.disabled, false));
    fireEvent.click(payments);
    await waitFor(() => assert.deepEqual(api.patches, [['sales', 'bills', 'payments']]));
    await waitFor(() => assert.equal(payments.checked, true));
  });

  test('E19: a refreshed grant updates the kinds before the next save', async () => {
    setComponentWorkspace('owner', 'USD');
    const api: KindsApi = { id: 'grant-refresh', name: 'Refresh helper', saved: ['sales', 'bills'], patches: [], refreshes: 0 };
    globalThis.fetch = kindsApi(api);
    render(<DeveloperSettings />);
    const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    const checks = () => ['Sales: invoices, quotes and credit notes', 'Bills and vendor credits', 'Payments from customers'].map(name => box(name).checked);
    await screen.findByRole('checkbox', { name: 'Sales: invoices, quotes and credit notes' });
    await waitFor(() => assert.deepEqual(checks(), [true, true, false]));
    api.saved = ['sales'];
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
    await waitFor(() => assert.equal(api.refreshes, 2));
    await waitFor(() => assert.deepEqual(checks(), [true, false, false]));
    fireEvent.click(box('Payments from customers'));
    await waitFor(() => assert.deepEqual(api.patches, [['sales', 'payments']]));
  });
});
