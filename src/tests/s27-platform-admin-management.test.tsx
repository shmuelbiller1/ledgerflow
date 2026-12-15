/**
 * S-27 (#943 / ACC-1): Platform-admin management — list admins, grant/remove by email,
 * self-demotion guard, public.admins + users sync, and strict transactional audit rows.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from '../server/db/firestore';
import { GiveAccessSchema, giveAccess, listPlatformAdmins, nextAdminCustomClaims } from '../server/routes/giveAccessRoutes';
import { GiveAccessPanel } from '../components/platform/GiveAccessPanel';
import { toast } from 'sonner';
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

describe('S-27: GiveAccessPanel lists platform admins and revokes by email', () => {
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  it('shows current platform admins, hides Remove on self, and revokes a co-admin with list refresh', async () => {
    const founderUid = '11111111-1111-4111-8111-111111111111';
    const danaUid = '22222222-2222-4222-8222-222222222222';
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: founderUid, email: 'founder@ledgerflow.test' } : state.user,
    }));

    let currentAdmins = [
      { uid: danaUid, email: 'dana@ledgerflow.test', role: 'admin' as const },
      { uid: founderUid, email: 'founder@ledgerflow.test', role: 'admin' as const },
    ];
    const postBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: currentAdmins }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/admin/give-access') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        postBodies.push(parsed);
        if (parsed.removeAdmin) {
          currentAdmins = currentAdmins.filter(a => a.email !== parsed.email);
          return new Response(JSON.stringify({ status: 'success', workspaces: [], madeAdmin: false, removedAdmin: true, stillBilled: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<GiveAccessPanel />);

    await waitFor(() => {
      assert.ok(screen.getAllByText('dana@ledgerflow.test').length >= 1);
      assert.ok(screen.getByText('founder@ledgerflow.test'));
    });
    assert.ok(screen.getByText('(you)'));
    assert.equal(screen.queryByRole('button', { name: /Remove founder@ledgerflow\.test/i }), null, 'self has no Remove row button');

    fireEvent.click(screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }));
    await waitFor(() => {
      assert.equal(postBodies.length, 1);
      assert.deepEqual(postBodies[0], { email: 'dana@ledgerflow.test', removeAdmin: true });
      assert.equal(screen.queryAllByText('dana@ledgerflow.test').length, 0);
    });
    assert.ok(screen.getByRole('status').textContent?.includes('Removed platform admin rights from dana@ledgerflow.test'));
  });

  it('shows an error, not a success toast, when the server reports a revocation that did not commit (review P1)', async () => {
    const founderUid = '11111111-1111-4111-8111-111111111111';
    const danaUid = '22222222-2222-4222-8222-222222222222';
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: founderUid, email: 'founder@ledgerflow.test' } : state.user,
    }));
    const currentAdmins = [
      { uid: danaUid, email: 'dana@ledgerflow.test', role: 'admin' as const },
      { uid: founderUid, email: 'founder@ledgerflow.test', role: 'admin' as const },
    ];
    // Capture toasts: the failure path uses toast.error, never the success status line.
    const said: string[] = [];
    const realSuccess = (toast as { success: unknown }).success;
    const realError = (toast as { error: unknown }).error;
    (toast as { success: unknown }).success = (m: unknown) => { said.push(`ok: ${String(m)}`); return 1; };
    (toast as { error: unknown }).error = (m: unknown) => { said.push(`error: ${String(m)}`); return 1; };
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/api/v1/admin/users?role=admin')) {
          return new Response(JSON.stringify({ status: 'success', users: currentAdmins }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/v1/admin/give-access') && init?.method === 'POST') {
          // res.ok true, but the directory change did NOT commit — the old panel showed a success toast.
          return new Response(JSON.stringify({
            status: 'success', workspaces: [], madeAdmin: false, removedAdmin: false, stillBilled: [],
            adminError: 'directory write failed',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      render(<GiveAccessPanel />);
      await waitFor(() => {
        assert.ok(screen.getByText('founder@ledgerflow.test'));
      });
      fireEvent.click(screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }));
      await waitFor(() => {
        assert.ok(said.some(m => m.startsWith('error: ') && m.includes('directory write failed')),
          'the failure itself is surfaced, not swallowed');
        assert.ok(!said.some(m => m.startsWith('ok: ')), 'no success toast for a removal that did not commit');
        assert.ok(screen.getAllByText('dana@ledgerflow.test').length >= 1, 'the admin stays listed');
      });
    } finally {
      (toast as { success: unknown }).success = realSuccess;
      (toast as { error: unknown }).error = realError;
    }
  });

  it('disables admin Remove buttons while a Give access grant request is pending', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: 'u-self', email: 'founder@ledgerflow.test' } : state.user,
    }));
    let resolveGrant: ((res: Response) => void) | null = null;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return Promise.resolve(new Response(JSON.stringify({
          status: 'success',
          users: [{ uid: 'u-other', email: 'dana@ledgerflow.test', role: 'admin' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      if (url.includes('/api/v1/admin/give-access') && init?.method === 'POST') {
        return new Promise<Response>(resolve => { resolveGrant = resolve; });
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as typeof fetch;

    render(<GiveAccessPanel />);
    const removeBtn = await screen.findByRole('button', { name: /Remove dana@ledgerflow\.test/i });
    assert.equal((removeBtn as HTMLButtonElement).disabled, false);

    fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: 'new@ledgerflow.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Give access' }));
    await waitFor(() => {
      assert.equal((screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }) as HTMLButtonElement).disabled, true);
    });

    await act(async () => {
      resolveGrant?.(new Response(JSON.stringify({ status: 'success', workspaces: [], madeAdmin: false, stillBilled: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    await waitFor(() => {
      assert.equal((screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }) as HTMLButtonElement).disabled, false);
      assert.equal((screen.getByRole('button', { name: 'Give access' }) as HTMLButtonElement).disabled, false);
    });
  });
});
