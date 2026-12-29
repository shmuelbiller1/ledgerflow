import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { initGuest } from './helpers/phase9Matrix';

const OUT = path.resolve('docs/verification/images/settings-categories');
const GROUP_IDS = ['workspace', 'accounting', 'documents', 'automation', 'data'] as const;
const LANGUAGES = ['en', 'he', 'es'] as const;
const WIDTHS = [390, 1280] as const;
const THEMES = ['light', 'dark'] as const;
const TITLES = { en: 'Settings', he: 'הגדרות', es: 'Ajustes' } as const;
const SECTION_NAV = { en: 'Settings sections', he: 'אזורי ההגדרות', es: 'Secciones de ajustes' } as const;

async function setLook(page: import('@playwright/test').Page, theme: 'light' | 'dark', language: 'en' | 'he' | 'es') {
  await page.evaluate(async ({ theme: nextTheme, language: nextLanguage }) => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().setTheme(nextTheme);
    useUIStore.getState().setLanguage(nextLanguage);
  }, { theme, language });
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  await expect(page.locator('html')).toHaveAttribute('dir', language === 'he' ? 'rtl' : 'ltr');
  await expect(page.getByRole('heading', { level: 1, name: TITLES[language], exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('Settings proof pictures: groups closed, one group open, one setting page', async ({ page }) => {
  test.setTimeout(240_000);
  fs.mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await initGuest(page, true, true);

  for (const width of WIDTHS) for (const theme of THEMES) for (const language of LANGUAGES) {
    await test.step(`${width} ${theme} ${language}`, async () => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto('/#settings');
      await setLook(page, theme, language);
      const nav = page.getByRole('navigation', { name: SECTION_NAV[language], exact: true });
      const groups = nav.locator('details[data-testid^="settings-group-"]');
      await expect(groups).toHaveCount(5);
      for (const group of await groups.all()) {
        await expect(group).not.toHaveAttribute('open', '');
        const arrow = group.locator(':scope > summary .lucide-chevron-right');
        await expect(arrow).toBeVisible();
        const rotate = await arrow.evaluate(element => getComputedStyle(element).rotate);
        expect(rotate === '180deg', `${language} closed arrow points ${language === 'he' ? 'left' : 'right'}`).toBe(language === 'he');
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: path.join(OUT, `settings-groups-closed-${width}-${theme}-${language}.png`), fullPage: true });

      const workspace = nav.locator('details[data-testid="settings-group-workspace"]');
      await workspace.locator(':scope > summary').click();
      await expect(workspace).toHaveAttribute('open', '');
      await expect(workspace.locator(':scope > summary .lucide-chevron-down')).toBeVisible();
      await expect(workspace.locator('[data-setting-id="shortcuts"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: path.join(OUT, `settings-group-open-${width}-${theme}-${language}.png`), fullPage: true });

      await workspace.locator('[data-setting-id="shortcuts"]').click();
      await expect(page).toHaveURL(/#settings\/shortcuts$/);
      await expect(page.locator('[data-settings-section="shortcuts"]')).toBeVisible();
      await expect(page.getByTestId('settings-back')).toBeVisible();
      if (width >= 1024) {
        for (const id of GROUP_IDS) {
          const group = page.locator(`details[data-testid="settings-group-${id}"]`);
          if (id === 'workspace') await expect(group).toHaveAttribute('open', '');
          else await expect(group).not.toHaveAttribute('open', '');
        }
      } else {
        await expect(page.getByRole('navigation', { name: SECTION_NAV[language], exact: true })).toHaveCount(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: path.join(OUT, `settings-page-${width}-${theme}-${language}.png`), fullPage: true });
    });
  }
});

test('Settings by category: keyboard opens a group and a setting, goes back, and reloads on a setting link', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await initGuest(page, true, true);
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Settings sections', exact: true });
  const groups = nav.locator('details[data-testid^="settings-group-"]');
  await expect(groups).toHaveCount(5);
  for (const group of await groups.all()) await expect(group).not.toHaveAttribute('open', '');

  const workspaceSummary = nav.locator('details[data-testid="settings-group-workspace"] summary');
  await workspaceSummary.focus();
  await page.keyboard.press('Enter');
  await expect(nav.locator('details[data-testid="settings-group-workspace"]')).toHaveAttribute('open', '');
  await expect(nav.locator('[data-setting-id="appearance"]')).toBeVisible();

  const appearance = nav.locator('[data-setting-id="appearance"]');
  await appearance.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#settings\/appearance$/);
  await expect(page.getByRole('region', { name: 'Appearance & Display settings', exact: true })).toBeVisible();
  await expect(page.locator('#settings-panel')).toBeFocused();
  await expect(nav.locator('[data-setting-id]:visible')).toHaveCount(8);
  for (const id of GROUP_IDS) {
    const group = nav.locator(`details[data-testid="settings-group-${id}"]`);
    if (id === 'workspace') await expect(group).toHaveAttribute('open', '');
    else await expect(group).not.toHaveAttribute('open', '');
  }

  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('settings-back')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeFocused();
  for (const group of await groups.all()) await expect(group).not.toHaveAttribute('open', '');

  await page.goto('/#settings/security');
  await expect(page.getByRole('region', { name: 'Security settings', exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/#settings\/security$/);
  await expect(page.getByRole('region', { name: 'Security settings', exact: true })).toBeVisible();
  await expect(page.locator('[data-settings-section="security"]')).toBeVisible();
  await expect(page.getByTestId('settings-back')).toBeVisible();

  await page.goto('/#settings');
  await page.getByLabel('Search settings', { exact: true }).fill('price list import');
  const result = page.getByRole('navigation', { name: 'Settings sections', exact: true }).locator('[data-setting-id="price-list-import"]');
  await expect(result).toBeVisible();
  await result.click();
  await expect(page).toHaveURL(/#settings\/price-list-import$/);
  await expect(page.getByRole('region', { name: 'Import price lists settings', exact: true })).toBeVisible();
});
