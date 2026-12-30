/** CONNECTED-APPS: the short list, Manage choices, offers for all apps and the same server checks. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectAiSettings from '../areas/connect-ai/ui/ConnectAiSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { recordingGroupsOf } from '../lib/recordingRules';
import type { PartnerGrantPublic } from '../lib/agentPartnerContract';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

const grant = (more: Partial<PartnerGrantPublic> = {}): PartnerGrantPublic => ({
  id: 'grant-a', clientId: 'partner-sample', clientName: 'ChatGPT', personId: 'person-1', workspaceId: ws,
  purpose: 'Accounts payable assistant', status: 'active',
  policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code_pkce',
  expiresAt: '2027-01-21T10:00:00.000Z', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z',
  revokedAt: null, operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
  budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null,
  newOperations: [], addSafe: false, recording: { recordAlone: null, throughApp: null }, tokenVersion: 1, runs: [], workRequests: [],
  ...more,
});

const ws = 'component-workspace';

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  useAuthStore.setState({ userProfile: null });
});

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('CONNECTED-APPS screen', () => {
  test('one short line per app, Manage opens the three choices and the detailed sections stay', async () => {
    const server = [
      grant({ id: 'grant-alone', clientName: 'ChatGPT', operations: ['capabilities.read', 'reports.read', 'status.read', 'drafts.prepare', 'drafts.record'], recording: { recordAlone: { enabled: true, askAboveCents: 100000, currency: 'USD' }, throughApp: null } }),
      grant({ id: 'grant-read', clientName: 'Claude' }),
    ];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server, assistantAddress: 'https://books.example/api/v1/agent/v1/mcp' });
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    assert.match(screen.getByText(/Records by itself up to/).textContent || '', /1,000\.00/);
    assert.ok(screen.getByRole('heading', { name: 'Claude' }));
    assert.ok(screen.getByText(/Read only · not used yet/));
    assert.equal(screen.queryByText('Add address'), null, 'the unavailable Add address box stays hidden');
    assert.equal(screen.getAllByRole('button', { name: 'Manage' }).length, 2);

    fireEvent.click(screen.getAllByRole('button', { name: 'Manage' })[0]);
    assert.ok(screen.getByRole('heading', { name: 'ChatGPT — what may it do?' }));
    assert.ok(screen.getByRole('radio', { name: /Read only/ }));
    assert.ok(screen.getByRole('radio', { name: /Prepare, I approve/ }));
    assert.ok(screen.getByRole('radio', { name: /Do it without asking/ }));
    assert.ok(screen.getByRole('checkbox', { name: /Bills and credits from vendors/ }));
    assert.ok(screen.getByText('What it may read and prepare'));
    assert.ok(screen.getByText('Record what I approve inside the app'));
    assert.ok(screen.getByText('Ends on, and technical details'));
    fireEvent.click(screen.getByText('What it may read and prepare'));
    assert.ok(screen.getByRole('checkbox', { name: /Prepare invoices, entries, payments/ }));
    assert.ok(screen.getByRole('button', { name: 'Disconnect' }));
  });

  test('a connection key is never offered Do it without asking', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && (init?.method || 'GET') === 'GET') {
        return json({ status: 'success', grants: [grant({ oauthFlow: 'connection_key' })] });
      }
      return json({ status: 'error', message: 'unexpected' }, 500);
    }) as typeof fetch;
    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    assert.ok(screen.getByRole('radio', { name: /Read only/ }));
    assert.ok(screen.getByRole('radio', { name: /Prepare, I approve/ }));
    assert.equal(screen.queryByRole('radio', { name: /Do it without asking/ }), null);
  });

  test('Allow for all apps gives the new abilities to every connected app, and one app can still be chosen alone', async () => {
    const fresh: PartnerGrantPublic['newOperations'] = ['support.report', 'files.upload'];
    let server = [
      grant({ id: 'grant-a', clientName: 'ChatGPT', newOperations: fresh }),
      grant({ id: 'grant-b', clientName: 'Claude', newOperations: fresh }),
    ];
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { permissions: { grantId: string; seen?: string[]; add?: string[] } };
        posts.push(body.permissions);
        server = server.map(row => row.id === body.permissions.grantId
          ? { ...row, newOperations: [], operations: [...row.operations, ...(body.permissions.add ?? [])] as PartnerGrantPublic['operations'] }
          : row);
        return json({ status: 'success', grant: server.find(row => row.id === body.permissions.grantId) });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('2 new things your apps can do'));
    assert.ok(screen.getByText('Allow for all apps gives these to every connected app.'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for all apps' })); });
    await waitFor(() => assert.equal(posts.length, 2));
    assert.deepEqual(posts.map(row => row.grantId).sort(), ['grant-a', 'grant-b']);
    for (const row of posts) {
      assert.deepEqual(row.seen, fresh);
      assert.deepEqual(row.add, fresh);
    }
    await waitFor(() => assert.equal(screen.queryByText('2 new things your apps can do'), null));

    // One app can still be chosen alone.
    server = [grant({ id: 'grant-a', clientName: 'ChatGPT', newOperations: ['support.report'] })];
    cleanup();
    posts.length = 0;
    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('1 new things your apps can do'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    assert.ok(screen.getByText('New: ChatGPT can also do this, if you allow it'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })); });
    await waitFor(() => assert.equal(posts.length, 1));
    assert.deepEqual(posts[0], { grantId: 'grant-a', seen: ['support.report'], add: ['support.report'] });
  });

  test('Manage saves only the deliberate change after the grant changes while it is open', async () => {
    let server = [grant()];
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { permissions: { grantId: string; add?: PartnerGrantPublic['operations']; remove?: PartnerGrantPublic['operations'] } };
        posts.push(body.permissions);
        const permissions = body.permissions;
        server = server.map(row => row.id === permissions.grantId ? {
          ...row,
          operations: row.operations.filter(op => !(permissions.remove ?? []).includes(op)).concat(permissions.add ?? []),
        } : row);
        return json({ status: 'success', grant: server.find(row => row.id === permissions.grantId) });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByText('What it may read and prepare'));
    assert.equal((screen.getByLabelText(/Read the main reports/) as HTMLInputElement).checked, true);
    assert.equal((screen.getByLabelText(/Tell our support/) as HTMLInputElement).checked, false);

    // Another owner removes reports.read and adds support.report while Manage stays open.
    server = [grant({ operations: ['capabilities.read', 'status.read', 'support.report'] })];
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
    await waitFor(() => assert.equal((screen.getByLabelText(/Read the main reports/) as HTMLInputElement).checked, false));
    assert.equal((screen.getByLabelText(/Tell our support/) as HTMLInputElement).checked, true);

    fireEvent.click(screen.getByLabelText(/Read everything in these books/));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => assert.equal(posts.length, 1));
    assert.deepEqual(posts[0], { grantId: 'grant-a', add: ['books.read'], remove: [], addWork: [], removeWork: [], seen: [] });
  });

  test('Allow inside Manage does not make the next Save take the new ability away', async () => {
    let server = [grant({ newOperations: ['support.report'] })];
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { permissions: { grantId: string; add?: PartnerGrantPublic['operations'] } };
        posts.push(body.permissions);
        server = server.map(row => row.id === body.permissions.grantId
          ? { ...row, newOperations: [], operations: [...row.operations, ...(body.permissions.add ?? [])] as PartnerGrantPublic['operations'] }
          : row);
        return json({ status: 'success', grant: server.find(row => row.id === body.permissions.grantId) });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })); });
    await waitFor(() => assert.equal(posts.length, 1));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(posts.length, 1, 'Save sends nothing because the newly allowed ability is already in the baseline');
  });

  test('a pending schedule change locks Save and other schedule actions until its response lands', async () => {
    const schedule = (enabled: boolean): PartnerGrantPublic['schedules'][number] => ({
      id: 'sched-1', workRequestId: 'work-1', kind: 'draft_bill', frequency: 'daily', timeUtc: '09:00', enabled,
      createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z', lastRunAt: null, nextRunAt: '2026-12-23T09:00:00.000Z',
    });
    let server = [grant({ schedules: [schedule(true)] })];
    let releaseToggle: (() => void) | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps/grant-a/schedules/sched-1`) && method === 'PATCH') {
        server = [grant({ schedules: [schedule(false)] })];
        return new Promise<Response>(resolve => {
          releaseToggle = () => resolve(json({ status: 'success', grant: server[0] }));
        });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByText('Ends on, and technical details'));
    assert.ok(screen.getByText(/active · next/));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => assert.ok(releaseToggle));

    assert.equal((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled, true, 'Save waits for the schedule change');
    assert.equal((screen.getByRole('button', { name: /Working/ }) as HTMLButtonElement).disabled, true);
    assert.equal((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled, true);

    await act(async () => { releaseToggle!(); });
    await waitFor(() => assert.ok(screen.getByText(/paused · next/)));
    assert.equal(screen.queryByText(/active · next/), null);
    assert.equal((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled, false);
  });

  test('after a save, Manage shows the stored schedule changed by another device', async () => {
    const schedule = (enabled: boolean): PartnerGrantPublic['schedules'][number] => ({
      id: 'sched-1', workRequestId: 'work-1', kind: 'draft_bill', frequency: 'daily', timeUtc: '09:00', enabled,
      createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z', lastRunAt: null, nextRunAt: '2026-12-23T09:00:00.000Z',
    });
    let server = [grant({ schedules: [schedule(true)] })];
    let releaseSave: (() => void) | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { permissions: { add?: PartnerGrantPublic['operations'] } };
        const operations = [...server[0].operations, ...(body.permissions.add ?? [])] as PartnerGrantPublic['operations'];
        // The save response was built before another device paused the schedule; the stored grant is paused.
        const stale = { ...server[0], operations, schedules: [schedule(true)] };
        server = [{ ...server[0], operations, schedules: [schedule(false)] }];
        return new Promise<Response>(resolve => {
          releaseSave = () => resolve(json({ status: 'success', grant: stale }));
        });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByText('What it may read and prepare'));
    fireEvent.click(screen.getByLabelText(/Tell our support/));
    fireEvent.click(screen.getByText('Ends on, and technical details'));
    assert.ok(screen.getByText(/active · next/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => assert.ok(releaseSave));

    await act(async () => { releaseSave!(); });
    await waitFor(() => assert.ok(screen.getByText(/paused · next/)));
    assert.equal(screen.queryByText(/active · next/), null);
    assert.equal((screen.getByLabelText(/Tell our support/) as HTMLInputElement).checked, true);
  });

  test('Do it without asking saves the draft abilities first, then the amount in the books currency', async () => {
    let server = [grant()];
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        calls.push({ method, body });
        const permissions = body.permissions as { grantId: string; add?: PartnerGrantPublic['operations']; remove?: PartnerGrantPublic['operations'] };
        server = server.map(row => row.id === permissions.grantId ? {
          ...row,
          operations: row.operations.filter(op => !(permissions.remove ?? []).includes(op)).concat(permissions.add ?? []),
        } : row);
        return json({ status: 'success', grant: server[0] });
      }
      if (url.endsWith(`/workspaces/${ws}/connected-apps/grant-a/recording`) && method === 'PATCH') {
        calls.push({ method, body });
        server = [{
          ...server[0],
          recording: {
            recordAlone: { enabled: true, askAboveCents: Number(body.askAboveCents), askAbovePerDayCents: body.askAbovePerDayCents as number | undefined, currency: 'USD' },
            throughApp: null, groups: body.groups as string[],
          },
        }];
        return json({ status: 'success', grant: server[0] });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByRole('radio', { name: /Do it without asking/ }));
    const amount = screen.getByLabelText('Ask me above (you type it)');
    fireEvent.change(amount, { target: { value: '1000' } });
    fireEvent.blur(amount);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });

    await waitFor(() => assert.equal(calls.length, 2));
    assert.equal(calls[0].method, 'POST');
    const permissions = calls[0].body.permissions as { grantId: string; add: string[]; remove: string[]; seen: string[] };
    assert.equal(permissions.grantId, 'grant-a');
    assert.deepEqual(permissions.remove, []);
    assert.ok(permissions.add.includes('drafts.prepare'));
    assert.ok(permissions.add.includes('drafts.record'));
    assert.deepEqual(permissions.seen, []);

    assert.equal(calls[1].method, 'PATCH');
    assert.equal(calls[1].body.mode, 'record_alone');
    assert.equal(calls[1].body.enabled, true);
    assert.equal(calls[1].body.askAboveCents, 100000, '1000 USD dollars is 100000 cents');
    assert.equal(calls[1].body.askAbovePerDayCents, null);
    assert.deepEqual(calls[1].body.groups, [...recordingGroupsOf(undefined)]);
    assert.match(screen.getByRole('status').textContent || '', /Saved/);
  });

  test('Do it without asking refuses to save with no amount and sends nothing', async () => {
    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && (init?.method || 'GET') === 'GET') return json({ status: 'success', grants: [grant()] });
      calls += 1;
      return json({ status: 'error', message: 'should not be called' }, 500);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByRole('radio', { name: /Do it without asking/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    assert.match(screen.getByRole('alert').textContent || '', /Type the amount/);
    assert.equal(calls, 0, 'no permission or recording request leaves the browser');
  });

  test('moving from Do it without asking back to Prepare turns recording off and takes drafts.record away', async () => {
    let server = [grant({
      operations: ['capabilities.read', 'reports.read', 'status.read', 'drafts.prepare', 'drafts.record'],
      recording: { recordAlone: { enabled: true, askAboveCents: 100000, currency: 'USD' }, throughApp: null },
    })];
    const calls: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (url.includes('/connect-ai/events')) return json({ status: 'success' });
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') return json({ status: 'success', grants: server });
      calls.push({ method, url, body });
      if (url.endsWith('/recording') && method === 'PATCH') {
        server = [{ ...server[0], recording: { recordAlone: null, throughApp: null } }];
        return json({ status: 'success', grant: server[0] });
      }
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'POST') {
        const permissions = body.permissions as { remove: string[] };
        server = [{ ...server[0], operations: server[0].operations.filter(op => !permissions.remove.includes(op)) }];
        return json({ status: 'success', grant: server[0] });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('ChatGPT'));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByRole('radio', { name: /Prepare, I approve/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });

    await waitFor(() => assert.equal(calls.length, 2));
    assert.equal(calls[0].method, 'PATCH');
    assert.match(calls[0].url, /\/recording$/);
    assert.deepEqual(calls[0].body, { mode: 'record_alone', enabled: false });
    assert.equal(calls[1].method, 'POST');
    const permissions = calls[1].body.permissions as { add: string[]; remove: string[] };
    assert.deepEqual(permissions.remove, ['drafts.record']);
    assert.deepEqual(permissions.add, []);
  });
});
