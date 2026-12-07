import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { screenBudgets, type ScreenBudget } from '../scripts/screen-speed.mjs';
import { scrollBoxProblems } from './helpers/phoneGeometry';

const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
const SCREENS: ScreenBudget[] = screenBudgets(budgets);

test.describe('F-4: 20 main screens at 390px phone viewport', () => {
  test('all 20 canonical screens render at 390x844 with zero horizontal page scroll, 44px phone nav targets, and attached screenshots', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    });

    expect(SCREENS.length).toBe(20);

    for (const screen of SCREENS) {
      await page.goto(`/#${screen.tab}`);
      const main = page.locator('#main-content');
      const heading = screen.heading
        ? page.getByRole('heading', { level: 1, name: screen.heading, exact: true })
        : main.getByRole('heading', { level: 1 }).first();
      await expect(heading, `${screen.name} (/#${screen.tab}) heading visible at 390px`).toBeVisible({ timeout: 30_000 });

      // 1. Zero horizontal page overflow
      await expect
        .poll(
          () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          `${screen.name} (/#${screen.tab}) must not cause horizontal page scroll at 390px`,
        )
        .toBeLessThanOrEqual(1);

      // 2. Every horizontal scroll box inside #main-content stays bounded inside a fitting scroller
      const boxIssues = await scrollBoxProblems(main);
      expect(boxIssues, `${screen.name} (/#${screen.tab}) unbounded scroll boxes`).toEqual([]);

      // 3. Phone bottom-navigation buttons remain reachable >= 44x44 px touch targets
      const phoneNavTargets = await page.getByRole('navigation', { name: 'Phone navigation' }).evaluate((nav) => {
        const undersized: string[] = [];
        for (const btn of nav.querySelectorAll<HTMLElement>('button')) {
          const rect = btn.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const label = btn.getAttribute('aria-label') || btn.textContent?.trim() || 'button';
          if (rect.width < 43.5 || rect.height < 43.5) {
            undersized.push(`${label}: ${Math.round(rect.width)}x${Math.round(rect.height)}`);
          }
        }
        return undersized;
      });
      expect(phoneNavTargets, `${screen.name} phone nav 44px targets`).toEqual([]);

      // 4. Attach 390px visual proof screenshot for CI artifact review
      const png = await page.screenshot({ fullPage: false });
      await testInfo.attach(`phone-390-${screen.tab}.png`, {
        body: png,
        contentType: 'image/png',
      });
    }

    expect(errors).toEqual([]);
  });
});
