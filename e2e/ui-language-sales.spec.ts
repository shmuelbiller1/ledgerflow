import { test, expect } from '@playwright/test';

for (const width of [390, 1280]) test(`Accessibility & language sets Hebrew and Sales uses RTL at ${width}px`, async ({ page }) => {
  // several first visits (home, Help, Sales) can each wait on a dev-server build, so the test gets room for them
  test.setTimeout(90_000);
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    localStorage.setItem('has_seen_onboarding', 'true');
    // start in English once; the reload below must keep the choice, so this runs on the first load only
    if (!sessionStorage.getItem('lf_language_reset')) { localStorage.removeItem('lf_language'); sessionStorage.setItem('lf_language_reset', '1'); }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as Guest', exact: true }).click();
  await page.goto('/#help');
  await page.getByRole('button', { name: 'Accessibility & language', exact: true }).click();
  await page.getByRole('button', { name: 'עברית', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'he');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'he');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.goto('/#sales');
  // the dev server builds the Sales screen on its first visit, which can outlast the 5 s default on a busy runner
  await expect(page.getByRole('heading', { name: 'מכירות', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'חשבוניות', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'לקוחות', exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'מספר', exact: true })).toBeAttached();
  await expect(page.getByRole('columnheader', { name: 'לקוח', exact: true })).toBeAttached();

  await page.goto('/#help');
  // G-6: Help is in Hebrew now, its tabs included
  await page.getByRole('button', { name: 'נגישות ושפה', exact: true }).click();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});
