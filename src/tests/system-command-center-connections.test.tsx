import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

beforeEach(() => setComponentWorkspace());
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const tenant = { id: 'workspace-1', name: 'Example', plan: 'pro', concurrentUserLimit: 50, activeUserCount: 1, seatCount: 1, maxSeats: 3, computeCreditBalance: 900, apiQuotaTotalCentsUsed: 0, apiQuotaMonthlyLimitCents: 0, creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, txCount: 0, requestCount: 0, errorCount: 0 };

test('admin reads use authenticated routes; unsafe workspace actions stay disabled even after a successful telemetry response', async t => {
  const calls: { url: string; options?: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input); calls.push({ url, options });
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [tenant], liveLogs: [] });
    if (url === '/api/v1/admin/users') return Response.json({ status: 'success', users: [] });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    return new Response('unexpected', { status: 500 });
  });
  render(<SystemCommandCenter />);
  await waitFor(() => assert.ok(screen.getAllByText('Example').length >= 1));
  assert.ok(calls.some(call => call.url === '/api/v1/admin/users'));
  const telemetryCall = calls.find(call => call.url === '/api/v1/admin/telemetry');
  assert.equal((telemetryCall?.options?.headers as Record<string, string>).Authorization, 'Bearer test-token');
  assert.equal((screen.getByRole('button', { name: 'Sync to All Workspaces' }) as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole('button', { name: 'Save baseline pricing' }) as HTMLButtonElement).disabled, true);
  // the telemetry tenant row (first match) opens the policy dialog; the B5 detail panel lists the same tenant
  fireEvent.click(screen.getAllByText('Example')[0]);
  fireEvent.submit(screen.getByRole('button', { name: 'Save baseline pricing' }).closest('form')!);
  assert.equal(calls.filter(call => call.options?.method === 'PUT').length, 0);
  // #1335 E14: the list is no longer cut at 100, so the screen says what is counted and what is only a sample
  assert.ok(screen.getByText(/counted in the database/));
  assert.ok(screen.getByText(/not from all traffic/));
});

test('telemetry refusal is visible instead of an empty successful workspace list', async t => {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => String(input) === '/api/v1/admin/telemetry'
    ? new Response('denied', { status: 403 }) : Response.json({ status: 'success', users: [] }));
  render(<SystemCommandCenter />);
  await waitFor(() => assert.ok(screen.getByText('Admin telemetry returned HTTP 403.')));
  assert.equal(screen.queryByText('No workspaces detected on server'), null);
});

test('global config saves the server response data without copying server metadata into the next strict PUT', async t => {
  const config = { creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, maxRegistrationLimit: 100, freeWorkspaceTxCap: 100 };
  const payloads: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (url === '/api/v1/admin/users') return Response.json({ status: 'success', users: [] });
    if (url === '/api/v1/admin/global-config' && options?.method === 'PUT') {
      payloads.push(JSON.parse(String(options.body)));
      return Response.json({ status: 'success', data: { ...config, updatedAt: 'server timestamp' } });
    }
    return Response.json({ status: 'success', globalAdminConfig: { ...config, updatedAt: 'old timestamp' } });
  });
  render(<SystemCommandCenter />);
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Save baseline pricing' }) as HTMLButtonElement).disabled, false));
  fireEvent.submit(screen.getByRole('button', { name: 'Save baseline pricing' }).closest('form')!);
  await waitFor(() => assert.equal(payloads.length, 1));
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Save baseline pricing' }) as HTMLButtonElement).disabled, false));
  fireEvent.submit(screen.getByRole('button', { name: 'Save baseline pricing' }).closest('form')!);
  await waitFor(() => assert.equal(payloads.length, 2));
  assert.deepEqual(payloads, [config, config]);
});

test('admin users refusal is reported rather than presented as an empty directory', async t => {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (String(input) === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (String(input) === '/api/v1/admin/users') return new Response('denied', { status: 403 });
    return new Response('denied', { status: 403 });
  });
  render(<SystemCommandCenter />);
  fireEvent.click(await screen.findByRole('button', { name: /deep user matrix/i }));
  await waitFor(() => assert.ok(screen.getByText('Admin users returned HTTP 403.')));
  assert.equal(screen.queryByText('No user records yet'), null);
});

