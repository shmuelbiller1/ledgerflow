import { test, expect, type Page } from '@playwright/test';
import { POLICY_VERSION } from '../src/lib/legal/policy';

// A local dev build uses the inert publishable key, so a stored session is believed as is.
const SESSION_KEY = 'sb-ledgerflow-unconfigured-auth-token';
const USER_ID = '7d2a8c4e-1b3f-4a5d-9c6e-0f1a2b3c4d5e';

async function signInWithSession(page: Page, userMetadata: Record<string, unknown>) {
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
  await page.route('**/rest/v1/**', route => route.fulfill({ status: 200, json: [] }));
  await page.addInitScript(([key, userId, meta]) => {
    const now = Math.floor(Date.now() / 1000);
    localStorage.setItem('isGuest', 'false');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    localStorage.setItem(key, JSON.stringify({
      access_token: 'policy-test-access-token', token_type: 'bearer', refresh_token: 'policy-test-refresh-token',
      expires_in: 3600, expires_at: now + 3600,
      user: { id: userId, aud: 'authenticated', email: 'policy@example.test', role: 'authenticated', created_at: '2026-01-01T00:00:00Z', user_metadata: meta },
    }));
  }, [SESSION_KEY, USER_ID, userMetadata] as const);
}

test('an account with no recorded acceptance must agree before the app opens, and the agreement is saved', async ({ page }) => {
  const saved: unknown[] = [];
  await page.route('**/auth/v1/user**', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { data?: { policyAcceptance?: unknown } };
      saved.push(body.data?.policyAcceptance);
      await route.fulfill({ status: 200, json: { id: USER_ID, aud: 'authenticated', email: 'policy@example.test', role: 'authenticated', created_at: '2026-01-01T00:00:00Z', user_metadata: { policyAcceptance: body.data?.policyAcceptance } } });
      return;
    }
    await route.fulfill({ status: 200, json: { id: USER_ID, aud: 'authenticated', email: 'policy@example.test', role: 'authenticated', created_at: '2026-01-01T00:00:00Z', user_metadata: {} } });
  });
  await signInWithSession(page, {});
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Please review our updated terms' })).toBeVisible();
  // The policy opens from the screen and is plain-language.
  await page.getByRole('button', { name: 'Privacy Policy' }).click();
  await expect(page.getByText('We do not sell your data or use it for advertising.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'I agree, continue' }).click();
  await expect(page.getByRole('alert')).toContainText('Terms of Service and Privacy Policy');
  expect(saved).toHaveLength(0);

  await page.getByRole('checkbox', { name: /I have read and agree to the/ }).check();
  await page.getByRole('button', { name: 'I agree, continue' }).click();
  await expect(page.getByRole('heading', { name: 'Please review our updated terms' })).toBeHidden();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ version: POLICY_VERSION, via: 'prompt' });
});

test('an invitation link does not open the app before the policy is accepted', async ({ page }) => {
  await signInWithSession(page, {});
  await page.goto('/invite/policy-test-token');
  await expect(page.getByRole('heading', { name: 'Please review our updated terms' })).toBeVisible();
});

test('an account that accepted the current version goes straight in', async ({ page }) => {
  await signInWithSession(page, { policyAcceptance: { version: POLICY_VERSION, acceptedAt: '2026-12-20T00:00:00Z', via: 'signup' } });
  await page.goto('/');
  await expect(page.getByRole('main').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Please review our updated terms' })).toHaveCount(0);
});

test('the sign-up form will not submit until the box is ticked', async ({ page }) => {
  await page.route('**/rest/v1/**', route => route.fulfill({ status: 200, json: [] }));
  const signups: unknown[] = [];
  await page.route('**/api/v1/auth/sign-up', async route => {
    signups.push(route.request().postDataJSON());
    await route.fulfill({ status: 400, json: { error: 'test stop', code: 'signup-failed' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Switch to Sign up' }).click();
  await page.getByLabel('Email address').fill('new@example.test');
  await page.getByLabel('Password').fill('blue-harbor-41-lantern');
  await page.getByRole('button', { name: 'Sign up with Email' }).click();
  await expect(page.getByRole('alert')).toContainText('Terms of Service and Privacy Policy');
  expect(signups).toHaveLength(0);
  await page.getByRole('checkbox', { name: /I have read and agree to the/ }).check();
  await page.getByRole('button', { name: 'Sign up with Email' }).click();
  await expect.poll(() => signups.length).toBe(1);
  expect(signups[0]).toMatchObject({ email: 'new@example.test', password: 'blue-harbor-41-lantern' });
});
