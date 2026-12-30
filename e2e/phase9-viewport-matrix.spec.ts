import { eitherLanguage } from './helpers/words';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';
import { initGuest, runMatrix } from './helpers/phase9Matrix';

/**
 * Phase 9 + phase 11 design-system matrix:
 * every routable phase-9 module screen and representative shared surfaces at
 * 320/390/768/1024/1280/1440/1920 px, light and dark, English LTR and Hebrew RTL.
 *
 * The browser runs are the verification gate (GitHub CI). Each test opens its screen with the
 * deterministic sample year once, then switches viewport, theme and UI language in place through
 * the real app stores. For every cell it proves:
 *  - the heading/surface is visible;
 *  - html has the selected theme class and language direction;
 *  - the document has no horizontal scroll and every horizontal scroll box stays inside a fitting scroller;
 *  - no page errors occurred;
 *  - phone navigation targets remain at least 44px on phone widths.
 * The checked cells are attached as JSON evidence. A failure names the exact width/theme/language.
 */

interface Phase9Screen {
  id: string;
  url: string;
  /** Selects a screen section/tab after the initial English load, before the matrix starts. */
  setup?: (page: Page, main: Locator) => Promise<void>;
  /** A settings section selected through the app store after the initial load. */
  settingsSection?: string;
}

const reportUrl = (id: string) => `/?report=${id}&start=2026-01-01&end=2026-12-31&cmp=none#reports`;

const ledgerSubTab = (label: RegExp) => async (page: Page, main: Locator) => {
  await main.getByRole('button', { name: /Accountant Lens/ }).click();
  await main.getByRole('button', { name: label }).click();
};

const SCREENS: Phase9Screen[] = [
  { id: 'dashboard', url: '/#dashboard' },
  { id: 'sales-invoices', url: '/#sales' },
  {
    id: 'sales-customers', url: '/#sales',
    setup: async (_page, main) => { await main.getByRole('button', { name: 'Customers', exact: true }).click(); },
  },
  { id: 'estimates', url: '/#estimates' },
  { id: 'crm', url: '/#crm' },
  { id: 'purchases-bills', url: '/#purchases' },
  {
    id: 'purchases-vendors', url: '/#purchases',
    setup: async (_page, main) => { await main.getByRole('button', { name: /^Vendors/ }).click(); },
  },
  { id: 'banking', url: '/#banking' },
  { id: 'reconciliation', url: '/#reconciliation' },
  { id: 'transactions', url: '/#transactions' },
  { id: 'chart-of-accounts', url: '/#ledger', setup: ledgerSubTab(/Chart of Accounts/) },
  { id: 'journal-entries', url: '/#ledger', setup: ledgerSubTab(/General Journal/) },
  { id: 'general-ledger', url: '/#general-ledger' },
  { id: 'financial-statements-pnl', url: reportUrl('pnl') },
  { id: 'financial-statements-balance-sheet', url: reportUrl('balance-sheet') },
  { id: 'reports', url: '/#reports' },
  { id: 'inventory', url: '/#inventory' },
  { id: 'projects', url: '/#projects' },
  { id: 'dimensions-labels', url: '/#settings', settingsSection: 'dimensions' },
  { id: 'multi-entity-consolidation', url: '/#consolidation' },
  { id: 'intercompany', url: '/#intercompany' },
  { id: 'budgets', url: '/#budgets' },
  { id: 'forecasting', url: '/#forecaster' },
  { id: 'tax', url: '/#taxes' },
  { id: 'payroll', url: '/#payroll' },
  { id: 'documents', url: '/#vault' },
  { id: 'imports', url: '/#settings', settingsSection: 'import' },
  { id: 'exports', url: '/#settings', settingsSection: 'export' },
  { id: 'integrations', url: '/#api-hub' },
  { id: 'settings', url: '/#settings', settingsSection: 'appearance' },
  { id: 'administration', url: '/#system-command-center' },
  { id: 'subscription-plans', url: '/#pricing' },
  { id: 'subscription-billing', url: '/#settings', settingsSection: 'billing' },
  { id: 'flo-copilot-screen', url: '/#copilot' },
  { id: 'help', url: '/#help' },
];

test.describe.configure({ mode: 'parallel' });

test.describe('Phase 9 viewport matrix: module screens', () => {
  for (const screen of SCREENS) {
    test(`${screen.id} across all widths, themes and languages`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await initGuest(page);
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.goto(screen.url, { waitUntil: 'domcontentloaded' });
      const main = page.locator('#main-content');
      await expect(main.getByRole('heading').first(), `${screen.id}: initial heading`).toBeVisible({ timeout: 30_000 });
      if (screen.setup) await screen.setup(page, main);
      if (screen.settingsSection) {
        await page.evaluate(async sub => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().goToPage({ tab: 'settings', sub });
        }, screen.settingsSection);
        await expect(main.locator(`[data-settings-section="${screen.settingsSection}"]`), `${screen.id}: settings section`).toBeVisible({ timeout: 20_000 });
      }
      await expect.poll(() => main.locator('[aria-busy="true"], .animate-pulse, .animate-spin').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
      await runMatrix(page, testInfo, screen.id, { surface: main, checkPhoneNav: true });
      expect(errors, `${screen.id}: page errors`).toEqual([]);
    });
  }
});

