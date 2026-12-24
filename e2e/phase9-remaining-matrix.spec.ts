import { eitherLanguage } from './helpers/words';
import { test, expect, type Page } from '@playwright/test';
import { APP_TABS, SETTINGS_TABS_REGISTRY } from '../src/config/registry';
import { initGuest, runMatrix } from './helpers/phase9Matrix';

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
      await runMatrix(page, testInfo, tab.id, { surface: main, checkPhoneNav: true }, 'phase9-remaining');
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
      await runMatrix(page, testInfo, `settings-${tab.id}`, { surface: main, checkPhoneNav: true }, 'phase9-remaining');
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
    const dialog = page.getByRole('dialog', { name: eitherLanguage('layout', 'commandPalette.commandPalette') });
    const ensureOpen = async () => {
      if (await dialog.isVisible().catch(() => false)) return;
      const openers = page.getByRole('button', { name: /^(Search, or type what you want to do|חפשו, או הקלידו מה תרצו לעשות)/ });
      for (let index = 0; index < await openers.count(); index++) {
        const opener = openers.nth(index);
        if (await opener.isVisible().catch(() => false)) { await opener.click({ timeout: 10_000 }); break; }
      }
      await expect(dialog).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen();
    await runMatrix(page, testInfo, 'command-palette', { surface: dialog, prepareCell: ensureOpen }, 'phase9-remaining');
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
    const bar = page.getByRole('navigation', { name: eitherLanguage('layout', 'pinnedPagesBar.pinnedPages') });
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await runMatrix(page, testInfo, 'pinned-pages', { surface: bar }, 'phase9-remaining');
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
    const nav = page.getByRole('navigation', { name: eitherLanguage('layout', 'sidebar.mainNavigation') });
    const listbox = page.getByRole('listbox', { name: eitherLanguage('layout', 'workspaceSwitcher.workspaces') });
    const ensureOpen = async (_page: Page, width: number) => {
      if (width < 1024 && !(await nav.isVisible().catch(() => false))) {
        await page.getByRole('button', { name: eitherLanguage('layout', 'header.openNavigationMenu') }).click();
      }
      await expect(nav).toBeVisible({ timeout: 15_000 });
      if (!(await listbox.isVisible().catch(() => false))) {
        await nav.locator('button[aria-haspopup="listbox"]').first().click();
      }
      await expect(listbox).toBeVisible({ timeout: 15_000 });
    };
    await ensureOpen(page, 1280);
    await runMatrix(page, testInfo, 'workspace-switcher', { surface: listbox, prepareCell: ensureOpen }, 'phase9-remaining');
    expect(errors, 'workspace-switcher: page errors').toEqual([]);
  });
});
