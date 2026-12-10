import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { screenBudgets, type ScreenBudget } from '../scripts/screen-speed.mjs';

declare global {
  interface Window {
    __f6SlowScreenMs?: Promise<number>;
  }
}

const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
const SCREENS: ScreenBudget[] = screenBudgets(budgets);
// Hard regression multiplier over perf/budgets.json firstRenderMs (catches runaway O(N^2) / synchronous stalls while tolerating shared CI CPU jitter)
const HARD_CEILING_MULTIPLIER = process.env.CI ? 5 : 3;

async function prepareContextPage(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
}

test('F-6: slow-screen finder measures first-render timing across all 20 registered screens and enforces ceiling', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  expect(SCREENS.length).toBe(20);

  // Warm all lazy chunks in the same browser context so measured fresh pages reuse its cache.
  const warmContext = await browser.newContext();
  const warmPage = await warmContext.newPage();
  await prepareContextPage(warmPage);
  for (const screen of SCREENS) {
    await warmPage.goto(`/#${screen.tab}`);
    const heading = screen.heading
      ? warmPage.getByRole('heading', { level: 1, name: screen.heading, exact: true })
      : warmPage.locator('#main-content').getByRole('heading', { level: 1 }).first();
    await expect(heading).toBeVisible({ timeout: 30_000 });
  }
  // Keep the context open so its HTTP/code caches warmed above are shared by the measured pages.
  // Each measurement still gets a fresh page and a fresh app instance.
  await warmPage.close();

  const results: Array<{
    name: string;
    tab: string;
    budgetMs: number;
    ceilingMs: number;
    measuredMs: number;
  }> = [];

  for (const screen of SCREENS) {
    const page = await warmContext.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await prepareContextPage(page);

    await page.addInitScript((expectedHeading: string | null) => {
      window.__f6SlowScreenMs = new Promise<number>((resolve) => {
        const matches = () => {
          const scope = expectedHeading ? document : document.getElementById('main-content');
          if (!scope) return false;
          for (const h of scope.querySelectorAll('h1')) {
            if (!expectedHeading || (h.textContent || '').trim() === expectedHeading) {
              const r = h.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return true;
            }
          }
          return false;
        };
        const finish = () => requestAnimationFrame(() => resolve(Math.round(performance.now())));
        if (matches()) {
          finish();
          return;
        }
        const observer = new MutationObserver(() => {
          if (matches()) {
            observer.disconnect();
            finish();
          }
        });
        observer.observe(document, { childList: true, subtree: true, attributes: true });
      });
    }, screen.heading);

    await page.goto(`/#${screen.tab}`);
    const heading = screen.heading
      ? page.getByRole('heading', { level: 1, name: screen.heading, exact: true })
      : page.locator('#main-content').getByRole('heading', { level: 1 }).first();
    await expect(heading).toBeVisible({ timeout: 30_000 });
    const measuredMs = await page.evaluate(() => window.__f6SlowScreenMs!);
    expect(pageErrors, `${screen.name} page errors`).toEqual([]);
    await page.close();

    results.push({
      name: screen.name,
      tab: screen.tab,
      budgetMs: screen.budgetMs,
      ceilingMs: screen.budgetMs * HARD_CEILING_MULTIPLIER,
      measuredMs,
    });
  }
  await warmContext.close();

  const ranked = [...results].sort((a, b) => b.measuredMs - a.measuredMs);
  await testInfo.attach('slow-screen-finder-report.json', {
    body: JSON.stringify({ multiplier: HARD_CEILING_MULTIPLIER, ranked }, null, 2),
    contentType: 'application/json',
  });

  const regressions = ranked.filter((r) => r.measuredMs > r.ceilingMs);
  expect(
    regressions,
    `Screens exceeding ${HARD_CEILING_MULTIPLIER}x firstRenderMs ceiling: ${JSON.stringify(regressions)}`,
  ).toEqual([]);
});
