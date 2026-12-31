/**
 * #1335 B5: workspace detail and global policy defaults in the admin command center.
 *
 * - Workspace detail: one workspace's full administrative state (policy/billing fields plus the
 *   grants that cover it) in a read-only panel.
 * - Global defaults: a safe preview of exactly which workspaces differ and by what, then an apply
 *   scoped to the policy fields only — plan, balances, seats, subscriptions and grants are never
 *   part of the payload, and every target gets an explicit outcome.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkspaceDetailPanel } from '../components/platform/WorkspaceDetailPanel';
import { GlobalDefaultsPanel } from '../components/platform/GlobalDefaultsPanel';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { toast } from 'sonner';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const TENANTS = [
  { id: 'ws-1', name: 'Acme' },
  { id: 'ws-2', name: 'Globex' },
];

const grant = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'grant-1', uid: 'u-1', email: 'alice@example.com', kind: 'tester', level: 'pro',
  scope: 'selected_workspaces', workspaceIds: ['ws-1'], reason: 'Acceptance run',
  grantedBy: { uid: 'admin-9', email: 'admin@example.com' },
  grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, status: 'active', ...over,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Every test acts as a platform admin on an owner workspace. */
const asAdmin = () => {
  setComponentWorkspace('owner');
  useAuthStore.setState(state => ({
    user: state.user ? { ...state.user, uid: 'admin-self', email: 'admin@example.com' } : state.user,
  }));
};

// capture toasts across a test
function captureToasts() {
  const said: string[] = [];
  const real = {
    success: (toast as { success: unknown }).success,
    error: (toast as { error: unknown }).error,
    warning: (toast as { warning: unknown }).warning,
  };
  (toast as { success: unknown }).success = (m: unknown) => { said.push(`ok: ${String(m)}`); return 1; };
  (toast as { error: unknown }).error = (m: unknown) => { said.push(`error: ${String(m)}`); return 1; };
  (toast as { warning: unknown }).warning = (m: unknown) => { said.push(`warn: ${String(m)}`); return 1; };
  return { said, restore: () => { (toast as { success: unknown }).success = real.success; (toast as { error: unknown }).error = real.error; (toast as { warning: unknown }).warning = real.warning; } };
}

describe('B5: WorkspaceDetailPanel', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it("shows one workspace's policy fields and the grants covering it", async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/workspaces/ws-1')) {
        return json({
          status: 'success',
          workspace: {
            id: 'ws-1', name: 'Acme', plan: 'pro', concurrentUserLimit: 25, maxSeats: 5,
            computeCreditBalance: 4200, apiQuotaMonthlyLimitCents: 50000, bypassBilling: false,
          },
          grants: [grant()],
        });
      }
      return json({});
    }) as typeof fetch;

    render(<WorkspaceDetailPanel tenants={TENANTS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Acme' }));
    await waitFor(() => {
      assert.ok(screen.getAllByText('Acme').length >= 1);
      assert.ok(screen.getByText('pro'), 'the plan is shown');
      assert.ok(screen.getByText('25'), 'the concurrent user limit is shown');
      assert.ok(screen.getByText('alice@example.com'), 'the covering grant is listed');
      assert.ok(screen.getByText('Acceptance run'), 'the grant reason is shown');
    });
  });
});

