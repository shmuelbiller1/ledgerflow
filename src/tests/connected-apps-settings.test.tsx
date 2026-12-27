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

describe('Connected external assistants settings', () => {
  test('the address to copy is the one the server gives itself, not the one this page happens to be open on', async () => {
    setComponentWorkspace('owner');
    globalThis.fetch = (async () => json({ grants: [], assistantAddress: 'https://books.example/api/v1/agent/v1/mcp' })) as typeof fetch;
    render(<DeveloperSettings />);
    assert.ok(await screen.findByText('https://books.example/api/v1/agent/v1/mcp'));
    const byHand = screen.getByText('For programmers: connect an app by hand').closest('details');
    assert.equal(byHand?.open, false, 'a code nobody needs is not the first thing on the page');
    assert.ok(byHand?.contains(screen.getByText('Give consent')));
  });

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

    await act(async () => { useAuthStore.setState(state => ({ currentWorkspaceId: 'second-workspace', workspaces: [...state.workspaces, { ...state.workspaces[0], id: 'second-workspace' }] })); });
    assert.equal(screen.queryByText('one-time-code-abc'), null, 'the code from the old workspace is gone');
    await waitFor(() => assert.ok(screen.getByText('New workspace app')));
    await act(async () => { releaseOldList?.(); await Promise.resolve(); });
    assert.equal(screen.queryByText('Old workspace app'), null, 'a late answer from the old workspace is ignored');
    assert.equal(screen.queryByText('one-time-code-abc'), null);
    assert.ok(calls.some(call => call.url.includes('/workspaces/second-workspace/connected-apps')));
  });
});
