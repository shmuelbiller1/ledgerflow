/**
 * #1335 admin operations UI: overview values and explicit unavailable nulls, tester cohort reset
 * confirmation gate, note creation, invitations and read-only billing display. Fetch is stubbed;
 * the real server routes are covered by admin-operations-routes.test.ts.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { AdminOperationsPanel } from '../components/platform/AdminOperationsPanel';
import { getSupabase } from '../lib/db/client';

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function captureToasts() {
  const said: string[] = [];
  const real = { success: (toast as { success: unknown }).success, error: (toast as { error: unknown }).error, message: (toast as { message: unknown }).message };
  (toast as { success: unknown }).success = (m: unknown) => { said.push(`ok: ${String(m)}`); return 1; };
  (toast as { error: unknown }).error = (m: unknown) => { said.push(`error: ${String(m)}`); return 1; };
  (toast as { message: unknown }).message = (m: unknown) => { said.push(`msg: ${String(m)}`); return 1; };
  return { said, restore: () => {
    (toast as { success: unknown }).success = real.success;
    (toast as { error: unknown }).error = real.error;
    (toast as { message: unknown }).message = real.message;
  } };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const me = {
  uid: 'admin-1', platformAdmin: true, roles: [], active: true, capabilities: ['operations.view', 'billing.view', 'notes.write', 'cohort.feedback', 'cohort.reset', 'invitations.send', 'data_rights.manage', 'staff.assign'],
  matrix: [
    { id: 'support_viewer', label: 'Support viewer', description: 'Read-only', capabilities: ['operations.view'] },
    { id: 'support_agent', label: 'Support agent', description: 'Notes and feedback', capabilities: ['operations.view', 'notes.write', 'cohort.feedback'] },
  ],
};
const overview = {
  checkedAt: '2026-12-21T00:00:00.000Z',
  schedules: [{ id: 'daily', path: '/api/cron/daily', schedule: '10 6 * * *' }],
  jobs: [{ id: 'maintenance', cron: 'daily' }],
  lastDailyRun: { finishedAt: '2026-12-21T06:10:00.000Z', status: 'ok', failedJobs: [] },
  metrics: { activeGrants: { value: 2 }, suspendedAccounts: { value: null, note: 'Query unavailable; not reported as zero.' } },
  unavailable: ['suspendedAccounts'],
};

describe('AdminOperationsPanel', () => {
  it('shows measured overview values and explicit Unavailable nulls', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/me')) return json({ status: 'success', data: me });
      if (url.endsWith('/overview')) return json({ status: 'success', data: overview });
      return json({ status: 'success', data: [] });
    }) as typeof fetch;
    render(<AdminOperationsPanel />);
    await waitFor(() => { assert.ok(screen.getByText('activeGrants')); });
    assert.ok(screen.getByText('2'));
    assert.ok(screen.getByText('Unavailable'));
    assert.ok(screen.getByText('Unavailable sources: suspendedAccounts'));
    assert.ok(screen.getByText('Platform admin', { exact: false }));
  });

  it('requires the exact confirmation phrase before a tester environment reset is sent', async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const cohort = [{
      uid: 'tester-1', email: 'tester@example.com', lifecycle: 'active', liveAccount: false,
      grant: { id: 'g1', purpose: 'Beta', reason: 'Cohort', grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null },
      workspaces: [{ id: 'ws-demo', name: 'Demo Book', environment: 'demo', liveAccount: false, resetEligible: true, resetBlockedReason: null }],
      feedback: [],
    }];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/me')) return json({ status: 'success', data: me });
      if (url.endsWith('/overview')) return json({ status: 'success', data: overview });
      if (url.endsWith('/cohort') && (!init || !init.method || init.method === 'GET')) return json({ status: 'success', data: cohort });
      if (url.endsWith('/cohort/reset')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        posts.push({ url, body });
        return json({ status: 'success', data: { resetId: 'tr_1', status: 'completed', totalDeleted: 2, deleted: {}, failures: [] } });
      }
      return json({ status: 'success', data: [] });
    }) as typeof fetch;

    const toasts = captureToasts();
    try {
      render(<AdminOperationsPanel />);
      await waitFor(() => { assert.ok(screen.getByRole('tab', { name: 'Tester cohort' })); });
      fireEvent.click(screen.getByRole('tab', { name: 'Tester cohort' }));
      await waitFor(() => { assert.ok(screen.getByText('tester@example.com')); });
      const resetButton = screen.getByRole('button', { name: 'Reset test environment' }) as HTMLButtonElement;
      assert.equal(resetButton.disabled, true, 'disabled before confirmation');
      fireEvent.change(screen.getByLabelText('Reset reason for Demo Book'), { target: { value: 'Clean demo before next session' } });
      fireEvent.change(screen.getByLabelText('Reset confirmation for Demo Book'), { target: { value: 'RESET TEST ENVIRONMENT' } });
      assert.equal(resetButton.disabled, false);
      fireEvent.click(resetButton);
      await waitFor(() => { assert.equal(posts.length, 1); });
      assert.equal(posts[0].body.confirmation, 'RESET TEST ENVIRONMENT');
      assert.equal(posts[0].body.workspaceId, 'ws-demo');
      await waitFor(() => { assert.ok(toasts.said.some(m => m.includes('Reset removed 2 test row(s)'))); });
    } finally { toasts.restore(); }
  });

  it('adds a note through the API and shows the saved masked note', async () => {
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/me')) return json({ status: 'success', data: me });
      if (url.endsWith('/overview')) return json({ status: 'success', data: overview });
      if (url.endsWith('/notes') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        posts.push(body);
        return json({ status: 'success', data: { id: 'note-1', targetType: 'user', targetId: 'user-1', body: 'Saved note', reason: 'Call', authorEmail: 'agent@example.com', createdAt: '2026-12-21T00:00:00.000Z' } });
      }
      return json({ status: 'success', data: [] });
    }) as typeof fetch;
    render(<AdminOperationsPanel />);
    await waitFor(() => { assert.ok(screen.getByRole('tab', { name: 'Notes' })); });
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    await waitFor(() => { assert.ok(screen.getByLabelText('Note target id')); });
    fireEvent.change(screen.getByLabelText('Note target id'), { target: { value: 'user-1' } });
    fireEvent.change(screen.getByLabelText('Note reason'), { target: { value: 'Call' } });
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'Saved note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => { assert.equal(posts.length, 1); });
    assert.deepEqual(posts[0], { targetType: 'user', targetId: 'user-1', reason: 'Call', body: 'Saved note' });
    await waitFor(() => { assert.ok(screen.getByText('Saved note')); });
  });

  it('loads read-only billing facts with masked subscription ids and sends an invitation', async () => {
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/me')) return json({ status: 'success', data: me });
      if (url.endsWith('/overview')) return json({ status: 'success', data: overview });
      if (url.includes('/billing?')) return json({ status: 'success', data: {
        uid: 'u-1', found: true, checkedAt: '2026-12-21T00:00:00.000Z', note: 'Read-only', grants: [],
        workspaces: [{ id: 'ws-1', name: 'Books', effectivePlan: 'growth', planSource: 'paid_subscription', stillBilled: true, tester: false, subscription: { subscriptionIdMasked: 'sub_••••7890', status: 'active' }, discrepancies: [] }],
      } });
      if (url.endsWith('/invitations') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        posts.push(body);
        return json({ status: 'success', data: { id: 'inv_1', email: body.email, role: body.role, status: 'pending', createdAt: '2026-12-21T00:00:00.000Z', expiresAt: '2026-12-28T00:00:00.000Z' } });
      }
      if (url.endsWith('/invitations')) return json({ status: 'success', data: [] });
      return json({ status: 'success', data: [] });
    }) as typeof fetch;
    render(<AdminOperationsPanel />);
    await waitFor(() => { assert.ok(screen.getByRole('tab', { name: 'Billing ops' })); });
    fireEvent.click(screen.getByRole('tab', { name: 'Billing ops' }));
    await waitFor(() => { assert.ok(screen.getByLabelText('Billing user id or email')); });
    fireEvent.change(screen.getByLabelText('Billing user id or email'), { target: { value: 'owner@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load billing facts' }));
    await waitFor(() => { assert.ok(screen.getByText(/sub_••••7890/)); });
    assert.ok(screen.getByText('Still billed by Stripe'));
    assert.equal(document.body.textContent?.includes('sub_live_1234567890'), false);

    fireEvent.click(screen.getByRole('tab', { name: 'Invitations' }));
    await waitFor(() => { assert.ok(screen.getByLabelText('Email')); });
    const roleOptions = Array.from((screen.getByLabelText('Role') as HTMLSelectElement).options).map(o => o.value);
    assert.ok(roleOptions.includes('platform_admin'), 'platform admin can invite another admin');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new.support@example.com' } });
    fireEvent.change(screen.getByLabelText('Invitation reason'), { target: { value: 'Support inbox coverage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => { assert.equal(posts.length, 1); });
    assert.equal(posts[0].email, 'new.support@example.com');
    assert.ok(String(posts[0].operationId).startsWith('ui-'));
    await waitFor(() => { assert.ok(screen.getByText('new.support@example.com')); });
  });
});
