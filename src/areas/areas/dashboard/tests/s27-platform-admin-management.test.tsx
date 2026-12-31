/**
 * S-27 (#943 / ACC-1): Platform-admin management — list admins, grant/remove by email,
 * self-demotion guard, public.admins + users sync, and strict transactional audit rows.
 * B6/C7 (#1335): the legacy GiveAccessPanel/route is retired; the panel renders the canonical
 * grant management workflows and never calls the retired write path.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from '../server/db/firestore';
import { GiveAccessSchema, giveAccess, listPlatformAdmins, nextAdminCustomClaims } from '../server/routes/giveAccessRoutes';
import { GiveAccessPanel } from '../components/platform/GiveAccessPanel';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { MemoryDb } from './helpers/commandTestUtils';

describe('S-27: GiveAccessSchema + listPlatformAdmins + giveAccess revoke/grant', () => {
  it('validates grant, revoke-only, and conflicting admin flags', () => {
    const revokeOnly = GiveAccessSchema.parse({ email: ' CoAdmin@Example.com ', removeAdmin: true });
    assert.equal(revokeOnly.email, 'coadmin@example.com');
    assert.equal(revokeOnly.level, undefined);
    assert.equal(revokeOnly.removeAdmin, true);

    assert.throws(() => GiveAccessSchema.parse({ email: 'a@b.co', makeAdmin: true, removeAdmin: true }));
    assert.throws(() => GiveAccessSchema.parse({ email: 'a@b.co' }));

    // Admins created with scripts/grant-admin.ts carry both { admin: true, role: 'admin' };
    // revoking must clear `role: 'admin'` so verifyIdToken / requireAdmin no longer treat them as admin.
    const revokedClaims = nextAdminCustomClaims(
      { admin: true, role: 'admin', tier: 'pro' },
      { removeAdmin: true },
    );
    assert.deepEqual(revokedClaims, { admin: false, tier: 'pro' });
    assert.equal('role' in revokedClaims, false);

    const grantedClaims = nextAdminCustomClaims({ tier: 'pro' }, { makeAdmin: true });
    assert.deepEqual(grantedClaims, { tier: 'pro', admin: true, role: 'admin' });
  });

  it('lists admins (ignoring globalConfig), grants & revokes in lockstep with public.admins + auditLogs, and refuses self-removal', async () => {
    const db = new MemoryDb();
    const ownerAdmin = { uid: '11111111-1111-4111-8111-111111111111', email: 'founder@ledgerflow.test' };
    const coAdmin = { uid: '22222222-2222-4222-8222-222222222222', email: 'dana@ledgerflow.test' };

    // Seed globalConfig inside admins (must never appear as a person) + founder admin + Dana's workspace
    db.seed('admins/globalConfig', { maintenanceMode: false });
    db.seed(`admins/${ownerAdmin.uid}`, { uid: ownerAdmin.uid, isAdmin: true });
    db.seed(`users/${ownerAdmin.uid}`, { email: ownerAdmin.email, role: 'admin' });
    db.seed('workspaces/ws_dana_1', {
      id: 'ws_dana_1',
      uid: coAdmin.uid,
      name: 'Dana Consulting',
      plan: 'free',
      members: [coAdmin.uid],
    });

    // 1. Initially only founder is listed (with email hydrated from users/{uid}; globalConfig excluded)
    const initial = await listPlatformAdmins(db as unknown as Firestore);
    assert.deepEqual(initial, [{ uid: ownerAdmin.uid, email: ownerAdmin.email, role: 'admin' }]);

    // 2. Grant Dana full access + platform admin
    const granted = await giveAccess(
      db as unknown as Firestore,
      ownerAdmin,
      coAdmin,
      { level: 'full', makeAdmin: true },
    );
    assert.equal(granted.madeAdmin, true);
    assert.equal(granted.removedAdmin, false);
    assert.equal(db.read(`admins/${coAdmin.uid}`)?.isAdmin, true);
    assert.equal(db.read(`users/${coAdmin.uid}`)?.role, 'admin');

    const afterGrant = await listPlatformAdmins(db as unknown as Firestore);
    assert.deepEqual(afterGrant.map(a => a.email), ['dana@ledgerflow.test', 'founder@ledgerflow.test']);

    // 3. Founder cannot remove their own platform admin rights
    await assert.rejects(
      () => giveAccess(db as unknown as Firestore, ownerAdmin, ownerAdmin, { removeAdmin: true }),
      /cannot remove your own platform admin/i,
    );
    assert.equal(db.read(`admins/${ownerAdmin.uid}`)?.isAdmin, true);

    // 4. Revoke Dana's platform admin WITHOUT changing her workspace plan (level omitted)
    const revoked = await giveAccess(
      db as unknown as Firestore,
      ownerAdmin,
      coAdmin,
      { removeAdmin: true },
    );
    assert.equal(revoked.removedAdmin, true);
    assert.equal(revoked.workspaces.length, 0, 'workspace plans untouched on admin-only revoke');
    assert.equal(db.read('workspaces/ws_dana_1')?.plan, 'enterprise', 'Dana workspace keeps enterprise plan');
    assert.equal(db.read('workspaces/ws_dana_1')?.bypassBilling, true);
    assert.equal(db.read(`admins/${coAdmin.uid}`), undefined, 'admins/{uid} row deleted');
    assert.equal(db.read(`users/${coAdmin.uid}`)?.role, 'client', 'users/{uid}.role set back to client');

    const afterRevoke = await listPlatformAdmins(db as unknown as Firestore);
    assert.deepEqual(afterRevoke.map(a => a.email), ['founder@ledgerflow.test']);

    // Strict audit rows: workspace grant + the durable grant record (#1335 A5) + admin grant +
    // admin revoke = 4 rows
    const audits = db.entries('auditLogs').map(e => e.data);
    assert.equal(audits.length, 4);
    assert.ok(audits.some(a => a.action === 'ADMIN_USER_UPDATED' && String((a.details as { description?: string })?.description || a.details).includes('Removed platform admin rights from dana@ledgerflow.test')));
  });
});

describe('S-27/B6: GiveAccessPanel is retired and renders the canonical access panel', () => {
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  it('renders the canonical grant ledger and never calls the retired give-access endpoint', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'founder@ledgerflow.test' } : state.user }));
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/v1/admin/platform-grants')) {
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<GiveAccessPanel />);
    await waitFor(() => {
      assert.ok(screen.getByText(/legacy Give access panel is retired/i), 'the retirement notice is shown');
      assert.ok(screen.getByText('Access grants'), 'the canonical grant ledger is rendered');
      assert.ok(screen.getByText('Platform admins'), 'canonical admin management is rendered');
      assert.ok(screen.getByText('Set a commercial plan'), 'canonical plan override is rendered');
    });
    assert.equal(calls.some(url => url.includes('/api/v1/admin/give-access')), false,
      'the retired give-access write path is never called');
  });
});