describe('B5: GlobalDefaultsPanel safe preview and apply', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it('previews the edited values and retries the same apply with per-target outcomes', async () => {
    asAdmin();
    const previewBodies: Array<Record<string, unknown>> = [];
    const putBodies: Array<Record<string, unknown>> = [];
    const putOperationIds: Array<string | null> = [];
    const origConfirm = window.confirm;
    window.confirm = () => true;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/workspace-defaults/preview') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        previewBodies.push(parsed);
        const defaults = parsed.defaults as Record<string, unknown>;
        return json({
          status: 'success',
          defaults,
          workspaces: [
            { id: 'ws-1', name: 'Acme', diffs: [{ field: 'concurrentUserLimit', current: 25, default: defaults.concurrentUserLimit }] },
            { id: 'ws-2', name: 'Globex', diffs: [] },
          ],
        });
      }
      if (url.includes('/api/v1/admin/workspace-defaults') && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        putBodies.push(parsed);
        putOperationIds.push(new Headers(init.headers).get('x-operation-id'));
        // the payload is strictly the policy defaults + targets: never plan/balances/seats
        const defaults = parsed.defaults as Record<string, unknown>;
        for (const forbidden of ['plan', 'computeCreditBalance', 'maxSeats', 'seats']) {
          assert.ok(!(forbidden in defaults), `defaults must never carry ${forbidden}`);
        }
        assert.deepEqual(parsed.workspaceIds, ['ws-1']);
        if (putBodies.length === 1) return json({ status: 'error', message: 'Apply response lost' }, 503);
        return json({
          status: 'success',
          data: { updated: [{ id: 'ws-1', fields: ['concurrentUserLimit'] }], skipped: [] },
        });
      }
      return json({});
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GlobalDefaultsPanel />);
      fireEvent.click(screen.getByRole('button', { name: /Preview affected workspaces/i }));
      await waitFor(() => {
        assert.ok(screen.getByText(/Safe preview/i), 'the preview section appears');
        assert.ok(screen.getByText(/1 of 2 workspaces differ/i), 'only the differing workspace is counted');
        assert.ok(screen.getAllByText((_content, el) => el?.textContent === 'concurrentUserLimit: 25 → 50').length >= 1, 'the field-level diff is shown');
        assert.ok(screen.getByText(/Already matches the proposed defaults/i), 'the matching workspace says so');
      });

      const applyButton = screen.getByRole('button', { name: /Apply to selected \(1\)/i }) as HTMLButtonElement;
      fireEvent.click(applyButton);
      await waitFor(() => assert.equal(putBodies.length, 1));
      await waitFor(() => assert.equal(applyButton.disabled, false));
      assert.ok(said.some(m => m.startsWith('error: ') && m.includes('Apply response lost')));
      fireEvent.click(applyButton);
      await waitFor(() => {
        assert.equal(putBodies.length, 2, 'the unchanged apply is retried');
        assert.ok(said.some(m => m.startsWith('ok: ') && m.includes('Defaults applied to 1 workspace')), 'the per-target outcome is surfaced');
      });
      assert.equal(putOperationIds[0], putOperationIds[1], 'the retry reuses its idempotency key');
      assert.ok(putOperationIds[0], 'apply carries an operation id header');
      assert.deepEqual(putBodies[0], putBodies[1], 'the retry sends the identical payload');
      assert.deepEqual(putBodies[0].defaults, previewBodies[0].defaults, 'apply uses the exact previewed values');
      await waitFor(() => assert.ok(screen.getByText(/ws-1: updated concurrentUserLimit/), 'the target-level result remains visible'));
    } finally { restore(); window.confirm = origConfirm; }
  });
  it('uses edited values in the preview and invalidates a stale preview when the form changes', async () => {
    asAdmin();
    const previewBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/workspace-defaults/preview') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        previewBodies.push(parsed);
        const defaults = parsed.defaults as Record<string, unknown>;
        return json({ status: 'success', defaults, workspaces: [
          { id: 'ws-1', name: 'Acme', diffs: [{ field: 'concurrentUserLimit', current: 25, default: defaults.concurrentUserLimit }] },
        ] });
      }
      return json({});
    }) as typeof fetch;

    render(<GlobalDefaultsPanel />);
    const limitInput = screen.getByLabelText('Concurrent user limit');
    fireEvent.change(limitInput, { target: { value: '75' } });
    fireEvent.click(screen.getByRole('button', { name: /Preview affected workspaces/i }));
    await screen.findByText(/Safe preview/);
    assert.equal((previewBodies[0].defaults as Record<string, unknown>).concurrentUserLimit, 75);
    assert.ok(screen.getAllByText((_content, el) => el?.textContent === 'concurrentUserLimit: 25 → 75').length >= 1);

    fireEvent.change(limitInput, { target: { value: '90' } });
    assert.equal(screen.queryByText(/Safe preview/), null, 'the old diff is not left looking current');
    assert.equal((screen.getByRole('button', { name: /Apply to selected/ }) as HTMLButtonElement).disabled, true);
    fireEvent.click(screen.getByRole('button', { name: /Preview affected workspaces/i }));
    await waitFor(() => assert.equal(previewBodies.length, 2));
    await screen.findByText(/Safe preview/);
    assert.equal((previewBodies[1].defaults as Record<string, unknown>).concurrentUserLimit, 90);
  });
});

describe('B5: the panels are wired into the command center workspaces tab', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it('renders workspace detail and global defaults on the workspaces tab', async () => {
    asAdmin();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/telemetry')) {
        return json({ status: 'success', tenants: TENANTS, liveLogs: [] });
      }
      if (url.includes('/api/v1/admin/global-config')) {
        return json({ status: 'success', globalAdminConfig: { creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, maxRegistrationLimit: 100, freeWorkspaceTxCap: 100 } });
      }
      return json({});
    }) as typeof fetch;

    render(<SystemCommandCenter />);
    await waitFor(() => {
      assert.ok(screen.getByText('Workspace detail'), 'the workspace detail panel is on the workspaces tab');
      assert.ok(screen.getByText('Global workspace policy defaults'), 'the global defaults panel is on the workspaces tab');
      assert.ok(screen.getByRole('button', { name: 'Acme' }), 'the tenant list feeds the detail panel');
    });
  });
});
