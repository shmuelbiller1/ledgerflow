import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from './support/a11yGate';

/**
 * D-72: dark-mode text contrast on every screen, not only the 20 main ones that e2e/contrast.spec.ts
 * checks one by one. The list comes from the app's own registry (every route tab, every report and every
 * Settings section), so a new screen is checked as soon as it is added. axe's color-contrast rule runs on
 * the screen's content (#main-content; the frame around it is covered by contrast.spec.ts).
 *
 * Every screen is at 0 (4 Dec, AI #5: 91 unreadable elements fixed on 20 screens to get there), so any
 * text below the minimum fails; the log line names the element and its two colours.
 *
 * Screens are visited in one page per group (switching screens the way the app does, not reloading), so
 * some 200 screens fit in a few minutes; the groups spread over the browser shards.
 */
type Screen = { key: string; tab: string; sub?: string };

/** Already checked one by one in e2e/contrast.spec.ts (dark), or not a screen a signed-in guest opens. */
const ELSEWHERE = new Set([
  'tab:dashboard', 'tab:transactions', 'tab:sales', 'tab:purchases', 'tab:reports', 'tab:settings',
  'tab:banking', 'tab:reconciliation', 'tab:taxes', 'tab:inbox', 'tab:estimates', 'tab:payments', 'tab:purchase-orders',
  'tab:ledger', 'tab:register', 'tab:inventory', 'tab:assets', 'tab:projects', 'tab:budgets', 'tab:tasks', 'tab:help',
  'report:balance-sheet', 'report:trial-balance',
  'tab:accept-invite', // the invitation landing page, reached from an e-mail link with a token
]);

const GROUPS = [
  { name: 'route tabs', kind: 'tab', part: 0, of: 1 },
  { name: 'settings sections', kind: 'settings', part: 0, of: 1 },
  ...[0, 1, 2, 3].map(part => ({ name: `reports ${part + 1}/4`, kind: 'report', part, of: 4 })),
] as const;

async function screensOf(page: Page, kind: string): Promise<Screen[]> {
  const all = await page.evaluate(async () => {
    const modulePath = '/src/config/registry.tsx';
    const registry = await import(/* @vite-ignore */ modulePath) as typeof import('../src/config/registry');
    const reportIds = new Set(registry.REPORT_TABS_REGISTRY.map(entry => entry.id));
    return {
      // route screens that are not reports opened by URL (those are checked inside Reports)
      tab: registry.SCREEN_TABS_REGISTRY.filter(entry => !reportIds.has(entry.id) || registry.APP_TABS.some(tab => tab.id === entry.id)).map(entry => entry.id),
      report: registry.REPORT_TABS_REGISTRY.map(entry => entry.id),
      settings: registry.SETTINGS_TABS_REGISTRY.map(entry => entry.id),
    };
  });
  const screens: Screen[] = kind === 'tab' ? all.tab.map(id => ({ key: `tab:${id}`, tab: id }))
    : kind === 'report' ? all.report.map(id => ({ key: `report:${id}`, tab: 'reports', sub: id }))
      : all.settings.map(id => ({ key: `settings:${id}`, tab: 'settings', sub: id }));
  return [...new Map(screens.map(screen => [screen.key, screen])).values()].filter(screen => !ELSEWHERE.has(screen.key));
}

async function open(page: Page, screen: Screen) {
  await page.evaluate(async ({ tab, sub }) => {
    const modulePath = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ modulePath) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().goToPage({ tab, sub });
  }, { tab: screen.tab, sub: screen.sub });
  const main = page.locator('#main-content');
  await expect(main.getByRole('heading').first()).toBeVisible({ timeout: 20_000 });
  // lazy screens show a loading state first: measure the screen, not its placeholder
  await expect.poll(() => main.locator('[aria-busy="true"], .animate-pulse, .animate-spin').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
  await settleAnimations(page, 600);
}

test.describe('D-72: dark-mode contrast on every screen', () => {
  test.use({ colorScheme: 'dark' });

  for (const group of GROUPS) {
    test(`dark, every screen: ${group.name}`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(() => {
        localStorage.setItem('isGuest', 'true');
        localStorage.setItem('has_seen_onboarding', 'true');
        localStorage.setItem('ledgerflow-cookie-consent', 'essential');
        localStorage.setItem('lf_theme', 'dark');
      });
      await page.goto('/');
      await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
      const all = await screensOf(page, group.kind);
      const size = Math.ceil(all.length / group.of);
      const screens = all.slice(group.part * size, (group.part + 1) * size);
      expect(screens.length, `${group.name}: screens found in the registry`).toBeGreaterThan(group.kind === 'report' ? 20 : 10);

      for (const screen of screens) {
        await test.step(screen.key, async () => {
          await open(page, screen);
          const results = await new AxeBuilder({ page }).include('#main-content').withRules(['color-contrast']).analyze();
          const failing = results.violations.reduce((n, v) => n + v.nodes.length, 0);
          console.log(`[contrast-every-screen] ${screen.key} ${failing}`);
          if (failing > 0) console.log(JSON.stringify(results.violations.flatMap(v => v.nodes.map(n => ({ target: n.target, summary: n.failureSummary?.split('\n')[1] })))));
          expect.soft(failing, `dark ${screen.key}: text below the contrast minimum`).toBe(0);
        });
      }
    });
  }
});