test('AUP-04: a telemetry failure refuses only the Workspaces tab; Users and the other tabs stay reachable', async t => {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (String(input) === '/api/v1/admin/telemetry') return new Response('denied', { status: 503 });
    if (String(input) === '/api/v1/admin/users') return Response.json({ status: 'success', users: [] });
    return Response.json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  // the Workspaces tab says why it has nothing, and the tab bar is still there
  await waitFor(() => assert.ok(screen.getByText('Admin telemetry returned HTTP 503.')));
  assert.ok(screen.getByRole('button', { name: /institutional audit trail/i }));
  assert.ok(screen.getByRole('button', { name: /site lexicon control/i }));
  // the Users tab works without telemetry (it has its own endpoint)
  fireEvent.click(screen.getByRole('button', { name: /deep user matrix/i }));
  await waitFor(() => assert.equal(screen.queryByText('Admin telemetry returned HTTP 503.'), null), undefined);
  await waitFor(() => assert.ok(screen.getByText(/No user records yet/i)));
  // ...and going back to Workspaces still shows the refusal, not an empty list
  fireEvent.click(screen.getByRole('button', { name: /workspaces & tenants/i }));
  await waitFor(() => assert.ok(screen.getByText('Admin telemetry returned HTTP 503.')));
  assert.equal(screen.queryByText('No workspaces detected on server'), null);
});

test('AUP-04: while telemetry is still loading (even if it never answers), the tab bar is there and other tabs work', async t => {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (String(input) === '/api/v1/admin/telemetry') return new Promise<Response>(() => {}); // a hung request
    if (String(input) === '/api/v1/admin/users') return Response.json({ status: 'success', users: [] });
    return Response.json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  // first render: the spinner is inside the Workspaces tab, the tab bar is already shown
  assert.ok(screen.getByText(/Hooking operational datastream/));
  fireEvent.click(screen.getByRole('button', { name: /deep user matrix/i }));
  await waitFor(() => assert.ok(screen.getByText(/No user records yet/i)));
  assert.equal(screen.queryByText(/Hooking operational datastream/), null, 'the spinner belongs to the Workspaces tab only');
  fireEvent.click(screen.getByRole('button', { name: /workspaces & tenants/i }));
  assert.ok(screen.getByText(/Hooking operational datastream/));
});

test('review P2: after paging to the final page, the 15s poll does not collapse the directory back to page one', async t => {
  // Fake only setInterval (the poller); setTimeout stays real so waitFor keeps working.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const userCalls: string[] = [];
  const page1 = { uid: '11111111-1111-4111-8111-111111111111', email: 'page1@example.test', role: 'member', status: 'active', grant: null, plan: 'free' };
  const page2 = { uid: '22222222-2222-4222-8222-222222222222', email: 'page2@example.test', role: 'member', status: 'active', grant: null, plan: 'free' };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (url.startsWith('/api/v1/admin/users')) {
      userCalls.push(url);
      if (url.includes('startAfter=cursor1')) {
        // Final page: null cursor means exhausted, not "never paged".
        return Response.json({ status: 'success', users: [page2], counts: { profiles: 2, orphaned: 0 } });
      }
      return Response.json({ status: 'success', users: [page1], counts: { profiles: 2, orphaned: 0 }, nextStartAfter: 'cursor1' });
    }
    return Response.json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /deep user matrix/i }));
  await waitFor(() => assert.ok(screen.getAllByText('page1@example.test').length >= 1));
  const callsAfterFirstPage = userCalls.length;
  assert.ok(callsAfterFirstPage >= 1, 'first page fetched');
  // Page to the final page (null cursor). A second first-page fetch (mount + the poll enabling)
  // can still be in flight, when the button reads "Loading…" and is disabled: wait for it.
  const loadMore = await screen.findByRole('button', { name: /load more/i });
  await waitFor(() => assert.equal((loadMore as HTMLButtonElement).disabled, false));
  fireEvent.click(loadMore);
  await waitFor(() => assert.ok(screen.getAllByText('page2@example.test').length >= 1));
  assert.ok(screen.getAllByText('page1@example.test').length >= 1, 'appended rows stay visible');
  const callsAfterPaging = userCalls.length;
  assert.ok(callsAfterPaging > callsAfterFirstPage, 'load-more fetched the next page');
  // Advance past the 15s poll tick: with usersPaged=true the poller must NOT refetch page one.
  await act(async () => {
    t.mock.timers.tick(16_000);
  });
  // Flush any async fetch the tick may have started, then assert no new users fetch happened.
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
  assert.equal(userCalls.length, callsAfterPaging,
    'a null cursor after the LAST page must not re-enable polling and replace the accumulated rows');
  assert.ok(screen.getAllByText('page2@example.test').length >= 1, 'paged rows survive the poll tick');
});

