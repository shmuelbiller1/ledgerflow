/**
 * #1335 E15: the platform user editor must not imply per-user limits that nothing enforces.
 *
 * Trace evidence (13 Dec 2026): `customLimit`/`computeCreditLimit` were accepted by
 * PUT /api/v1/admin/users/:userId (AdminUserUpdateSchema) and displayed by the panel, but no
 * server code ever read them — real quota enforcement lives in plan limits, the per-workspace
 * `computeCreditBalance` counter, and (from #1335 batch 2) platform grants. The "Unlimit (God
 * Mode)" preset silently wrote 1e9 and "Restrict" wrote 1, i.e. it could silently *increase* a
 * limit. This suite pins the replacement: role-only saves, a Status column sourced from the
 * directory, and explicit Suspend/Reactivate operations that confirm before and report the
 * server's effective result after.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { answerQuestion } from './helpers/answerQuestion';

beforeEach(() => setComponentWorkspace());
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const tenant = { id: 'workspace-1', name: 'Example', plan: 'pro', concurrentUserLimit: 50, activeUserCount: 1, seatCount: 1, maxSeats: 3, computeCreditBalance: 900, apiQuotaTotalCentsUsed: 0, apiQuotaMonthlyLimitCents: 0, creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, txCount: 0, requestCount: 0, errorCount: 0 };

const users = [
  { uid: 'user-active-1', email: 'active@example.com', role: 'client', accountState: 'active' },
  { uid: 'user-susp-1', email: 'suspended@example.com', role: 'client', accountState: 'suspended' },
];

test('#1335 E15: no God Mode/Restrict presets, role-only saves, and explicit suspend/reactivate with confirmed results', async t => {
  const calls: { url: string; options?: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input);
    calls.push({ url, options });
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [tenant], liveLogs: [] });
    if (url.startsWith('/api/v1/admin/users') && options?.method === 'PUT') {
      return Response.json({ status: 'success', data: { userId: 'user-active-1', role: 'client' } });
    }
    if (url.startsWith('/api/v1/admin/users') && url.endsWith('/suspend')) {
      return Response.json({ status: 'success', data: { uid: 'user-active-1', accountStatus: 'suspended', authBanned: true, sessionsRevoked: true } });
    }
    if (url.startsWith('/api/v1/admin/users') && url.endsWith('/reactivate')) {
      return Response.json({ status: 'success', data: { uid: 'user-susp-1', accountStatus: 'active', authBanned: false, sessionsRevoked: false } });
    }
    if (url.startsWith('/api/v1/admin/users')) return Response.json({ status: 'success', users });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    return Response.json({ status: 'success' });
  });

  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/ }));
  await waitFor(() => assert.ok(screen.getAllByText('active@example.com').length >= 1));

  // The misleading surface is gone entirely.
  assert.equal(screen.queryByText(/God Mode/), null);
  assert.equal(screen.queryByText(/Restrict/), null);
  assert.equal(screen.queryByText(/Custom Limit/), null);
  assert.equal(screen.queryByText(/Compute Limit/), null);

  // The directory's real state is what the row shows, and the operations are explicit.
  assert.ok(screen.getByText('suspended'));
  assert.ok(screen.getByRole('button', { name: 'Suspend' }));
  assert.ok(screen.getByRole('button', { name: 'Reactivate' }));
  assert.equal(screen.getAllByRole('button', { name: 'Modify' }).length, 2);

  // Editing sends role only — never a limit field (no silent writes, no silent increases).
  fireEvent.click(screen.getAllByRole('button', { name: 'Modify' })[0]);
  await waitFor(() => assert.ok(screen.getByText('Deep Profile Tuning')));
  assert.ok(screen.getByText('Authority Role'));
  assert.equal(screen.queryByText(/Custom Monetary Limit/), null);
  assert.equal(screen.queryByText(/Compute Credit Ceiling/), null);
  fireEvent.submit(screen.getByRole('button', { name: /Deploy Directives/ }).closest('form')!);
  await waitFor(() => {
    const put = calls.find(call => call.options?.method === 'PUT');
    assert.ok(put, 'the editor saved with a PUT');
    assert.deepEqual(JSON.parse(String(put!.options!.body)), { role: 'client' });
  });

  // Suspension confirms first (its own window), posts the reason, and reports the effective result.
  fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
  assert.match(await answerQuestion('E15 regression test suspension'), /^Suspend /);
  await waitFor(() => {
    const suspendCall = calls.find(call => call.url.endsWith('/suspend'));
    assert.ok(suspendCall, 'the suspend endpoint was called');
    assert.deepEqual(JSON.parse(String(suspendCall!.options!.body)), { reason: 'E15 regression test suspension' });
  });
  // (The confirmation toast itself is sonner's, which the test DOM does not mount; the
  // request/response pair above is the observable contract — the response carries the
  // effective result the toast relays: sessionsRevoked/authBanned/accountStatus.)
  // After-state is refetched so the row flips to suspended.
  await waitFor(() => assert.ok(calls.filter(call => call.url.startsWith('/api/v1/admin/users') && !call.url.includes('?') && !call.options?.method).length >= 2));

  // Reactivation confirms and posts to the explicit endpoint.
  const confirmMock = t.mock.method(window, 'confirm', () => true);
  fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
  await waitFor(() => assert.equal(confirmMock.mock.callCount(), 1));
  await waitFor(() => assert.ok(calls.find(call => call.url.endsWith('/reactivate'))));
});

test('#1335 E15: a too-short suspension reason never reaches the server', async t => {
  const calls: { url: string; options?: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input);
    calls.push({ url, options });
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (url.startsWith('/api/v1/admin/users')) return Response.json({ status: 'success', users: [users[0]] });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    return Response.json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/ }));
  await waitFor(() => assert.ok(screen.getAllByText('active@example.com').length >= 1));
  // The row's actions render after the directory loads; wait for the button itself, not just the email.
  fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
  await answerQuestion('short');
  assert.ok(screen.getByText('A reason of at least 8 characters is required to suspend an account.'));
  assert.equal(calls.find(call => call.url.endsWith('/suspend')), undefined, 'no suspend request for a short reason');
  await answerQuestion(null);
});
