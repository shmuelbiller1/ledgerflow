import { test, expect, type CDPSession, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { screenBudgets, type ScreenBudget } from '../scripts/screen-speed.mjs';

const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
const SCREENS: ScreenBudget[] = screenBudgets(budgets);

async function sampleHeapAndDom(cdp: CDPSession): Promise<{ heapBytes: number; nodes: number; listeners: number }> {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const byName = new Map(metrics.map((m) => [m.name, m.value]));
  return {
    heapBytes: byName.get('JSHeapUsedSize') ?? 0,
    nodes: byName.get('Nodes') ?? 0,
    listeners: byName.get('JSEventListeners') ?? 0,
  };
}

async function prepareGuest(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
}

test.describe('Memory stability (F-12 & F-31)', () => {
  test('F-12: navigating 50 screens keeps JS heap and listener counts bounded after GC', async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await prepareGuest(page);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');

    // Warm all 20 lazy chunks once so steady-state heap delta reflects retention, not initial module evaluation
    for (const s of SCREENS) {
      await page.goto(`/#${s.tab}`);
      const h = s.heading
        ? page.getByRole('heading', { level: 1, name: s.heading, exact: true })
        : page.locator('#main-content').getByRole('heading', { level: 1 }).first();
      await expect(h).toBeVisible({ timeout: 30_000 });
    }

    await page.goto('/#dashboard');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible();
    const baseline = await sampleHeapAndDom(cdp);

    // Navigate 50 screens sequentially via hash routing (SPA lifecycle, no full-page reload reset)
    for (let i = 0; i < 50; i++) {
      const target = SCREENS[i % SCREENS.length];
      await page.evaluate((tab) => {
        window.location.hash = `#${tab}`;
      }, target.tab);
      const h = target.heading
        ? page.getByRole('heading', { level: 1, name: target.heading, exact: true })
        : page.locator('#main-content').getByRole('heading', { level: 1 }).first();
      await expect(h).toBeVisible({ timeout: 30_000 });
    }

    await page.evaluate(() => {
      window.location.hash = '#dashboard';
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible();
    const after50 = await sampleHeapAndDom(cdp);

    const heapDeltaMb = (after50.heapBytes - baseline.heapBytes) / (1024 * 1024);
    console.log(
      `[F-12] baseline=${(baseline.heapBytes / 1048576).toFixed(1)}MB after50=${(after50.heapBytes / 1048576).toFixed(1)}MB delta=${heapDeltaMb.toFixed(1)}MB listeners=${baseline.listeners}->${after50.listeners} nodes=${baseline.nodes}->${after50.nodes}`,
    );

    expect(pageErrors).toEqual([]);
    expect(heapDeltaMb).toBeLessThanOrEqual(45);
    expect(after50.listeners - baseline.listeners).toBeLessThanOrEqual(250);
  });

  test('F-31: long Dashboard session with 40 periodic refresh & visibility cycles keeps heap bounded', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await prepareGuest(page);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');

    await page.goto('/#dashboard');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible({ timeout: 30_000 });
    const baseline = await sampleHeapAndDom(cdp);

    // Simulate a long open Dashboard session: 40 periodic focus, visibility, and online heartbeat cycles
    await page.evaluate(async () => {
      for (let i = 0; i < 40; i++) {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
        await new Promise((r) => setTimeout(r, 25));
      }
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible();
    const afterSession = await sampleHeapAndDom(cdp);
    const heapDeltaMb = (afterSession.heapBytes - baseline.heapBytes) / (1024 * 1024);

    console.log(
      `[F-31] dashboard baseline=${(baseline.heapBytes / 1048576).toFixed(1)}MB after40Cycles=${(afterSession.heapBytes / 1048576).toFixed(1)}MB delta=${heapDeltaMb.toFixed(1)}MB listeners=${baseline.listeners}->${afterSession.listeners}`,
    );

    expect(pageErrors).toEqual([]);
    expect(heapDeltaMb).toBeLessThanOrEqual(20);
    expect(afterSession.listeners - baseline.listeners).toBeLessThanOrEqual(80);
  });
});
