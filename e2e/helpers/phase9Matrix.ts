import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { installFinalQueueBooks } from './finalQueueBooks';
import { scrollBoxProblems } from './phoneGeometry';

/**
 * Shared cell contract for the phase-9/phase-11 viewport matrices:
 * 320/390/768/1024/1280/1440/1920 px, light and dark, English LTR and Hebrew RTL.
 */

export const WIDTHS = [320, 390, 768, 1024, 1280, 1440, 1920] as const;
export const THEMES = ['light', 'dark'] as const;
export const LANGUAGES = ['en', 'he'] as const;
const HEIGHT_FOR = (width: number) => (width <= 390 ? 844 : width < 1024 ? 900 : 850);

export type Theme = (typeof THEMES)[number];
export type Language = (typeof LANGUAGES)[number];

export interface MatrixSurface {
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

export async function setThemeAndLanguage(page: Page, theme: Theme, language: Language): Promise<void> {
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

export async function runMatrix(
  page: Page,
  testInfo: TestInfo,
  id: string,
  surfaceState: MatrixSurface,
  attachmentPrefix = 'phase9',
): Promise<void> {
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
  await testInfo.attach(`${attachmentPrefix}-${id}-matrix.json`, {
    body: JSON.stringify({ screen: id, widths: WIDTHS, themes: THEMES, languages: LANGUAGES, checked }, null, 2),
    contentType: 'application/json',
  });
}

export async function initGuest(page: Page, withBooks = true): Promise<void> {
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
