/**
 * #1335 B1: the platform Users & Access landing must be a real directory window, not a capped
 * list — server-side filters and search, keyset "load more", truthful counts (including
 * orphaned identities), and a Last Updated column that distinguishes "unknown" from a time.
 *
 * The server side lives in `adminDirectoryRoutes.ts` (GET /api/v1/admin/users with role/status/
 * grant/plan/search/startAfter and `counts`); this suite pins the landing's use of it.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

beforeEach(() => setComponentWorkspace());
afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const tenant = { id: 'workspace-1', name: 'Example', plan: 'pro', concurrentUserLimit: 50, activeUserCount: 1, seatCount: 1, maxSeats: 3, computeCreditBalance: 900, apiQuotaTotalCentsUsed: 0, apiQuotaMonthlyLimitCents: 0, creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, txCount: 0, requestCount: 0, errorCount: 0 };

const row = (uid: string, email: string, extra: Record<string, unknown> = {}) => ({
  uid, email, role: 'client', accountState: 'active', hasProfile: true,
  isAdmin: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: null,
  auth: { email, emailVerified: true, providers: ['email'], lastSignInAt: null, mfaEnrolled: false },
  activeGrant: null, ...extra,
});

test('#1335 B1: filters and search reach the directory server-side; counts and orphans are truthful; load more follows the cursor', async t => {
  const calls: string[] = [];
  const page1 = {
    status: 'success',
    users: [row('user-1', 'alice@example.com', { updatedAt: '2026-12-01T10:00:00.000Z' }), row('user-2', 'bob@example.com')],
    orphaned: [row('orphan-1', 'ghost@example.com', { accountState: 'unprovisioned', hasProfile: false })],
    counts: { profiles: 5, orphaned: 1 },
    nextStartAfter: 'cursor-1',
  };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [tenant], liveLogs: [] });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    // Combined params (e.g. ?status=suspended&kind=tester) must resolve to the most specific
    // branch, so kind and role are matched before the plain status filter.
    if (url.includes('kind=tester')) {
      return Response.json({ status: 'success', users: [row('user-5', 'tester1@example.com', { activeGrant: { id: 'g1', kind: 'tester' } })], orphaned: [], counts: { profiles: 5, orphaned: 1 } });
    }
    if (url.startsWith('/api/v1/admin/users?status=suspended')) {
      return Response.json({ status: 'success', users: [row('user-3', 'carol@example.com', { accountState: 'suspended' })], orphaned: [], counts: { profiles: 5, orphaned: 1 } });
    }
    // GiveAccessPanel's own admin query must not receive the landing's rows.
    if (url.includes('role=admin')) {
      return Response.json({ status: 'success', users: [], orphaned: [], counts: { profiles: 5, orphaned: 1 } });
    }
    if (url.startsWith('/api/v1/admin/users?startAfter=cursor-1')) {
      return Response.json({ status: 'success', users: [row('user-4', 'dave@example.com')], orphaned: [], counts: { profiles: 5, orphaned: 1 } });
    }
    if (url.startsWith('/api/v1/admin/users')) return Response.json(page1);
    return Response.json({ status: 'success' });
  });

  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/ }));
  await waitFor(() => assert.ok(screen.getAllByText('alice@example.com').length >= 1));

  // Truthful caption from the response's own counts, orphans listed with their explicit state,
  // and the cursor's "more pages" hint.
  assert.ok(screen.getByText(/Showing 3 loaded of 5 profiles/));
  assert.ok(screen.getByText(/1 orphaned identities listed with their state/));
  assert.ok(screen.getByText(/more pages available below/));
  assert.ok(screen.getByText('unprovisioned'), 'the orphaned identity shows its state, not silence');
  assert.ok(screen.getAllByText('Unknown').length >= 1, 'a missing Last Updated reads Unknown, not a fake time');

  // A filter change is a server query, not a client-side shrug.
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'suspended' } });
  await waitFor(() => assert.ok(calls.some(url => url.includes('/api/v1/admin/users?status=suspended'))));
  await waitFor(() => assert.ok(screen.getAllByText('carol@example.com').length >= 1));
  assert.equal(screen.queryByText('alice@example.com'), null, 'the previous page is replaced, not merged');

  // The grant filter distinguishes the tester cohort (B1's tester filter) server-side.
  fireEvent.change(screen.getByLabelText('Grant'), { target: { value: 'tester' } });
  await waitFor(() => assert.ok(calls.some(url => url.includes('kind=tester'))));
  await waitFor(() => assert.ok(screen.getAllByText('tester1@example.com').length >= 1));

  // Load more follows the keyset cursor and appends.
  fireEvent.click(screen.getByRole('button', { name: /Reset filters/ }));
  await waitFor(() => assert.ok(screen.getAllByText('alice@example.com').length >= 1));
  const loadMore = screen.getByRole('button', { name: /Load more \(3 loaded\)/ });
  fireEvent.click(loadMore);
  await waitFor(() => assert.ok(calls.some(url => url.includes('startAfter=cursor-1'))));
  await waitFor(() => assert.ok(screen.getAllByText('dave@example.com').length >= 1));
  assert.ok(screen.getAllByText('alice@example.com').length >= 1, 'earlier pages stay loaded');
  assert.equal(screen.queryByRole('button', { name: /Load more/ }), null, 'the cursor is exhausted');
});

test('#1335 B1: the grid search box queries the directory after a debounce', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [], liveLogs: [] });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    if (url.startsWith('/api/v1/admin/users?search=')) {
      return Response.json({ status: 'success', users: [row('user-9', 'alice@example.com')], orphaned: [], counts: { profiles: 2, orphaned: 0 } });
    }
    if (url.startsWith('/api/v1/admin/users')) {
      // One row so the grid's toolbar (and its search box) exists — U-3 hides tools on a
      // truly empty list, which is a deliberate product rule, not this suite's concern.
      return Response.json({ status: 'success', users: [row('user-1', 'initial@example.com')], orphaned: [], counts: { profiles: 2, orphaned: 0 } });
    }
    return Response.json({ status: 'success' });
  });

  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/ }));
  await waitFor(() => assert.ok(screen.getByPlaceholderText(/Search by email or id/)));

  const box = screen.getByPlaceholderText(/Search by email or id/);
  fireEvent.change(box, { target: { value: 'alice' } });
  await waitFor(() => assert.ok(calls.some(url => url.includes('/api/v1/admin/users?search=alice'))), { timeout: 2000 });
  await waitFor(() => assert.ok(screen.getAllByText('alice@example.com').length >= 1));
});
