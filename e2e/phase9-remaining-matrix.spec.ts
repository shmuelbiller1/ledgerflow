import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { APP_TABS, SETTINGS_TABS_REGISTRY } from '../src/config/registry';
import { installFinalQueueBooks } from './helpers/finalQueueBooks';
import { scrollBoxProblems } from './helpers/phoneGeometry';

/**
 * Phase 9 + phase 11 gap closure:
 * every registered APP_TABS route and every registered Settings section that the original
 * phase9-viewport-matrix.spec.ts did not cover, plus shell overlays (command palette, pinned pages,
 * workspace switcher), at 320/390/768/1024/1280/1440/1920 px, light and dark, English LTR and Hebrew RTL.
 *
 * The browser runs are the verification gate (GitHub CI). It uses the same cell contract as the
 * original matrix: heading/surface visible, theme + lang + dir applied, no page errors, no document
 * horizontal overflow, and no unbounded horizontal scroll boxes. Phone navigation targets stay 44px.
 */

const WIDTHS = [320, 390, 768, 1024, 1280, 1440, 1920] as const;
const THEMES = ['light', 'dark'] as const;
const LANGUAGES = ['en', 'he'] as const;
const HEIGHT_FOR = (width: number) => (width <= 390 ? 844 : width < 1024 ? 900 : 850);

type Theme = (typeof THEMES)[number];
type Language = (typeof LANGUAGES)[number];

interface MatrixSurface {
  surface: Locator;
  checkPhoneNav?: boolean;
  prepareCell?: (page: Page, width: number) => Promise<void>;
}

/** Routes already carried by phase9-viewport-matrix.spec.ts. Everything else in APP_TABS is added here. */
const COVERED_APP_TABS = new Set([
  'dashboard', 'sales', 'estimates', 'purchases', 'banking', 'reconciliation', 'transactions', 'ledger',
  'reports', 'inventory', 'projects', 'intercompany', 'budgets', 'forecaster', 'payroll', 'vault',
  'api-hub', 'settings', 'system-command-center', 'pricing', 'copilot', 'help',
]);

/** Settings sections already carried by phase9-viewport-matrix.spec.ts. */
const COVERED_SETTINGS = new Set(['dimensions', 'import', 'export', 'appearance', 'billing']);

const extraTabs = APP_TABS.filter(tab => !COVERED_APP_TABS.has(tab.id));
const extraSettings = SETTINGS_TABS_REGISTRY.filter(tab => !COVERED_SETTINGS.has(tab.id));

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
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label} ${width} ${theme} ${language}: document horizontal overflow`)
    .toBeLessThanOrEqual(1);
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
  await testInfo.attach(`phase9-remaining-${id}-matrix.json`, {
    body: JSON.stringify({ screen: id, widths: WIDTHS, themes: THEMES, languages: LANGUAGES, checked }, null, 2),
    contentType: 'application/json',
  });
}

async function initGuest(page: Page): Promise<void> {
  await installFinalQueueBooks(page);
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

test.describe('Phase 9 viewport matrix: remaining registered routes', () => {
  test('registry still has routes outside the original matrix', () => {
    expect(extraTabs.length).toBeGreaterThanOrEqual(20);
  });

  for (const tab of extraTabs) {
    test(`${tab.id} across all widths, themes and languages`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await initGuest(page);
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.goto(`/#${tab.id}`, { waitUntil: 'domcontentloaded' });
      const main = page.locator('#main-content');
      await expect(main.getByRole('heading').first(), `${tab.id}: initial heading`).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => main.locator('[aria-busy="true"], .animate-pulse, .animate-spin').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
      await runMatrix(page, testInfo, tab.id, { surface: main, checkPhoneNav: true });
      expect(errors, `${tab.id}: page errors`).toEqual([]);
    });
  }
});

test.describe('Phase 9 viewport matrix: remaining Settings sections', () => {
  test('registry still has Settings sections outside the original matrix', () => {
    expect(extraSettings.length).toBeGreaterThanOrEqual(25);
  });

  for (const tab of extraSettings) {
    test(`settings-${tab.id} across all widths, themes and languages`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await initGuest(page);
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
      const main = page.locator('#main-content');
      await expect(main.getByRole('heading').first(), `settings-${tab.id}: initial heading`).toBeVisible({ timeout: 30_000 });
      await page.evaluate(async sub => {
        const mod = '/src/stores/useUIStore.ts';
        const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
        useUIStore.getState().goToPage({ tab: 'settings', sub });
      }, tab.id);
      await expect(main.locator(`[data-settings-section="${tab.id}"]`), `settings-${tab.id}: settings section`).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => main.locator('[aria-busy="true"], .animate-pulse, .animate-spin').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
      await runMatrix(page, testInfo, `settings-${tab.id}`, { surface: main, checkPhoneNav: true });
      expect(errors, `settings-${tab.id}: page errors`).toEqual([]);
    });
  }
});

test.describe('Phase 9 viewport matrix: remaining shell overlays', () => {
  test('command palette across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await initGuest(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    const ensureOpen = async () => {
      if (await dialog.isVisible().catch(() => false)) return;
      const openers = page.getByRole('button', { name: /Search, or type what you want to do/i });
      for (let index = 0; index < await openers.count(); index++) {
        const opener = openers.nth(index);
        if (await opener.isVisible().catch(() => false)) { await opener.click({ timeout: 10_000 }); break; }
      }
      await expect(dialog).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen();
    await runMatrix(page, testInfo, 'command-palette', { surface: dialog, prepareCell: ensureOpen });
    expect(errors, 'command-palette: page errors').toEqual([]);
  });

  test('pinned pages bar across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await initGuest(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Pin this page' }).click();
    const bar = page.getByRole('navigation', { name: 'Pinned pages' });
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await runMatrix(page, testInfo, 'pinned-pages', { surface: bar });
    expect(errors, 'pinned-pages: page errors').toEqual([]);
  });

  test('workspace switcher listbox across all widths, themes and languages', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await initGuest(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const listbox = page.getByRole('listbox', { name: 'Workspaces' });
    const ensureOpen = async (_page: Page, width: number) => {
      if (width < 1024 && !(await nav.isVisible().catch(() => false))) {
        await page.getByRole('button', { name: 'Open navigation menu' }).click();
      }
      await expect(nav).toBeVisible({ timeout: 15_000 });
      if (!(await listbox.isVisible().catch(() => false))) {
        await nav.locator('button[aria-haspopup="listbox"]').first().click();
      }
      await expect(listbox).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen(page, 1280);
    await runMatrix(page, testInfo, 'workspace-switcher', { surface: listbox, prepareCell: ensureOpen });
    expect(errors, 'workspace-switcher: page errors').toEqual([]);
  });
});
