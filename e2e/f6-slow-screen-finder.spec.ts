import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { screenBudgets, type ScreenBudget } from '../scripts/screen-speed.mjs';

const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
const SCREENS: ScreenBudget[] = screenBudgets(budgets);
// Hard regression multiplier over perf/budgets.json firstRenderMs (catches runaway O(N^2) / synchronous stalls while tolerating shared CI CPU jitter)
const HARD_CEILING_MULTIPLIER = process.env.CI ? 5 : 3;
// Shared CI runners schedule other jobs on the same CPU: one navigation can stall for seconds even when the
// screen changed nothing. Measure each screen warm three times and gate on the best sample. A real regression
// raises every sample, while a transient host pause only raises one. All samples stay in the report.
const SAMPLES_PER_SCREEN = 3;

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
  const pageErrors: string[] = [];
  warmPage.on('pageerror', (err) => pageErrors.push(err.message));
  const results: Array<{
    name: string;
    tab: string;
    budgetMs: number;
    ceilingMs: number;
    measuredMs: number;
    samplesMs: number[];
  }> = [];

  for (const screen of SCREENS) {
    // Reset to a different, already-warmed screen so this measures the target screen's render,
    // not cold Vite startup or network/chunk compilation.
    const resetScreen = SCREENS.find(candidate => candidate.tab !== screen.tab)!;
    const samplesMs: number[] = [];
    for (let sample = 0; sample < SAMPLES_PER_SCREEN; sample++) {
      await warmPage.evaluate(tab => { window.location.hash = `#${tab}`; }, resetScreen.tab);
      const resetHeading = resetScreen.heading
        ? warmPage.getByRole('heading', { level: 1, name: resetScreen.heading, exact: true })
        : warmPage.locator('#main-content').getByRole('heading', { level: 1 }).first();
      await expect(resetHeading).toBeVisible({ timeout: 30_000 });

      const measured = await warmPage.evaluate(({ tab, expectedHeading }) => new Promise<number>((resolve) => {
        const matches = () => {
          const scope = expectedHeading ? document : document.getElementById('main-content');
          if (!scope) return false;
          for (const h of scope.querySelectorAll('h1')) {
            if (!expectedHeading || (h.textContent || '').trim() === expectedHeading) {
              const rect = h.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) return true;
            }
          }
          return false;
        };
        const startedAt = performance.now();
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          observer.disconnect();
          requestAnimationFrame(() => resolve(Math.round(performance.now() - startedAt)));
        };
        const observer = new MutationObserver(() => { if (matches()) finish(); });
        observer.observe(document, { childList: true, subtree: true, attributes: true });
        window.location.hash = `#${tab}`;
        if (matches()) finish();
      }), { tab: screen.tab, expectedHeading: screen.heading });
      samplesMs.push(measured);

      const heading = screen.heading
        ? warmPage.getByRole('heading', { level: 1, name: screen.heading, exact: true })
        : warmPage.locator('#main-content').getByRole('heading', { level: 1 }).first();
      await expect(heading).toBeVisible({ timeout: 30_000 });
    }
    expect(pageErrors, `${screen.name} page errors`).toEqual([]);
    const measuredMs = Math.min(...samplesMs);

    results.push({
      name: screen.name,
      tab: screen.tab,
      budgetMs: screen.budgetMs,
      ceilingMs: screen.budgetMs * HARD_CEILING_MULTIPLIER,
      measuredMs,
      samplesMs,
    });
  }
  await warmContext.close();

  const ranked = [...results].sort((a, b) => b.measuredMs - a.measuredMs);
  await testInfo.attach('slow-screen-finder-report.json', {
    body: JSON.stringify({ multiplier: HARD_CEILING_MULTIPLIER, samplesPerScreen: SAMPLES_PER_SCREEN, ranked }, null, 2),
    contentType: 'application/json',
  });

  const regressions = ranked.filter((r) => r.measuredMs > r.ceilingMs);
  expect(
    regressions,
    `Screens exceeding ${HARD_CEILING_MULTIPLIER}x firstRenderMs ceiling (best of ${SAMPLES_PER_SCREEN} warm renders): ${JSON.stringify(regressions)}`,
  ).toEqual([]);
});
