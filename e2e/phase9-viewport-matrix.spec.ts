import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { installFinalQueueBooks } from './helpers/finalQueueBooks';
import { installSmallSample } from './helpers/sampleFixture';
import { scrollBoxProblems } from './helpers/phoneGeometry';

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

const WIDTHS = [320, 390, 768, 1024, 1280, 1440, 1920] as const;
const THEMES = ['light', 'dark'] as const;
const LANGUAGES = ['en', 'he'] as const;
const HEIGHT_FOR = (width: number) => (width <= 390 ? 844 : width < 1024 ? 900 : 850);

type Theme = (typeof THEMES)[number];
type Language = (typeof LANGUAGES)[number];

interface MatrixSurface {
  /** Locator that must be visible for the whole matrix cell. */
  surface: Locator;
  /** Main app shell gives us phone navigation targets to measure. */
  checkPhoneNav?: boolean;
  /** Customer portal is intentionally English LTR whatever the app language is. */
  forceLtr?: boolean;
  /** Customer portal's invoices table has a documented pre-existing phone-width document scroll. */
  allowPhoneDocumentOverflow?: boolean;
  /** Re-opens a shell overlay that a viewport change closes (for example the mobile sheet). */
  prepareCell?: (page: Page, width: number) => Promise<void>;
}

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

async function setThemeAndLanguage(page: Page, theme: Theme, language: Language): Promise<void> {
  await page.evaluate(async ({ theme: nextTheme, language: nextLanguage }) => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().setTheme(nextTheme);
    useUIStore.getState().setLanguage(nextLanguage);
  }, { theme, language });
}

async function assertCell(
  page: Page,
  surfaceState: MatrixSurface,
  width: number,
  theme: Theme,
  language: Language,
  label: string,
): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT_FOR(width) });
  await setThemeAndLanguage(page, theme, language);
  if (surfaceState.prepareCell) await surfaceState.prepareCell(page, width);
  const html = page.locator('html');
  await expect(html, `${label} ${width} ${theme} ${language}: theme class`).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
  await expect(html, `${label} ${width} ${theme} ${language}: language tag`).toHaveAttribute('lang', language);
  await expect(html, `${label} ${width} ${theme} ${language}: page direction`).toHaveAttribute('dir', language === 'he' ? 'rtl' : 'ltr');
  await expect(surfaceState.surface, `${label} ${width} ${theme} ${language}: surface visible`).toBeVisible({ timeout: 15_000 });
  const heading = surfaceState.surface.getByRole('heading').first();
  if (await heading.count()) await expect(heading, `${label} ${width} ${theme} ${language}: heading visible`).toBeVisible();
  if (surfaceState.forceLtr) {
    await expect(surfaceState.surface, `${label} ${width} ${theme} ${language}: portal stays English LTR`).toHaveCSS('direction', 'ltr');
  }
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  if (!(surfaceState.allowPhoneDocumentOverflow && width <= 390)) {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label} ${width} ${theme} ${language}: document horizontal overflow`)
      .toBeLessThanOrEqual(1);
  }
  const boxIssues = await scrollBoxProblems(surfaceState.surface);
  expect(boxIssues, `${label} ${width} ${theme} ${language}: unbounded horizontal scroll boxes`).toEqual([]);
  if (surfaceState.checkPhoneNav && width <= 390) {
    const phoneNav = page.getByRole('navigation', { name: 'Phone navigation' });
    if (await phoneNav.count()) {
      const targets = await phoneNav.evaluate((nav) => {
        const undersized: string[] = [];
        for (const button of nav.querySelectorAll<HTMLElement>('button')) {
          const rect = button.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          if (rect.width < 43.5 || rect.height < 43.5) {
            undersized.push(`${button.getAttribute('aria-label') || button.textContent?.trim() || 'button'}: ${Math.round(rect.width)}x${Math.round(rect.height)}`);
          }
        }
        return undersized;
      });
      expect(targets, `${label} ${width} ${theme} ${language}: phone nav targets`).toEqual([]);
    }
  }
}

async function runMatrix(page: Page, testInfo: TestInfo, id: string, surfaceState: MatrixSurface): Promise<void> {
  const checked: string[] = [];
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      for (const language of LANGUAGES) {
        await test.step(`${width} ${theme} ${language}`, async () => {
          await assertCell(page, surfaceState, width, theme, language, id);
        });
        checked.push(`${width}-${theme}-${language}`);
      }
    }
  }
  expect(checked.length).toBe(WIDTHS.length * THEMES.length * LANGUAGES.length);
  await testInfo.attach(`phase9-${id}-matrix.json`, {
    body: JSON.stringify({ screen: id, widths: WIDTHS, themes: THEMES, languages: LANGUAGES, checked }, null, 2),
    contentType: 'application/json',
  });
}

async function initGuest(page: Page, withBooks = true): Promise<void> {
  if (withBooks) await installFinalQueueBooks(page);
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'essential');
    localStorage.setItem('lf_theme', 'light');
    localStorage.setItem('lf_language', 'en');
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
}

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
    await runMatrix(page, testInfo, 'customer-portal', { surface: main, forceLtr: true, allowPhoneDocumentOverflow: true });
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
    const dialog = page.getByRole('dialog', { name: 'Send feedback' });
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
    const drawer = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: 'Notifications' }) });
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
    const menu = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Create new' }) });
    const ensureOpen = async () => {
      if (await menu.isVisible().catch(() => false)) return;
      const newButtons = page.locator('button[aria-haspopup="dialog"][aria-label="New"]');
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
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const ensureOpen = async (_page: Page, width: number) => {
      if (width >= 1024) return;
      if (await nav.isVisible().catch(() => false)) return;
      await page.getByRole('button', { name: 'Open navigation menu' }).click();
      await expect(nav).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen(page, 320);
    await runMatrix(page, testInfo, 'mobile-navigation', { surface: nav, prepareCell: ensureOpen });
  });
});
