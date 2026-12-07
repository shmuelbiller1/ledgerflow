import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from './support/a11yGate';

/**
 * F-20: Extends dark-mode contrast verification beyond the 11 screens in e2e/contrast.spec.ts
 * across the remaining 11 canonical LedgerFlow screens from perf/budgets.json.
 */
const DARK_MODE_SCREENS = [
  { tab: 'month-end-close', heading: 'Month-End Close' },
  { tab: 'general-ledger', heading: 'General Ledger' },
  { tab: 'statement', heading: 'Account Statement' },
  { tab: 'payments', heading: 'Payments Register' },
  { tab: 'estimates', heading: 'Estimates & Quotes' },
  { tab: 'credit-notes', heading: 'Credit Notes & Vendor Credits' },
  { tab: 'purchase-orders', heading: 'Purchase orders' },
  { tab: 'inventory', heading: 'Inventory' },
  { tab: 'projects', heading: 'Project & Initiative Tracking' },
  { tab: 'budgets', heading: 'Budget Protocol' },
  { tab: 'assets', heading: 'Fixed Asset Register' },
] as const;

test.describe('F-20: Dark-mode screen contrast across extended workspace views', () => {
  test('all 11 extended workspace screens apply dark theme and pass axe color-contrast', async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
      localStorage.setItem('lf_theme', 'dark');
    });

    for (const screen of DARK_MODE_SCREENS) {
      await page.goto(`/#${screen.tab}`);
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await expect(page.getByRole('heading', { level: 1, name: screen.heading, exact: true })).toBeVisible({ timeout: 30_000 });
      await settleAnimations(page, 1500);

      const results = await new AxeBuilder({ page })
        .include('#main-content')
        .withRules(['color-contrast'])
        .analyze();

      const summary = results.violations.map((v) => ({
        screen: screen.tab,
        id: v.id,
        nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target, failureSummary: n.failureSummary })),
      }));
      expect(summary, `Dark-mode contrast violations on /#${screen.tab}`).toEqual([]);
    }

    expect(errors).toEqual([]);
  });
});
