/**
 * D3 (#1335 B7): customer browser journey. The Team screen reports the effective policy the
 * server resolves for a grant-covered workspace (plan source, grant expiry, unlimited seats) and
 * keeps Stripe charges separate. All APIs are mocked in-page; no checkout or live billing call.
 */
import { test, expect } from '@playwright/test';

test('D3: customer team screen shows the effective grant policy and never starts a billing action', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.setItem('ledgerflow-cookie-consent', 'accepted'));
  await page.route('**/d3-customer-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>D3 customer fixture</title><link rel="stylesheet" href="/src/index.css"></head><body><main id="fixture"></main></body></html>',
  }));
  await page.route('**/api/**', route => route.fulfill({ json: { status: 'success' } }));
  await page.goto('/d3-customer-fixture');
  await page.evaluate(async () => {
    const refresh = await import('/@react-refresh');
    refresh.default.injectIntoGlobalHook(window);
    Object.assign(window, { $RefreshReg$: () => {}, $RefreshSig$: () => (type: unknown) => type, __vite_plugin_react_preamble_installed__: true });
    const paths = [
      '/node_modules/.vite/deps/react.js',
      '/node_modules/.vite/deps/react-dom_client.js',
      '/src/components/platform/settings/TeamSettings.tsx',
      '/src/stores/useAuthStore.ts',
    ];
    const [{ default: React }, { default: { createRoot } }, { default: TeamSettings }, { useAuthStore }] = await Promise.all(paths.map(path => import(path)));
    useAuthStore.setState({
      user: { uid: 'customer-owner', email: 'owner@example.com' },
      isGuest: false,
      currentWorkspaceId: 'customer-books',
      workspaces: [{
        id: 'customer-books', uid: 'customer-owner', name: 'Customer Books', currency: 'USD', timezone: 'UTC',
        plan: 'free', members: ['customer-owner', 'member-1'], roles: { 'customer-owner': 'owner', 'member-1': 'viewer' },
      }],
    });
    const win = window as unknown as { __d3: Array<{ url: string; method: string }> };
    win.__d3 = [];
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      win.__d3.push({ url, method: init?.method || 'GET' });
      if (url.includes('/api/v1/billing/status')) {
        return json({
          plan: 'free', effectivePlan: 'enterprise', planSource: 'platform_grant',
          effectiveBillingBypassed: true, effectiveSeatLimit: 25, effectiveTester: false,
          effectiveGrantExpiresAt: '2027-06-30T00:00:00.000Z', hasSubscription: true,
          paymentStatus: 'active', planEndsAt: null,
        });
      }
      if (url.endsWith('/members')) return json({ status: 'success', members: ['customer-owner', 'member-1'], ownerUid: 'customer-owner' });
      if (url.endsWith('/roles')) return json({ status: 'success', roles: { 'customer-owner': 'owner', 'member-1': 'viewer' } });
      if (url.endsWith('/invites')) return json({ status: 'success', invites: [] });
      return json({ status: 'success' });
    }) as typeof fetch;
    createRoot(document.getElementById('fixture')!).render(React.createElement(TeamSettings));
  });

  await expect(page.getByText('2 / Unlimited Used')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/platform grant/i)).toBeVisible();
  await expect(page.getByText(/through Jun 30, 2027/)).toBeVisible();
  await expect(page.getByText(/do not cancel it or stop its charges/i)).toBeVisible();

  const calls = await page.evaluate(() => (window as unknown as { __d3: Array<{ url: string; method: string }> }).__d3);
  expect(calls.some(call => call.url.includes('/api/v1/billing/checkout'))).toBe(false);
  expect(calls.some(call => call.url.includes('/api/v1/billing/verify-session'))).toBe(false);
  expect(calls.filter(call => call.method !== 'GET')).toEqual([]);
});
