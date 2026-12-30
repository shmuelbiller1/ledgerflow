import { test, expect } from '@playwright/test';
import { openTool } from './support/openTool';

/**
 * F-19 Mobile navigation: on phone viewports (390x844), tapping "More" in the
 * bottom bar opens the Main navigation as a bottom sheet anchored flush to the
 * bottom edge across the full 390 px width, dismissible via Escape or backdrop,
 * and closing automatically upon selecting a destination screen.
 */
test('F-19: phone sidebar opens as a bottom sheet at 390px, navigates, and dismisses cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });

  await page.goto('/#dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 30_000 });

  const sheet = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  await expect(sheet).toBeHidden();

  const phoneNav = page.getByRole('navigation', { name: 'Phone navigation', exact: true });
  await phoneNav.getByRole('button', { name: 'More', exact: true }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('mobile-sheet-handle')).toBeVisible();

  // Verify bottom-sheet geometry: full 390 px width, anchored to bottom (844 px), leaving backdrop space at top
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(390);
  expect(box.y).toBeGreaterThanOrEqual(24);
  expect(Math.abs(box.y + box.height - 844)).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Escape dismisses the bottom sheet on phones
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Reopen and navigate to Sales -> sheet closes and focus moves to main content
  await phoneNav.getByRole('button', { name: 'More', exact: true }).click();
  await expect(sheet).toBeVisible();
  await openTool(page, 'Sales');
  await expect(page).toHaveURL(/#sales$/);
  await expect(sheet).toBeHidden();
  await expect(page.locator('#main-content').getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 30_000 });
});