test('SF-44: load more de-duplicates rows against earlier pages, not only the response users', async t => {
  const person = (uid: string, email: string, extra: Record<string, unknown> = {}) =>
    ({ uid, email, role: 'member', status: 'active', grant: null, plan: 'free', ...extra });
  const alice = person('11111111-1111-4111-8111-111111111111', 'alice@example.test');
  const bob = person('22222222-2222-4222-8222-222222222222', 'bob@example.test');
  const orphanA = person('33333333-3333-4333-8333-333333333333', 'orphan.a@example.test', { accountState: 'unprovisioned', hasProfile: false });
  const orphanB = person('44444444-4444-4444-8444-444444444444', 'orphan.b@example.test', { accountState: 'unprovisioned', hasProfile: false });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (url.startsWith('/api/v1/admin/users')) {
      if (url.includes('startAfter=cursor1')) {
        return Response.json({ status: 'success', users: [bob, alice], orphaned: [orphanA, orphanB], counts: { profiles: 3, orphaned: 2 } });
      }
      return Response.json({ status: 'success', users: [alice], orphaned: [orphanA], counts: { profiles: 3, orphaned: 2 }, nextStartAfter: 'cursor1' });
    }
    return Response.json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  fireEvent.click(await screen.findByRole('button', { name: /deep user matrix/i }));
  await waitFor(() => assert.ok(screen.getAllByText('alice@example.test').length >= 1));
  await waitFor(() => assert.ok(screen.getAllByText('orphan.a@example.test').length >= 1));
  const loadMore = await screen.findByRole('button', { name: /load more/i });
  await waitFor(() => assert.equal((loadMore as HTMLButtonElement).disabled, false));
  fireEvent.click(loadMore);
  await waitFor(() => assert.ok(screen.getAllByText('bob@example.test').length >= 1));
  await waitFor(() => assert.ok(screen.getByText(/Showing 4 loaded of 3 profiles/), 'earlier rows are not appended twice'));
  assert.ok(screen.getAllByText('alice@example.test').length >= 1);
  assert.ok(screen.getAllByText('orphan.a@example.test').length >= 1);
  assert.ok(screen.getAllByText('orphan.b@example.test').length >= 1);
});

test('#1335 E14: search, the next page and opening a workspace each ask the server for exactly that', async t => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input); urls.push(url);
    if (url.startsWith('/api/v1/admin/telemetry')) return Response.json({ status: 'success', liveLogs: [], total: 120, checkedAt: '2026-01-02T03:04:05.000Z', nextStartAfter: 'workspace-1',
      tenants: [{ ...tenant, plan: null, effectivePlan: 'growth', planSource: 'platform_grant', seatLimit: 5, computeCreditBalance: null, txCount: 4321 }] });
    if (url === '/api/v1/admin/workspaces/workspace-1') return Response.json({ status: 'success', workspace: { id: 'workspace-1', name: 'Example', seatCount: 1, seatLimit: 5 }, grants: [], checkedAt: '2026-01-02T03:04:05.000Z',
      entitlement: { effectivePlan: 'growth', planSource: 'platform_grant', billingBypassed: true, tester: false, stillBilled: true, subscriptionStatus: 'active', paymentStatus: 'active', planEndsAt: null, grantExpiresAt: null, discrepancies: [] } });
    if (url === '/api/v1/admin/users') return Response.json({ status: 'success', users: [] });
    return new Response('refused', { status: 403 });
  });
  render(<SystemCommandCenter />);
  await waitFor(() => assert.ok(screen.getAllByText('4,321').length >= 1));
  assert.ok(screen.getByText('120'));
  assert.ok(screen.getAllByText('Not set').length >= 1, 'a value nobody stored is not shown as a number');
  assert.equal(screen.queryByText(/sandbox/i), null);

  fireEvent.click(screen.getByRole('button', { name: 'Open Example' }));
  await waitFor(() => assert.ok(screen.getByText(/Stripe still charges for this workspace/)));

  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await waitFor(() => assert.ok(urls.includes('/api/v1/admin/telemetry?startAfter=workspace-1')));
  fireEvent.change(screen.getByLabelText('Find a workspace'), { target: { value: 'harbour' } });
  fireEvent.submit(screen.getByLabelText('Find a workspace').closest('form')!);
  await waitFor(() => assert.ok(urls.includes('/api/v1/admin/telemetry?search=harbour')));
});
