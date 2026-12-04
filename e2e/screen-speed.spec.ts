import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
// plain Node helper shared with the unit test (src/tests/d60-screen-speed.test.ts); typed by screen-speed.d.mts
import { screenBudgets, screenSpeedReport, type ScreenBudget } from '../scripts/screen-speed.mjs';

/**
 * D-60: page load for the 20 main screens in perf/budgets.json. Each screen is opened once so the dev
 * server has compiled it, then loaded fresh and timed from the start of navigation to its level-1 heading.
 * The number is printed and attached to the run; a screen over its budget prints a GitHub warning and the
 * test still passes (the item asks for a warning; the budgets are first guesses until CI has a history).
 * A screen that does not draw at all fails, as it would in any other spec.
 */
const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
const screens: ScreenBudget[] = screenBudgets(budgets);

test.describe('Screen speed (D-60)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
    });
  });

  for (const screen of screens) {
    test(`${screen.name}: /#${screen.tab} draws, timed against ${screen.budgetMs} ms`, async ({ page }, testInfo) => {
      const heading = () => screen.heading
        ? page.getByRole('heading', { level: 1, name: screen.heading, exact: true })
        : page.locator('#main-content').getByRole('heading', { level: 1 }).first();
      // warm-up: the dev server compiles the screen's code on its first request
      await page.goto(`/#${screen.tab}`);
      await expect(heading()).toBeVisible({ timeout: 30_000 });
      await page.goto('about:blank');
      await page.goto(`/#${screen.tab}`);
      await expect(heading()).toBeVisible({ timeout: 30_000 });
      // performance.now() counts from the start of this navigation
      const measuredMs = await page.evaluate(() => performance.now());
      const { lines, warnings } = screenSpeedReport([{ name: screen.name, tab: screen.tab, budgetMs: screen.budgetMs, measuredMs }]);
      for (const line of [...lines, ...warnings]) console.log(line);
      await testInfo.attach(`screen-speed-${screen.name}.json`, {
        body: JSON.stringify({ screen: screen.name, tab: screen.tab, budgetMs: screen.budgetMs, measuredMs: Math.round(measuredMs) }),
        contentType: 'application/json',
      });
      expect(measuredMs).toBeGreaterThan(0);
    });
  }
});
