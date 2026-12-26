/**
 * D3 (#1335): browser admin journey for the canonical access panel.
 * Covers preview with explicit AI credits, step-up refusal, canonical grant creation, plan override
 * and platform-admin role changes. All API responses are mocked in-page; no live billing or admin
 * write leaves the browser.
 */
import { test, expect } from '@playwright/test';

test('D3: admin previews credits, is refused without step-up, then uses canonical grant, plan and role paths', async ({ page }) => {
  // The spec imports the admin panel through the Vite dev server; cold module compilation can exceed the default timeout.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.setItem('ledgerflow-cookie-consent', 'accepted'));
  await page.route('**/d3-admin-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>D3 admin fixture</title><link rel="stylesheet" href="/src/index.css"></head><body><main id="fixture"></main></body></html>',
  }));
  await page.route('**/api/**', route => route.fulfill({ json: { status: 'success' } }));
  await page.goto('/d3-admin-fixture');
  await page.evaluate(async () => {
    const refresh = await import('/@react-refresh');
    refresh.default.injectIntoGlobalHook(window);
    Object.assign(window, { $RefreshReg$: () => {}, $RefreshSig$: () => (type: unknown) => type, __vite_plugin_react_preamble_installed__: true });
    const paths = [
      '/node_modules/.vite/deps/react.js',
      '/node_modules/.vite/deps/react-dom_client.js',
      '/src/components/platform/GrantManagementPanel.tsx',
      '/src/stores/useAuthStore.ts',
    ];
    const [{ default: React }, { default: { createRoot } }, { GrantManagementPanel }, { useAuthStore }] = await Promise.all(paths.map(path => import(path)));
    useAuthStore.setState({
      user: { uid: 'admin-1', email: 'admin@example.com' },
      isGuest: false,
      currentWorkspaceId: 'ws-admin',
      workspaces: [{ id: 'ws-admin', uid: 'admin-1', name: 'Admin Books', currency: 'USD', timezone: 'UTC' }],
    });
    const win = window as unknown as { __d3: Array<{ url: string; method: string; body: Record<string, unknown> | null }> };
    win.__d3 = [];
    let grants: Array<Record<string, unknown>> = [{
      id: 'grant-alice', uid: 'alice-uid', email: 'alice@example.com', kind: 'tester',
      scope: 'all_owned_workspaces', reason: 'Existing tester cohort', grantedBy: { uid: 'admin-1', email: 'admin@example.com' },
      grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, status: 'active',
    }];
    let admins: Array<Record<string, unknown>> = [{ uid: 'dana-uid', email: 'dana@example.com', role: 'admin' }];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    window.confirm = () => true;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      win.__d3.push({ url, method, body });
      if (url.includes('/api/v1/admin/platform-grants/preview') && method === 'POST') {
        return json({
          status: 'success',
          data: {
            ok: true, previewId: 'd3-preview-ok', blockingReason: null, coversFutureWorkspaces: true, rejectedWorkspaceIds: [], stillBilled: [],
            expiresAt: null, aiCredits: { grant: 2500, month: '2026-12', appliesTo: 'each covered workspace in the grant month; not rolled over' },
            workspaces: [{
              id: 'ws-bob', name: 'Bob Books',
              before: { effectivePlan: 'free', planSource: 'default_free', billingBypassed: false, tester: false, aiCreditsGranted: 0 },
              after: { effectivePlan: 'enterprise', planSource: 'platform_grant', billingBypassed: true, tester: false, aiCreditsGranted: 2500 },
              stillBilled: false,
            }],
          },
        });
      }
      if (url.endsWith('/api/v1/admin/platform-grants') && method === 'POST') {
        if (body?.email === 'refused@example.com') {
          return json({ status: 'error', code: 'ADMIN_STEP_UP_REQUIRED', reason: 'stale_auth', message: 'Sign in again with two-step verification before this platform-admin action.' }, 403);
        }
        const grant = {
          id: `grant-${String(body?.email || 'new')}`, uid: 'bob-uid', email: body?.email, kind: body?.kind,
          ...(body?.level ? { level: body.level } : {}), ...(body?.aiCredits ? { aiCredits: body.aiCredits } : {}),
          scope: body?.scope, reason: body?.reason, grantedBy: { uid: 'admin-1', email: 'admin@example.com' },
          grantedAt: '2026-12-21T00:00:00.000Z', expiresAt: null, status: 'active',
        };
        grants = [...grants, grant];
        return json({ status: 'success', data: { grant, workspaces: [{ id: 'ws-bob', name: 'Bob Books' }], coversFutureWorkspaces: false, rejectedWorkspaceIds: [], stillBilled: [] } });
      }
      if (url.includes('/api/v1/admin/platform-grants') && method === 'GET') {
        return json({ status: 'success', data: grants });
      }
      if (url.includes('/api/v1/admin/users?role=admin')) {
        return json({ status: 'success', users: admins });
      }
      if (url.includes('/api/v1/admin/users?search=') && method === 'GET') {
        return json({ status: 'success', users: [{ uid: 'new-uid', email: 'new@example.com', role: 'client' }], orphaned: [] });
      }
      if (url.includes('/api/v1/admin/users/') && url.endsWith('/role') && method === 'PUT') {
        if (body?.role === 'admin') {
          admins = [...admins, { uid: 'new-uid', email: 'new@example.com', role: 'admin' }];
          return json({ status: 'success', data: { madeAdmin: true, removedAdmin: false } });
        }
        if (body?.role === 'client') {
          admins = admins.filter(a => a.uid !== 'dana-uid');
          return json({ status: 'success', data: { madeAdmin: false, removedAdmin: true } });
        }
      }
      if (url.endsWith('/api/v1/admin/plan-overrides') && method === 'POST') {
        return json({ status: 'success', data: { workspaces: [{ id: 'ws-dana', name: 'Dana Books' }], revokedGrants: [], stillBilled: [] } });
      }
      return json({ status: 'success' });
    }) as typeof fetch;
    createRoot(document.getElementById('fixture')!).render(React.createElement(GrantManagementPanel));
  });

  await expect(page.getByText('alice@example.com', { exact: true })).toBeVisible({ timeout: 20_000 });

  // 1. Preview: explicit AI credits and entitlement before/after, no write.
  await page.getByLabel(/^Email$/i).first().fill('bob@example.com');
  await page.getByRole('combobox', { name: 'Kind', exact: true }).selectOption('complimentary');
  await page.getByRole('combobox', { name: 'Plan level', exact: true }).selectOption('full');
  await page.getByLabel(/AI credits/i).fill('2500');
  await page.getByRole('button', { name: 'Preview effect' }).click();
  const preview = page.getByRole('region', { name: 'Grant effect preview' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('AI credits 0 → 2500');
  await expect(preview).toContainText('2,500 AI credits for 2026-12');
  const createBefore = await page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string }> }).__d3.filter(c => c.method === 'POST' && c.url.endsWith('/api/v1/admin/platform-grants')).length);
  expect(createBefore).toBe(0);

  // 2. Step-up refusal: stale admin session is refused and creates no grant.
  await page.getByLabel(/^Email$/i).first().fill('refused@example.com');
  await page.getByRole('combobox', { name: 'Kind', exact: true }).selectOption('tester');
  await page.getByLabel(/Reason/i).first().fill('D3 refused stale session');
  await page.getByRole('button', { name: 'Preview effect' }).click();
  // Wait for the second preview (the mocked response is email-agnostic) before submitting.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string }> }).__d3.filter(c => c.method === 'POST' && c.url.endsWith('/api/v1/admin/platform-grants/preview')).length)).toBe(2);
  await expect(page.getByRole('button', { name: 'Grant access' })).toBeEnabled();
  await page.getByRole('button', { name: 'Grant access' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string; body: Record<string, unknown> | null }> }).__d3.some(c => c.method === 'POST' && c.url.endsWith('/api/v1/admin/platform-grants') && c.body?.email === 'refused@example.com'))).toBe(true);
  await expect(page.getByText('refused@example.com')).toHaveCount(0);

  // 3. Fresh grant with AI credits succeeds and appears in the ledger.
  await page.getByLabel(/^Email$/i).first().fill('bob@example.com');
  await page.getByRole('combobox', { name: 'Kind', exact: true }).selectOption('complimentary');
  await page.getByRole('combobox', { name: 'Plan level', exact: true }).selectOption('full');
  await page.getByLabel(/AI credits/i).fill('2500');
  await page.getByLabel(/Reason/i).first().fill('D3 browser grant with credits');
  await page.getByRole('button', { name: 'Preview effect' }).click();
  await expect(preview).toContainText('AI credits 0 → 2500');
  await page.getByRole('button', { name: 'Grant access' }).click();
  await expect(page.getByText('bob@example.com')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string; body: Record<string, unknown> | null }> }).__d3.some(c => c.method === 'POST' && c.url.endsWith('/api/v1/admin/platform-grants') && c.body?.email === 'bob@example.com' && c.body?.aiCredits === 2500))).toBe(true);

  // 4. Canonical plan override.
  const overrideSection = page.locator('section', { hasText: 'Set a commercial plan' });
  await overrideSection.getByLabel(/^Email$/i).fill('dana@example.com');
  await overrideSection.getByRole('combobox', { name: 'Plan', exact: true }).selectOption('pro');
  await overrideSection.getByRole('button', { name: 'Set plan' }).click();
  const why = page.getByRole('dialog', { name: /audited plan override/ });
  await why.getByRole('textbox').fill('D3 browser plan override reason');
  await why.getByRole('button', { name: 'Set plan' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string; body: Record<string, unknown> | null }> }).__d3.some(c => c.method === 'POST' && c.url.endsWith('/api/v1/admin/plan-overrides') && c.body?.level === 'pro' && String(c.body?.reason || '').length >= 8))).toBe(true);

  // 5. Canonical platform-admin role grant and removal.
  const adminSection = page.locator('section', { hasText: 'Platform admins' });
  await adminSection.getByLabel(/^Email$/i).fill('new@example.com');
  await adminSection.getByRole('button', { name: 'Make admin' }).click();
  await expect(adminSection.getByText('new@example.com').first()).toBeVisible({ timeout: 10_000 });
  await adminSection.getByRole('button', { name: /Remove dana@example\.com/i }).click();
  await expect(adminSection.getByText('dana@example.com')).toHaveCount(0, { timeout: 10_000 });

  // 6. The retired write path is never called anywhere in the journey.
  const usedLegacy = await page.evaluate(() => (window as unknown as { __d3: Array<{ url: string }> }).__d3.some(c => c.url.includes('/api/v1/admin/give-access')));
  expect(usedLegacy).toBe(false);
});
