/**
 * #1335 B7: the customer-facing Billing/Usage/Team screens report the SAME effective policy
 * enforcement applies — the effective plan (paid subscription, platform grant, plan override,
 * legacy bypass, grant baseline), the effective seat limit and the effective billing bypass —
 * rather than only the raw stored fields.
 *
 * The server test pins the /api/v1/billing/status payload against a grant-covered workspace;
 * the component tests pin what the Team and Billing screens show from that payload.
 */
import './helpers/dom';
import { afterEach, before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import TeamSettings from '../components/platform/settings/TeamSettings';
import BillingSettings from '../components/platform/settings/BillingSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { closeServer, restoreEnv, useLiveApiEnv } from './helpers/liveApiServer';
import { seatLimitFor, planFor } from '../lib/plans';
import { inlineEditName } from './helpers/inlineEditName';

afterEach(cleanup);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function asAdmin() {
  setComponentWorkspace('owner');
  useAuthStore.setState(state => ({
    user: state.user ? { ...state.user, uid: 'admin-self', email: 'admin@example.com' } : state.user,
  }));
}

describe('B7: the billing status endpoint reports the effective policy', { skip: !process.env.LF_TEST_DATABASE_URL && 'requires LF_TEST_DATABASE_URL' }, () => {
  let server: import('node:http').Server | undefined;
  let base = '';
  let token = '';
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let ws = '';
  let owner = '';
  let env: Record<string, string | undefined> = {};

  before(async () => {
    const { randomUUID } = await import('node:crypto');
    const live = await import('./helpers/liveApiServer');
    env = useLiveApiEnv('b7-billing-status');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server');
    db = getDb();
    owner = randomUUID();
    ws = `ws_b7_${randomUUID()}`;
    await db.pool.query("insert into auth.users (id,email,email_confirmed_at,raw_app_meta_data) values ($1::uuid,$2,now(),'{}'::jsonb)", [owner, `${owner}@example.test`]);
    await db.collection('users').doc('platform-admin').set({ uid: 'platform-admin', email: 'platform@example.test', role: 'admin' }, { merge: true });
    await db.collection('admins').doc('platform-admin').set({ uid: 'platform-admin', email: 'platform@example.test', isAdmin: true }, { merge: true });
    await db.collection('workspaces').doc(ws).set({
      uid: owner, name: 'B7 Workspace', currency: 'USD', members: [owner], roles: { [owner]: 'owner' },
      plan: 'free',
    });
    token = await live.signTestJwt({ uid: owner, email: `${owner}@example.test`, aal: 'aal2', userMetadata: { email_verified: true } });
    const started = await live.listenOnRandomPort(await createApp());
    server = started.server;
    base = started.base;
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      for (const table of ['auditLogs', 'idempotencyKeys', 'notifications']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      }
      await db.pool.query('delete from public.workspaces where id = $1', [ws]);
      await db.pool.query('delete from public."platformGrants" where data->>\'uid\' = $1', [owner]);
      await db.pool.query('delete from public.users where id = $1', [owner]);
      await db.pool.query('delete from auth.users where id = $1::uuid', [owner]);
      await db.pool.query('delete from public.users where id = $1', ['platform-admin']);
      await db.pool.query('delete from public.admins where id = $1', ['platform-admin']);
      await db.terminate();
    }
    restoreEnv(env);
  });

  it('resolves the effective plan, bypass and seat limit through the grant, not the raw mirror', async () => {
    const { createPlatformGrant } = await import('../server/services/platformGrantService');
    await createPlatformGrant(db, { uid: 'platform-admin', email: 'platform@example.test' }, {
      uid: owner, email: `${owner}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'B7 effective policy check',
    });
    const res = await fetch(`${base}/api/v1/billing/status?workspaceId=${ws}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 200, JSON.stringify(body));
    // the grant decides the effective policy — the same resolution planCapacity applies on write
    // paths — and the seat limit follows the effective plan, not the raw stored fields
    assert.equal(body.effectivePlan, 'enterprise');
    assert.equal(body.planSource, 'platform_grant');
    assert.equal(body.effectiveBillingBypassed, true);
    assert.equal(typeof body.effectiveSeatLimit, 'number');
    assert.ok(Number(body.effectiveSeatLimit) >= 1);
    // the raw fields stay: the plan tiers table and the past-due notice still read them; the grant
    // mirrors its plan onto the workspace document, so the raw plan now agrees with the grant
    assert.equal(body.plan, 'enterprise');
    assert.equal(body.hasSubscription, false);
  });

  it('the invitation cap and the status seat limit agree when a grant has expired but the mirror is not swept', async () => {
    // the expired-grant-before-sweep case (review P1/P2): the stored plan is still the mirrored
    // enterprise, but the effective plan the grant state resolves is free. The invite command must
    // hold invitations to the effective plan's seats, and /status must report the same number.
    // expire every covering grant first: the previous test's active grant still covers this workspace
    const grantSnap = await db.collection('platformGrants').where('uid', '==', owner).get();
    for (const doc of grantSnap.docs) {
      await db.collection('platformGrants').doc(doc.id).update({ status: 'expired', expiresAt: new Date(Date.now() - 60_000).toISOString() });
    }
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    await db.collection('platformGrants').doc(`grant_b7_expired_${ws}`).set({
      uid: owner,
      workspaceIds: [ws],
      scope: 'selected_workspaces',
      kind: 'complimentary',
      level: 'enterprise',
      status: 'expired',
      expiresAt: expiredAt,
      reason: 'B7 expired grant',
      grantedAt: new Date(Date.now() - 86_400_000).toISOString(),
      grantedBy: 'platform-admin',
      mirroredAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    // the sweep has not run yet: the mirror still says enterprise
    await db.collection('workspaces').doc(ws).update({ plan: 'enterprise' });

    const statusRes = await fetch(`${base}/api/v1/billing/status?workspaceId=${ws}`, { headers: { Authorization: `Bearer ${token}` } });
    const statusBody = await statusRes.json() as Record<string, unknown>;
    assert.equal(statusRes.status, 200, JSON.stringify(statusBody));
    assert.equal(statusBody.effectivePlan, 'free', 'the expired grant does not cover');
    assert.equal(statusBody.effectiveSeatLimit, 1, 'the status reports the Free 1-seat limit');

    // the owner fills the only Free seat, so the next invitation must be refused at the effective
    // 1-seat limit — not at the mirrored enterprise seats
    const inviteRes = await fetch(`${base}/api/v1/workspaces/${ws}/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ email: 'invitee@example.test', role: 'viewer' }),
    });
    const inviteBody = await inviteRes.json() as Record<string, unknown>;
    assert.equal(inviteRes.status, 402, JSON.stringify(inviteBody));
    assert.match(String(inviteBody.message || ''), /1\/1 seats used/, 'the invitation is refused at the effective 1-seat limit');

    // Direct adds use the same seat policy at the transaction boundary (CR5, carried over from #1480).
    // Two requests racing for the last seat must not both commit after passing the friendly preflight.
    // An explicit maxSeats of 3 leaves exactly one free seat beside the owner and one member.
    await db.collection('workspaces').doc(ws).update({ members: [owner, 'm1'], maxSeats: 3 });
    const addMember = (memberUid: string, key: string) => fetch(`${base}/api/v1/commands/workspace.addmember`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'idempotency-key': key },
      body: JSON.stringify({ workspaceId: ws, input: { memberUid } }),
    });
    const racedAdds = await Promise.all([
      addMember('race-a', `b7-seat-race-a-${ws}`),
      addMember('race-b', `b7-seat-race-b-${ws}`),
    ]);
    const statuses = racedAdds.map(response => response.status);
    assert.deepEqual([...statuses].sort(), [200, 402], `only one direct add may take the last seat; statuses ${statuses}`);
    const afterRace = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(new Set(afterRace.members as string[]).size, 3);
    assert.equal(['race-a', 'race-b'].filter(uid => (afterRace.members as string[]).includes(uid)).length, 1);
  });
});

describe('B7: the Team screen reports the effective seat policy', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('shows the effective seat limit and unlimited seats from the billing status payload', async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        // a grant covers this workspace: the effective policy is unlimited seats at plan pro
        return json({ effectivePlan: 'pro', planSource: 'platform_grant', effectiveBillingBypassed: true, effectiveTester: true, effectiveSeatLimit: 25,
          effectiveGrantExpiresAt: '2027-06-30T00:00:00.000Z', hasSubscription: true });
      }
      if (url.endsWith('/members')) return json({ status: 'success', members: ['member-1'], ownerUid: 'test-user' });
      if (url.endsWith('/roles')) return json({ status: 'success', roles: { 'member-1': 'viewer' } });
      return json({ status: 'success', invites: [] });
    }) as typeof fetch;

    render(<TeamSettings />);
    await waitFor(() => {
      assert.ok(screen.getByText('2 / Unlimited Used'), 'the seat counter follows the effective bypass');
      assert.ok(screen.getByText('Unlimited seats'), 'the seat badge says unlimited');
      assert.ok(screen.getByText(/platform grant \(tester access\)/), 'the effective access source is shown, and that it is a test account');
      assert.ok(screen.getByText(/through Jun 30, 2027/), 'the grant expiry is shown');
      assert.ok(screen.getAllByRole('note').some(note => note.textContent?.includes('do not cancel it or stop its charges')), 'the screen clarifies Stripe charges remain separate');
    });
  });

  it('falls back to the raw plan seat limit (Free 1) when the billing payload has no effective fields', async () => {
    setComponentWorkspace('owner');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        // an older server or a payload without the B7 fields: the raw fields stay authoritative
        return json({ plan: 'free', hasSubscription: false });
      }
      if (url.endsWith('/members')) return json({ status: 'success', members: [], ownerUid: 'test-user' });
      if (url.endsWith('/roles')) return json({ status: 'success', roles: {} });
      return json({ status: 'success', invites: [] });
    }) as typeof fetch;

    render(<TeamSettings />);
    await waitFor(() => {
      assert.ok(screen.getByText('1 / 1 Used'), 'the Free fallback shows 1 of 1 seats');
      assert.ok(screen.getByText('Limit reached · Upgrade required'));
      assert.equal((screen.getByRole('textbox', { name: 'Invite team member email' }) as HTMLInputElement).disabled, true, 'the invite check blocks a second Free member');
    });
  });

  it('still renders the members when the billing status call rejects', async () => {
    setComponentWorkspace('owner');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        return new Response('gateway error', { status: 500 });
      }
      if (url.endsWith('/members')) return json({ status: 'success', members: ['member-1'], ownerUid: 'test-user' });
      if (url.endsWith('/roles')) return json({ status: 'success', roles: { 'member-1': 'viewer' } });
      return json({ status: 'success', invites: [] });
    }) as typeof fetch;

    render(<TeamSettings />);
    await waitFor(() => {
      // the team data loads even though the billing call failed; the seat badge falls back to raw (Free 1)
      assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Role of member-1') }), 'the members render despite the billing failure');
      assert.ok(screen.getByText('2 / 1 Used'), 'the seat badge falls back to the Free 1-seat limit');
    });
  });
});

describe('B7: the seat-limit rule is the one the invitation command enforces', () => {
  // The invite command and the billing status endpoint must resolve the same limit (review P1):
  // the same helper computes both, so a new Free workspace reports 1 seat everywhere.
  it('seatLimitFor is the invite-command rule for every plan', () => {
    assert.equal(seatLimitFor('free', undefined), 1, 'Free has 1 seat (CR5)');
    assert.equal(seatLimitFor('free', undefined), planFor('free').limits.seats);
    assert.equal(seatLimitFor('free', 2), 2, 'an explicit maxSeats wins');
    assert.equal(seatLimitFor('pro', undefined), 25, 'Pro keeps its 25 seats');
    assert.equal(seatLimitFor('growth', undefined), 5, 'Growth keeps its 5 seats');
    assert.equal(seatLimitFor('enterprise', undefined), 100, 'Enterprise has 100 seats');
  });
});

describe('B7: the Billing screen names where the effective plan comes from', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('labels the plan source next to the current plan badge', async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        return json({ plan: 'free', effectivePlan: 'enterprise', planSource: 'platform_grant', effectiveTester: true, hasSubscription: false, paymentStatus: null, planEndsAt: null });
      }
      return json({ status: 'success' });
    }) as typeof fetch;

    render(<BillingSettings />);
    await waitFor(() => {
      // the badge span carries the plan name in uppercase; the tiers table also lists it, so the
      // badge is matched by its class, not by text alone
      const badge = screen.getAllByText(/ENTERPRISE/i).find(el => el.className.includes('brass-soft'));
      assert.ok(badge, 'the badge shows the effective plan');
      assert.ok(screen.getByText(/platform grant/i), 'the source of the effective plan is named');
      assert.ok(screen.getByText(/tester access/), 'a test account reads the same on every screen');
    });
  });

  it('shows the grant expiry next to the plan source', async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        return json({
          plan: 'free', effectivePlan: 'enterprise', planSource: 'platform_grant',
          hasSubscription: false, paymentStatus: null, planEndsAt: null,
          effectiveGrantExpiresAt: '2027-06-30T00:00:00.000Z',
        });
      }
      return json({ status: 'success' });
    }) as typeof fetch;

    render(<BillingSettings />);
    await waitFor(() => {
      const badge = screen.getAllByText(/ENTERPRISE/i).find(el => el.className.includes('brass-soft'));
      assert.ok(badge, 'the badge shows the effective plan');
      assert.ok(screen.getByText(/platform grant/i), 'the source of the effective plan is named');
      // the grant expiry is shown next to the source, the same detail the admin directory shows
      assert.ok(screen.getAllByText((content: string, el: Element | null) => (el?.textContent || content).includes('until Jun 30, 2027')).length >= 1, 'the grant expiry is shown');
    });
  });

  it('offers no upgrade button while card payments are not set up, and offers it once they are', async () => {
    asAdmin();
    let checkoutReady = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).includes('/api/v1/billing/status')
      ? json({ plan: 'free', effectivePlan: 'free', hasSubscription: false, checkoutReady })
      : json({ status: 'success' }))) as typeof fetch;
    const { unmount } = render(<BillingSettings />);
    await waitFor(() => assert.ok(screen.getByText(/Paid plans are not open yet/)));
    assert.equal(screen.queryByRole('button', { name: /^Upgrade to/ }), null);
    assert.equal(screen.getAllByRole('button', { name: 'Not open yet' }).length, 3, 'Growth, Pro and Enterprise');
    unmount();
    checkoutReady = true;
    render(<BillingSettings />);
    await waitFor(() => assert.ok(screen.getByText(/No Stripe subscription is recorded/)));
    assert.equal(screen.queryByText(/Paid plans are not open yet/), null);
    assert.equal(screen.getAllByRole('button', { name: /^Upgrade to/ }).length, 3);
  });

  it('shows the paid subscription source when the plan is paid', async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/billing/status')) {
        return json({ plan: 'pro', effectivePlan: 'pro', planSource: 'paid_subscription', hasSubscription: true, paymentStatus: 'active', planEndsAt: null });
      }
      return json({ status: 'success' });
    }) as typeof fetch;

    render(<BillingSettings />);
    await waitFor(() => {
      const badge = screen.getAllByText(/^PRO$/i).find(el => el.className.includes('brass-soft'));
      assert.ok(badge, 'the badge shows the effective plan');
      assert.ok(screen.getByText(/paid subscription/i), 'the paid source is named');
    });
  });
});
