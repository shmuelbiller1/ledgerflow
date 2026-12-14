/**
 * #1335 B2: one person's detail is the canonical, source-labelled answer — identity agreement,
 * grants with reasons, per-workspace effective entitlements with provenance, and the
 * disagreements between sources surfaced rather than hidden. No transactions, bank, tax,
 * password or token data may appear (the server never sends them; this pins the rendering).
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

const detail = {
  status: 'success',
  data: {
    user: {
      uid: 'user-1', email: 'alice@example.com', role: 'client', isAdmin: false, hasProfile: true,
      accountState: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
      auth: {
        email: 'alice@example.com', lastSignInAt: '2026-12-02T09:30:00.000Z', emailVerified: true,
        provider: 'email', mfaEnrolled: false, createdAt: '2026-11-01T00:00:00.000Z',
        bannedUntil: null, deletedAt: null,
      },
      activeGrant: null,
    },
    identity: {
      claimSyncNeeded: false, claimAdmin: false, directoryAdmin: false, needsReview: false,
      notes: ['Profile row exists without a matching admin index entry (informational).'],
    },
    workspaces: [{
      id: 'ws-1', name: 'Acme Books', relationship: 'owner', role: 'owner',
      plan: 'pro', planBeforeGrant: 'free', billingBypassed: true,
      entitlement: {
        effectivePlan: 'enterprise', planSource: 'grant', tester: false, suspended: false,
        accessEnabled: true,
        grant: { id: 'g1', kind: 'complimentary', level: 'full' },
        sources: ['platformGrants'],
        discrepancies: ['bypassBilling mirror disagrees with the grant records'],
      },
      bypassBillingFlag: false, bypassBillingUntil: null,
      coveringGrantId: 'g1', coveringGrantExpiresAt: null,
      subscription: { stripeSubscriptionId: null, subscriptionStatus: 'active', paymentStatus: 'paid', priceId: null },
      limits: { computeCreditBalance: 900, apiQuotaMonthlyLimitCents: 0, maxSeats: 5, concurrentUserLimit: 10 },
      createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    }],
    activeGrants: [{
      id: 'g1', uid: 'user-1', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      reason: 'Complimentary access for the acceptance run',
      grantedBy: { uid: 'admin-9', email: 'admin@example.com' },
      grantedAt: '2026-11-15T00:00:00.000Z', status: 'active', expiresAt: null,
    }],
    recentGrants: [{
      id: 'g1', uid: 'user-1', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces',
      reason: 'Complimentary access for the acceptance run',
      grantedBy: { uid: 'admin-9', email: 'admin@example.com' },
      grantedAt: '2026-11-15T00:00:00.000Z', status: 'active', expiresAt: null,
    }],
    drift: [{ code: 'bypass_mirror_stale', workspaceId: 'ws-1', message: 'Workspace bypassBilling mirror is stale' }],
  },
};

test('#1335 B2: the detail view shows identity, grants, effective access with provenance and drift — and never customer books', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/v1/admin/telemetry') return Response.json({ status: 'success', tenants: [tenant], liveLogs: [] });
    if (url === '/api/v1/admin/global-config') return new Response('refused', { status: 403 });
    if (url === '/api/v1/admin/users/user-1') return Response.json(detail);
    if (url.startsWith('/api/v1/admin/users')) {
      return Response.json({
        status: 'success',
        users: [{ uid: 'user-1', email: 'alice@example.com', role: 'client', accountState: 'active', updatedAt: '2026-12-01T10:00:00.000Z' }],
        orphaned: [], counts: { profiles: 1, orphaned: 0 },
      });
    }
    return Response.json({ status: 'success' });
  });

  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/ }));
  await waitFor(() => assert.ok(screen.getAllByText('alice@example.com').length >= 1));

  fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]);
  await waitFor(() => assert.ok(screen.getByText('Directory Detail')));
  await waitFor(() => assert.ok(calls.includes('/api/v1/admin/users/user-1')));

  // Identity, claims-vs-directory agreement and the informational note.
  assert.ok(screen.getByText(/Directory state: active/));
  assert.ok(screen.getByText(/Profile row exists without a matching admin index entry/));
  // Grants with their reason (A5: durable, explained, not a hidden flag).
  assert.ok(screen.getByText(/Complimentary access for the acceptance run/));
  // Effective access with provenance, sources, limits — and the workspace's own discrepancy surfaced.
  assert.ok(screen.getByText(/plan meter: enterprise from grant \(sources: platformGrants\)/));
  assert.ok(screen.getByText(/bypassBilling mirror disagrees with the grant records/));
  assert.ok(screen.getByText(/subscription: active \/ paid/));
  assert.ok(screen.getByText(/limits: 900 compute credits/));
  // Drift is shown, not hidden (C5).
  assert.ok(screen.getByText(/Workspace bypassBilling mirror is stale/));
  assert.ok(screen.getByText(/bypass_mirror_stale/));
  // Nothing resembling customer books or credentials is rendered.
  assert.equal(screen.queryByText(/transaction/i), null);
  assert.equal(screen.queryByText(/password/i), null);

  // The detail hands off to the existing role editor (B2 links to authorized actions).
  fireEvent.click(screen.getByRole('button', { name: 'Edit role' }));
  await waitFor(() => assert.ok(screen.getByText('Authority Role')));
  fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
  await waitFor(() => assert.equal(screen.queryByText('Directory Detail'), null));
});
