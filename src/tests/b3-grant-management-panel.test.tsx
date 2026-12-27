/**
 * #1335 B3/B4/B6: the consolidated GrantManagementPanel.
 *
 * B3 — the grant ledger: list, create (kind/scope/expiry/reason), revoke, extend. Every action
 * surfaces the server's own outcome (covered workspaces, rejected workspaces, still-billed,
 * still-bypassed) instead of a blanket success.
 * B4 — platform-admin grant/revoke with confirmation; a revocation that did not commit is an error.
 * B6 — the panel is wired into the command-center view, replacing the legacy GiveAccessPanel.
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GrantManagementPanel } from '../components/platform/GrantManagementPanel';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import { toast } from 'sonner';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { answerQuestion } from './helpers/answerQuestion';

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const grant = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'grant-1', uid: 'u-1', email: 'alice@example.com', kind: 'tester',
  scope: 'all_owned_workspaces', reason: 'Acceptance run', grantedBy: { uid: 'admin-9', email: 'admin@example.com' },
  grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, status: 'active', ...over,
});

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

describe('B3: GrantManagementPanel grant ledger', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it('says that access waits for an address without an account, and lets it be cancelled but not extended', async () => {
    setComponentWorkspace('owner');
    globalThis.fetch = (async (url: string | URL | Request) => {
      const path = String(url instanceof Request ? url.url : url);
      const data = path.includes('/preview')
        ? { ok: true, previewId: 'p', blockingReason: null, coversFutureWorkspaces: true, noAccountYet: true, rejectedWorkspaceIds: [], stillBilled: [], expiresAt: '2027-01-23T00:00:00.000Z', workspaces: [] }
        : [grant({ id: 'grant_wait_1', uid: '', email: 'soon@example.com', status: 'waiting', durationDays: 30 })];
      return new Response(JSON.stringify({ status: 'success', data, users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<GrantManagementPanel />);
    const row = (await screen.findByText('soon@example.com')).closest('li')!;
    assert.match(row.textContent!, /waiting.*30 days from the day they have an account/s);
    assert.deepEqual([...row.querySelectorAll('button:not([hidden])')].map(b => b.textContent), ['Revoke']);
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'soon2@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
    assert.ok(await screen.findByText(/This address has no account yet/));
  });

  it('lists active grants and creates one, surfacing covered workspaces and still-billed', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: 'admin-self', email: 'admin@example.com' } : state.user,
    }));
    let grants = [grant()];
    const postBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/platform-grants') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', data: grants }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants/preview') && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'success', data: {
          ok: true, previewId: 'preview-token-ok', blockingReason: null, coversFutureWorkspaces: true, rejectedWorkspaceIds: [], stillBilled: ['ws-2'], expiresAt: null,
          workspaces: [{
            id: 'ws-1', name: 'Acme',
            before: { effectivePlan: 'free', planSource: 'default_free', billingBypassed: false, tester: false },
            after: { effectivePlan: 'free', planSource: 'platform_grant', billingBypassed: true, tester: true },
            stillBilled: true,
          }],
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        postBodies.push(parsed);
        assert.ok(parsed.operationId, 'a stable operation id is sent for idempotent replay');
        assert.equal(parsed.kind, 'tester');
        assert.equal(parsed.reason, 'New tester');
        assert.equal(parsed.previewId, 'preview-token-ok', 'the previewId from the preview is sent on create');
        grants = [...grants, grant({ id: 'grant-2', uid: 'u-2', email: parsed.email as string, reason: parsed.reason as string })];
        return new Response(JSON.stringify({
          status: 'success',
          data: { grant: grants[1], workspaces: [{ id: 'ws-1', name: 'Acme' }], coversFutureWorkspaces: false, rejectedWorkspaceIds: [], stillBilled: ['ws-2'] },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      await waitFor(() => { assert.ok(screen.getByText('alice@example.com')); });

      // the grant-create form's email input (first email input on the page)
      const emailInputs = screen.getAllByLabelText(/^Email$/i) as HTMLInputElement[];
      const grantEmailInput = emailInputs[0];
      fireEvent.change(grantEmailInput, { target: { value: 'bob@example.com' } });
      fireEvent.change(screen.getByLabelText(/^Kind$/i), { target: { value: 'tester' } });
      fireEvent.change(screen.getByLabelText(/^Reason/i), { target: { value: 'New tester' } });
      const createButton = screen.getByRole('button', { name: 'Grant access' }) as HTMLButtonElement;
      assert.equal(createButton.disabled, true, 'create is disabled until the effect is previewed');
      fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
      await screen.findByRole('region', { name: 'Grant effect preview' });
      await waitFor(() => assert.equal(createButton.disabled, false));
      fireEvent.click(createButton);

      await waitFor(() => {
        assert.equal(postBodies.length, 1);
        assert.ok(said.some(m => m.startsWith('ok: ') && m.includes('Acme')), 'covered workspace is named');
        assert.ok(said.some(m => m.startsWith('warn: ') && m.includes('ws-2')), 'still-billed is surfaced');
      });
      await waitFor(() => {
        assert.ok(screen.getByText('bob@example.com'), 'the new grant appears in the ledger');
      });
    } finally { restore(); }
  });

  it('asks whether books opened later are covered, and lets a running grant change its answer', async () => {
    setComponentWorkspace('owner');
    let scope = 'all_owned_workspaces';
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sent.push({ url: String(url), body });
        if ('laterBooks' in body && String(url).endsWith('/extend')) scope = body.laterBooks ? 'all_owned_workspaces' : 'selected_workspaces';
      }
      const data = String(url).endsWith('/preview') ? null : [grant({ scope, ...(scope === 'selected_workspaces' ? { workspaceIds: ['ws-1', 'ws-2'] } : {}) })];
      return new Response(JSON.stringify({ status: 'success', data, users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<GrantManagementPanel />);
    fireEvent.change(screen.getAllByLabelText(/^Email$/i)[0], { target: { value: 'bob@example.com' } });
    fireEvent.change(screen.getByLabelText('Also workspaces opened later'), { target: { value: 'no' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
    await waitFor(() => assert.deepEqual([sent[0]?.body.scope, sent[0]?.body.laterBooks], ['all_owned_workspaces', false]));

    fireEvent.click(await screen.findByRole('button', { name: 'Leave later ones out' }));
    assert.match(await answerQuestion('Only the shops of today'), /alice@example\.com owns today/);
    fireEvent.click(await screen.findByRole('button', { name: 'Cover all, also later ones' }));
    await answerQuestion('A new shop opens soon');
    await screen.findByRole('button', { name: 'Leave later ones out' });
    const changes = sent.filter(one => one.url.endsWith('/grant-1/extend')).map(one => [one.body.laterBooks, one.body.reason, one.body.expiresAt]);
    assert.deepEqual(changes, [[false, 'Only the shops of today', undefined], [true, 'A new shop opens soon', undefined]]);
    // choosing workspaces by hand leaves nothing to ask
    fireEvent.change(screen.getByLabelText(/^Scope$/i), { target: { value: 'selected_workspaces' } });
    assert.equal(screen.queryByLabelText('Also workspaces opened later'), null);
  });

  it('creates a selected-workspace Growth grant and reuses the operation id on an unchanged retry', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    const postBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/admin/platform-grants/preview' && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'success', data: {
          ok: true, previewId: 'preview-token-ok', blockingReason: null, coversFutureWorkspaces: false, rejectedWorkspaceIds: [], stillBilled: [], expiresAt: null,
          workspaces: [{
            id: 'ws-1', name: 'Acme Books',
            before: { effectivePlan: 'free', planSource: 'default_free', billingBypassed: false, tester: false },
            after: { effectivePlan: 'growth', planSource: 'platform_grant', billingBypassed: true, tester: false },
            stillBilled: false,
          }],
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/admin/platform-grants' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        postBodies.push(parsed);
        if (postBodies.length === 1) {
          return new Response(JSON.stringify({ status: 'error', message: 'Response lost before commit' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          status: 'success',
          data: { grant: grant({ id: 'grant-2', kind: 'complimentary', level: 'growth', scope: 'selected_workspaces', workspaceIds: ['ws-1'] }), workspaces: [{ id: 'ws-1', name: 'Acme Books' }], coversFutureWorkspaces: false, rejectedWorkspaceIds: [], stillBilled: [] },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/admin/platform-grants') && !init?.method) {
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/admin/users/user-2') {
        return new Response(JSON.stringify({ status: 'success', data: { workspaces: [
          { id: 'ws-1', name: 'Acme Books', relationship: 'owner', plan: 'free', entitlement: { effectivePlan: 'free', planSource: 'workspace' }, subscription: { subscriptionStatus: null, paymentStatus: null } },
          { id: 'ws-member', name: 'Member Only', relationship: 'member', plan: 'pro' },
        ] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/admin/users?') && url.includes('search=')) {
        return new Response(JSON.stringify({ status: 'success', users: [{ uid: 'user-2', email: 'bob@example.com', role: 'client' }], orphaned: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      const emailInputs = screen.getAllByLabelText(/^Email$/i) as HTMLInputElement[];
      fireEvent.change(emailInputs[0], { target: { value: 'bob@example.com' } });
      fireEvent.change(screen.getByLabelText(/^Kind$/i), { target: { value: 'complimentary' } });
      fireEvent.change(screen.getByLabelText(/^Plan level$/i), { target: { value: 'growth' } });
      fireEvent.change(screen.getByLabelText(/^Scope$/i), { target: { value: 'selected_workspaces' } });
      fireEvent.click(screen.getByRole('button', { name: 'Load owned workspaces' }));
      const workspaceCheckbox = await screen.findByRole('checkbox', { name: /Acme Books/ });
      assert.equal(screen.queryByRole('checkbox', { name: /Member Only/ }), null, 'membership alone is not grantable ownership');
      fireEvent.click(workspaceCheckbox);
      fireEvent.change(screen.getByLabelText(/shown in the audit trail/i), { target: { value: 'Approved Growth pilot' } });

      const submit = screen.getByRole('button', { name: 'Grant access' }) as HTMLButtonElement;
      fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
      await screen.findByRole('region', { name: 'Grant effect preview' });
      await waitFor(() => assert.equal(submit.disabled, false));
      fireEvent.click(submit);
      await waitFor(() => assert.equal(postBodies.length, 1));
      await waitFor(() => assert.equal(submit.disabled, false));
      assert.ok(said.some(message => message.startsWith('error: ') && message.includes('Response lost')));
      fireEvent.click(submit);
      await waitFor(() => assert.equal(postBodies.length, 2));

      assert.equal(postBodies[0].operationId, postBodies[1].operationId, 'an unchanged retry replays the same operation identity');
      for (const body of postBodies) {
        assert.equal(body.kind, 'complimentary');
        assert.equal(body.level, 'growth');
        assert.equal(body.scope, 'selected_workspaces');
        assert.deepEqual(body.workspaceIds, ['ws-1']);
        assert.equal(body.reason, 'Approved Growth pilot');
      }
    } finally { restore(); }
  });

  it('revokes a grant with a reason and surfaces still-bypassed workspaces', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    let grants = [grant()];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/platform-grants') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', data: grants }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants/grant-1/revoke') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        assert.equal(parsed.reason, 'Ran out of scope');
        assert.ok(parsed.operationId, 'revocation carries its stable operation id');
        grants = grants.map(g => g.id === 'grant-1' ? { ...g, status: 'revoked', revokedAt: '2026-12-10T00:00:00.000Z', revokeReason: 'Ran out of scope' } : g);
        return new Response(JSON.stringify({
          status: 'success',
          data: { grant: grants[0], workspaces: [{ id: 'ws-1', name: 'Acme' }], stillBypassed: ['ws-3'] },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      await waitFor(() => { assert.ok(screen.getByText('alice@example.com')); });

      fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
      assert.match(await answerQuestion('Ran out of scope'), /^Revoke the .* grant for/);
      await waitFor(() => {
        assert.ok(said.some(m => m.startsWith('ok: ') && m.includes('Acme')));
        assert.ok(said.some(m => m.startsWith('warn: ') && m.includes('ws-3')), 'still-bypassed is surfaced');
      });
    } finally { restore(); }
  });

  it('extends a grant with a new future expiry', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    let grants = [grant()];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/platform-grants') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', data: grants }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants/grant-1/extend') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        assert.ok(parsed.expiresAt, 'a new expiry is sent');
        assert.ok(Date.parse(parsed.expiresAt as string) > Date.now(), 'the expiry is in the future');
        assert.equal(parsed.reason, 'Extended for the pilot cohort');
        assert.ok(parsed.operationId, 'extension carries its stable operation id');
        grants = grants.map(g => g.id === 'grant-1' ? { ...g, expiresAt: parsed.expiresAt as string } : g);
        return new Response(JSON.stringify({ status: 'success', data: grants[0] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      await waitFor(() => { assert.ok(screen.getByText('alice@example.com')); });

      fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
      const future = new Date(Date.now() + 30 * 86400000);
      const local = future.toISOString().slice(0, 16);
      fireEvent.change(screen.getByLabelText(/New expiry date/i), { target: { value: local } });
      fireEvent.change(screen.getByLabelText(/^Reason \(required, at least 8 characters\)$/i), { target: { value: 'Extended for the pilot cohort' } });
      // the dialog's Extend submit button (the ledger row button is now behind the dialog)
      const extendButtons = screen.getAllByRole('button', { name: 'Extend' });
      fireEvent.click(extendButtons[extendButtons.length - 1]);
      await waitFor(() => {
        assert.ok(said.some(m => m.startsWith('ok: ') && m.includes('alice@example.com')), 'extend confirms the person');
      });
    } finally { restore(); }
  });

  it('B3/E7: previews the before/after effect before confirming and shows the tester cohort details', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    const previewBodies: Array<Record<string, unknown>> = [];
    let createCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/admin/platform-grants/preview' && init?.method === 'POST') {
        previewBodies.push(JSON.parse(String(init.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({
          status: 'success',
          data: {
            ok: true,
            previewId: 'preview-token-ok',
            blockingReason: null,
            coversFutureWorkspaces: true,
            rejectedWorkspaceIds: [],
            stillBilled: ['Acme'],
            expiresAt: null,
            workspaces: [{
              id: 'ws-1', name: 'Acme',
              before: { effectivePlan: 'free', planSource: 'default_free', billingBypassed: false, tester: false },
              after: { effectivePlan: 'enterprise', planSource: 'platform_grant', billingBypassed: true, tester: false },
              stillBilled: true,
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/admin/platform-grants' && init?.method === 'POST') {
        createCalls += 1;
        return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', data: [grant({ purpose: 'pilot cohort', grantedAt: '2026-12-01T00:00:00.000Z' })] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<GrantManagementPanel />);
    await waitFor(() => assert.ok(screen.getByText('alice@example.com')));
    assert.ok(screen.getByText('Tester cohort'), 'the tester cohort view is shown');
    assert.ok(screen.getByText(/purpose: pilot cohort/), 'the tester purpose is shown');
    assert.ok(screen.getByText(/live account/), 'the live-account environment label is explicit');

    const emailInputs = screen.getAllByLabelText(/^Email$/i) as HTMLInputElement[];
    fireEvent.change(emailInputs[0], { target: { value: 'bob@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Kind$/i), { target: { value: 'complimentary' } });
    fireEvent.change(screen.getByLabelText(/^Plan level$/i), { target: { value: 'full' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));

    const previewRegion = await screen.findByRole('region', { name: 'Grant effect preview' });
    assert.equal(previewBodies.length, 1, 'the preview endpoint is called');
    assert.equal(previewBodies[0].kind, 'complimentary');
    assert.equal(previewBodies[0].scope, 'all_owned_workspaces');
    assert.match(previewRegion.textContent || '', /free \(default_free\) → enterprise \(platform_grant\), billing bypassed/);
    assert.match(previewRegion.textContent || '', /Stripe subscriptions stay active and still bill: Acme/);
    assert.match(previewRegion.textContent || '', /Covers all workspaces this person owns now and any workspace they own in the future/);
    assert.equal(createCalls, 0, 'preview never creates the grant');
  });

  it('B3/B4: previews explicit AI credits, sends them on create, and surfaces a step-up refusal', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    const previewBodies: Array<Record<string, unknown>> = [];
    const createBodies: Array<Record<string, unknown>> = [];
    let grants: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/admin/platform-grants/preview' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        previewBodies.push(body);
        return new Response(JSON.stringify({ status: 'success', data: {
          ok: true, previewId: 'preview-token-ok', blockingReason: null, coversFutureWorkspaces: true, rejectedWorkspaceIds: [], stillBilled: [], expiresAt: null,
          aiCredits: { grant: 2500, month: '2026-12', appliesTo: 'each covered workspace in the grant month; not rolled over' },
          workspaces: [{
            id: 'ws-1', name: 'Acme',
            before: { effectivePlan: 'free', planSource: 'default_free', billingBypassed: false, tester: false, aiCreditsGranted: 0 },
            after: { effectivePlan: 'enterprise', planSource: 'platform_grant', billingBypassed: true, tester: false, aiCreditsGranted: 2500 },
            stillBilled: false,
          }],
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/v1/admin/platform-grants' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        createBodies.push(body);
        if (body.email === 'refused@example.com') {
          return new Response(JSON.stringify({ status: 'error', code: 'ADMIN_STEP_UP_REQUIRED', reason: 'stale_auth', message: 'Sign in again with two-step verification before this platform-admin action.' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        const createdGrant = grant({ id: 'grant-credit', uid: 'u-9', email: body.email as string, kind: 'complimentary', level: 'growth', aiCredits: 2500 });
        grants = [createdGrant];
        return new Response(JSON.stringify({ status: 'success', data: { grant: createdGrant, workspaces: [{ id: 'ws-1', name: 'Acme' }], coversFutureWorkspaces: false, rejectedWorkspaceIds: [], stillBilled: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/v1/admin/platform-grants') && !init?.method) {
        return new Response(JSON.stringify({ status: 'success', data: grants }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      const emailInput = screen.getAllByLabelText(/^Email$/i)[0] as HTMLInputElement;
      fireEvent.change(emailInput, { target: { value: 'bob@example.com' } });
      fireEvent.change(screen.getByLabelText(/^Kind$/i), { target: { value: 'complimentary' } });
      fireEvent.change(screen.getByLabelText(/^Plan level$/i), { target: { value: 'growth' } });
      fireEvent.change(screen.getByLabelText(/AI credits/i), { target: { value: '2500' } });
      fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
      const region = await screen.findByRole('region', { name: 'Grant effect preview' });
      assert.equal(previewBodies[0].aiCredits, 2500);
      assert.match(region.textContent || '', /AI credits 0 → 2500/);
      assert.match(region.textContent || '', /2,500 AI credits for 2026-12/);
      assert.equal(createBodies.length, 0, 'preview writes nothing');

      // first a refused stale-session attempt, then the fresh grant
      fireEvent.change(emailInput, { target: { value: 'refused@example.com' } });
      fireEvent.change(screen.getByLabelText(/^Reason/i), { target: { value: 'Refused stale admin session' } });
      fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
      await waitFor(() => assert.equal(previewBodies.length, 2, 'the changed form is previewed again'));
      await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Grant access' }) as HTMLButtonElement).disabled, false));
      fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
      await waitFor(() => assert.ok(said.some(m => m.startsWith('error: ') && m.includes('two-step verification'))));
      assert.equal(createBodies[0].email, 'refused@example.com');
      assert.equal(grants.some(g => g.email === 'refused@example.com'), false);

      fireEvent.change(emailInput, { target: { value: 'bob@example.com' } });
      fireEvent.change(screen.getByLabelText(/AI credits/i), { target: { value: '2500' } });
      fireEvent.change(screen.getByLabelText(/^Reason/i), { target: { value: 'Approved grant with explicit AI credits' } });
      fireEvent.click(screen.getByRole('button', { name: 'Preview effect' }));
      await waitFor(() => assert.equal(previewBodies.length, 3, 'the restored form is previewed again'));
      await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Grant access' }) as HTMLButtonElement).disabled, false));
      fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
      await waitFor(() => assert.ok(createBodies.some(b => b.email === 'bob@example.com' && b.aiCredits === 2500)));
      await waitFor(() => assert.ok(screen.getByText('bob@example.com')));
    } finally { restore(); }
  });
});

describe('B4: GrantManagementPanel platform-admin management', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it('makes an admin with confirmation, and shows an error when a revocation did not commit', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({
      user: state.user ? { ...state.user, uid: 'founder', email: 'founder@ledgerflow.test' } : state.user,
    }));
    let admins = [{ uid: 'dana', email: 'dana@ledgerflow.test', role: 'admin' as const }];
    const origConfirm = window.confirm;
    window.confirm = () => true;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: admins }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?search=') && (!init || !init.method)) {
        return new Response(JSON.stringify({ status: 'success', users: [{ uid: 'new-uid', email: 'new@ledgerflow.test', role: 'client' }], orphaned: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users/') && url.endsWith('/role') && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        const opId = (init.headers as Record<string, string> | undefined)?.['X-Operation-Id'] || (init.headers as Record<string, string> | undefined)?.['x-operation-id'];
        assert.ok(opId, 'admin role change carries its stable operation id');
        if (parsed.role === 'client') {
          return new Response(JSON.stringify({ status: 'success', data: { madeAdmin: false, removedAdmin: false }, message: 'directory write failed' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (parsed.role === 'admin') {
          admins = [...admins, { uid: 'new-uid', email: 'new@ledgerflow.test', role: 'admin' as const }];
          return new Response(JSON.stringify({ status: 'success', data: { madeAdmin: true, removedAdmin: false } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      if (url.includes('/api/v1/admin/give-access')) {
        throw new Error('the retired give-access endpoint must not be called');
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { said, restore } = captureToasts();
    try {
      render(<GrantManagementPanel />);
      await waitFor(() => { assert.ok(screen.getAllByText('dana@ledgerflow.test').length >= 1); });

      // the admin-grant email input is the LAST email input (grant form, override form, admin form)
      const emailInputs = screen.getAllByLabelText(/^Email$/i) as HTMLInputElement[];
      const adminEmailInput = emailInputs[emailInputs.length - 1];
      fireEvent.change(adminEmailInput, { target: { value: 'new@ledgerflow.test' } });
      fireEvent.click(screen.getByRole('button', { name: 'Make admin' }));
      await waitFor(() => {
        assert.ok(said.some(m => m.startsWith('ok: ') && m.includes('new@ledgerflow.test')));
        assert.ok(screen.getAllByText('new@ledgerflow.test').length >= 1);
      });
      // wait for adminBusy to clear (the Remove button re-enables) before revoking
      await waitFor(() => {
        assert.equal((screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }) as HTMLButtonElement).disabled, false);
      });

      fireEvent.click(screen.getByRole('button', { name: /Remove dana@ledgerflow\.test/i }));
      await waitFor(() => {
        assert.ok(said.some(m => m.startsWith('error: ') && m.includes('directory write failed')), 'the failure is surfaced');
        assert.ok(!said.some(m => m.startsWith('ok: ') && m.includes('Removed')), 'no success for a removal that did not commit');
        assert.ok(screen.getAllByText('dana@ledgerflow.test').length >= 1, 'the admin stays listed');
      });
    } finally { restore(); window.confirm = origConfirm; }
  });
});

describe('B6: the consolidated panel is wired into the command center', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => { globalThis.fetch = originalFetch; });

  it('renders the grant ledger on the users tab (legacy GiveAccessPanel retired)', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState(state => ({ user: state.user ? { ...state.user, uid: 'admin-self' } : state.user }));
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/telemetry')) {
        return new Response(JSON.stringify({ status: 'success', tenants: [], liveLogs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/global-config')) {
        return new Response(JSON.stringify({ status: 'success', globalAdminConfig: { creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, maxRegistrationLimit: 100, freeWorkspaceTxCap: 100 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/platform-grants')) {
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return new Response(JSON.stringify({ status: 'success', users: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/admin/users')) {
        return new Response(JSON.stringify({ status: 'success', users: [], counts: { profiles: 0, orphaned: 0 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<SystemCommandCenter />);
    fireEvent.click(screen.getByRole('button', { name: /Deep User Matrix/i }));
    await waitFor(() => {
      assert.ok(screen.getByText('Access grants'), 'the consolidated grant ledger is on the users tab');
      assert.ok(screen.getByText('Platform admins'), 'admin management is on the users tab');
      assert.ok(screen.getAllByText('Grant access').length >= 1, 'grant creation is on the users tab');
    });
  });
});
