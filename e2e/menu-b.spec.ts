import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { installSmallSample } from './helpers/sampleFixture';
import { setThemeAndLanguage } from './helpers/phase9Matrix';
import { openTool } from './support/openTool';

const SHOTS = path.resolve('docs/verification/images/menu-b');

test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

test('MENU-B: screenshots of the open menu, closed menu and transactions table at 1440 and 390, light and dark', async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    localStorage.setItem('lf_language', 'en');
  });
  await installSmallSample(page);
  await page.goto('/#dashboard', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 15_000 });
  const cookies = page.getByRole('button', { name: 'Essential Only' });
  if (await cookies.isVisible().catch(() => false)) await cookies.click();

  for (const width of [1440, 390] as const) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const theme of ['light', 'dark'] as const) {
      await test.step(`${width} ${theme}`, async () => {
        await page.goto('/#dashboard', { waitUntil: 'networkidle' });
        await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 15_000 });
        await setThemeAndLanguage(page, theme, 'en');
        await page.evaluate(async () => {
          const { useUIStore } = await import('/src/stores/useUIStore.ts');
          useUIStore.getState().setSidebarOpen(false);
        });
        await page.evaluate(() => document.fonts.ready);
        if (width >= 1024) {
          await expect(page.getByRole('navigation', { name: 'Main navigation', exact: true })).toBeVisible();
        }
        await page.screenshot({ path: path.join(SHOTS, `menu-closed-${width}-${theme}.png`) });

        await page.evaluate(async () => {
          const { useUIStore } = await import('/src/stores/useUIStore.ts');
          useUIStore.getState().setSidebarOpen(true);
        });
        const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
        await expect(nav.getByLabel('Find a tool')).toBeVisible();
        await expect(nav.getByRole('region', { name: 'Bookmarks', exact: true })).toBeVisible();
        const all = nav.getByRole('navigation', { name: 'All tools', exact: true });
        await expect(all.locator('summary')).toHaveCount(8);
        await expect(all.getByTestId('menu-primary').locator('[data-reorder-item]')).toHaveCount(2);
        await expect(all.getByTestId('nav-dashboard')).toHaveAttribute('aria-current', 'page');
        await expect(all.locator('summary').filter({ hasText: 'Every day' })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: path.join(SHOTS, `menu-open-${width}-${theme}.png`) });

        await openTool(page, 'Transactions');
        await expect(page.getByRole('heading', { name: 'Journal Entries', exact: true })).toBeVisible({ timeout: 15_000 });
        await page.evaluate(async () => {
          const { useUIStore } = await import('/src/stores/useUIStore.ts');
          useUIStore.getState().setSidebarOpen(false);
        });
        const pro = page.getByLabel('Pro mode', { exact: true });
        await expect(pro).toBeVisible();
        await expect(pro).not.toBeChecked();
        await pro.check();
        await expect(pro).toBeChecked();
        expect(await page.evaluate(async () => {
          const { useUIStore } = await import('/src/stores/useUIStore.ts');
          return useUIStore.getState().isProMode;
        })).toBe(true);
        await page.screenshot({ path: path.join(SHOTS, `transactions-${width}-${theme}.png`) });
        await pro.uncheck();
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      });
    }
  }
});