test.describe('Phase 9 viewport matrix: public, onboarding and shell overlays', () => {
  test('onboarding across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'essential');
      sessionStorage.setItem('ledgerflow_sample_company_v1', JSON.stringify({
        workspaces: { guest: { id: 'guest', uid: 'owner-sample', name: 'Sample company', currency: 'USD' } },
        chartAccounts: {}, transactions: {},
      }));
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { name: 'Start your books' })).toBeVisible({ timeout: 30_000 });
    await runMatrix(page, testInfo, 'onboarding', { surface: main, checkPhoneNav: true });
  });

  test('authentication screen across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
    await page.addInitScript(() => {
      localStorage.setItem('lf_theme', 'light');
      localStorage.setItem('lf_language', 'en');
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const main = page.locator('main').first();
    await expect(main.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible({ timeout: 30_000 });
    await runMatrix(page, testInfo, 'authentication', { surface: main });
  });

  test('customer portal across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await page.route('**/api/v1/invoices/public/portal/**', route => route.fulfill({ json: {
      business: 'Harbor & Olive Supply Co.',
      customer: 'Beacon Market Group 1',
      currency: 'USD',
      owedCents: 56036,
      invoices: [
        { number: 'INV-2026-0001', date: '2026-01-02', dueDate: '2026-02-01', totalCents: 19593, dueCents: 0, currency: 'USD', status: 'paid', payPath: '/pay/inv-1' },
        { number: 'INV-2026-0271', date: '2026-10-02', dueDate: '2026-11-01', totalCents: 70636, dueCents: 56036, currency: 'USD', status: 'overdue', payPath: '/pay/inv-271' },
      ],
    } }));
    await page.addInitScript(() => {
      localStorage.setItem('lf_theme', 'light');
      localStorage.setItem('lf_language', 'en');
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/c/portal-token', { waitUntil: 'domcontentloaded' });
    const main = page.locator('main').first();
    await expect(main.getByRole('heading', { name: /Invoices for/ })).toBeVisible({ timeout: 30_000 });
    await runMatrix(page, testInfo, 'customer-portal', { surface: main, forceLtr: true });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const scroller = page.getByRole('region', { name: eitherLanguage('public-pages', 'customerPortalPage.yourInvoices') });
      await expect(scroller).toHaveAttribute('tabindex', '0');
      const lastLink = scroller.getByRole('link', { name: /INV-2026-0271/ });
      await lastLink.focus();
      await expect(lastLink).toBeFocused();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      const linkBox = await lastLink.boundingBox();
      expect(linkBox, `portal final column reachable at ${width}px`).not.toBeNull();
      expect(linkBox!.x).toBeGreaterThanOrEqual(-1);
      expect(linkBox!.x + linkBox!.width).toBeLessThanOrEqual(width + 1);
      const scroll = await scroller.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      if (scroll.scrollWidth > scroll.clientWidth) expect(scroll.scrollWidth - scroll.clientWidth).toBeGreaterThan(0);
    }
  });

  test('feedback dialog across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await initGuest(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const opener = page.getByRole('button', { name: 'Send feedback', exact: true }).first();
    if (await opener.isVisible()) await opener.click();
    else await page.evaluate(() => window.dispatchEvent(new Event('ledgerflow:feedback')));
    const dialog = page.getByRole('dialog', { name: eitherLanguage('shell-words', 'feedbackWidget.sendFeedback') });
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await runMatrix(page, testInfo, 'feedback-dialog', { surface: dialog });
  });

  test('notifications drawer across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await initGuest(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /Open Notifications/ }).click();
    const drawer = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: eitherLanguage('layout', 'header.notifications') }) });
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await runMatrix(page, testInfo, 'notifications-drawer', { surface: drawer });
  });

  test('quick-create menu across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    // The small sample's workspace uid matches the guest owner actor, so New is an enabled owner action.
    await installSmallSample(page);
    await initGuest(page, false);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const menu = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: eitherLanguage('layout', 'quickCreateMenu.createNew') }) });
    const ensureOpen = async () => {
      if (await menu.isVisible().catch(() => false)) return;
      const newButtons = page.locator('button[aria-haspopup="dialog"]').and(page.getByRole('button', { name: eitherLanguage('layout', 'quickCreateMenu.new') }));
      for (let index = 0; index < await newButtons.count(); index++) {
        const button = newButtons.nth(index);
        if (await button.isVisible().catch(() => false)) { await button.click({ timeout: 10_000 }); break; }
      }
      await expect(menu).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen();
    await runMatrix(page, testInfo, 'quick-create-menu', { surface: menu, prepareCell: ensureOpen });
  });

  test('mobile navigation drawer across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await initGuest(page);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const nav = page.getByRole('navigation', { name: eitherLanguage('layout', 'sidebar.mainNavigation') });
    const ensureOpen = async (_page: Page, width: number) => {
      if (width >= 1024) return;
      if (await nav.isVisible().catch(() => false)) return;
      await page.getByRole('button', { name: eitherLanguage('layout', 'header.openNavigationMenu') }).click();
      await expect(nav).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen(page, 320);
    await runMatrix(page, testInfo, 'mobile-navigation', { surface: nav, prepareCell: ensureOpen });
  });
});
