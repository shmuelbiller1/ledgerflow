import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { initGuest, runMatrix, setThemeAndLanguage, type Language, type Theme } from './phase9Matrix';
import { installSmallSample } from './sampleFixture';
import { settleAnimations } from '../support/a11yGate';

/** P4.1 (OPEN-460): every dialog and menu gets the same light/dark x 390/1280 x EN/HE contract as the screens. */
export const P41_WIDTHS = [390, 1280] as const;

export type OverlayCell = { width: number; theme: Theme; language: Language };

export interface OverlayCase {
  /** Stable id used in test titles and attachments. */
  id: string;
  /** Component(s) opened by this case, from the code scan. */
  component: string;
  /** CSS selector for the overlay surface (also the default axe include selector). */
  selector: string;
  /** Axe include selector when it differs from the visible surface selector. */
  axeSelector?: string;
  /** Opens the overlay in English; called again at a new width only if a viewport change closed it. */
  open: (page: Page, width: number) => Promise<void>;
  /** True when the case needs the small sample (owner-enabled shell actions). */
  useSmallSample?: boolean;
  /** Extra assertion for loading or disabled states, run in every matrix cell. */
  assertState?: (page: Page, surface: Locator, cell: OverlayCell) => Promise<void>;
}

/** Navigate the app the same way the D-72 screenshot matrix does. */
export async function goTo(page: Page, tab: string, sub?: string): Promise<void> {
  await page.evaluate(async ({ tab: nextTab, sub: nextSub }) => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().goToPage({ tab: nextTab, sub: nextSub });
  }, { tab, sub });
  const main = page.locator('#main-content');
  await expect(main.getByRole('heading').first()).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => main.locator('[aria-busy="true"], .animate-pulse, .animate-spin').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
  await settleAnimations(page, 200);
}

export async function clickVisible(locator: Locator, label: string): Promise<void> {
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const item = locator.nth(index);
    if (await item.isVisible().catch(() => false)) {
      await item.click();
      return;
    }
  }
  throw new Error(`No visible control for ${label}`);
}

/** Open the workspace switcher the app's way, opening the phone navigation first below 1024px. */
export async function openWorkspaceSwitcher(page: Page, width: number): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  if (width < 1024 && !(await nav.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Open navigation menu', exact: true }).click();
  }
  await expect(nav).toBeVisible({ timeout: 15_000 });
  const listbox = page.getByRole('listbox', { name: 'Workspaces' });
  if (!(await listbox.isVisible().catch(() => false))) {
    await clickVisible(nav.locator('button[aria-haspopup="listbox"]'), 'workspace switcher');
  }
  await expect(listbox).toBeVisible({ timeout: 15_000 });
}

/**
 * Chrome adds the disabled attribute to inactive controls and axe skips them. Measure their rendered
 * text and icon contrast directly against the composited background, without relaxing WCAG AA.
 */
async function disabledContrastProblems(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector);
    if (!root) return [`disabled contrast scope not found: ${scopeSelector}`];
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('2D canvas unavailable for colour normalisation');
    const cache = new Map<string, [number, number, number, number]>();
    const parse = (css: string): [number, number, number, number] => {
      const key = css || 'rgba(0, 0, 0, 0)';
      const hit = cache.get(key);
      if (hit) return hit;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0, 0, 0, 0)';
      context.fillStyle = key;
      context.fillRect(0, 0, 1, 1);
      const data = context.getImageData(0, 0, 1, 1).data;
      const parsed: [number, number, number, number] = [data[0], data[1], data[2], data[3] / 255];
      cache.set(key, parsed);
      return parsed;
    };
    const blend = (top: number[], bottom: number[]): [number, number, number, number] => {
      const alpha = top[3];
      return [top[0] * alpha + bottom[0] * (1 - alpha), top[1] * alpha + bottom[1] * (1 - alpha), top[2] * alpha + bottom[2] * (1 - alpha), 1];
    };
    const bgCache = new WeakMap<Element, [number, number, number, number]>();
    const backgroundOf = (element: Element): [number, number, number, number] => {
      const cached = bgCache.get(element);
      if (cached) return cached;
      const layers: Array<[number, number, number, number]> = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color[3] > 0.001) layers.push(color);
      }
      const html = document.documentElement;
      const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
      let result: [number, number, number, number];
      if (bodyBg[3] > 0.999) result = bodyBg;
      else {
        const htmlBg = parse(getComputedStyle(html).backgroundColor);
        result = htmlBg[3] > 0.999 ? htmlBg : (html.classList.contains('dark') ? [10, 25, 32, 1] : [255, 255, 255, 1]);
        if (htmlBg[3] > 0.001 && htmlBg[3] <= 0.999) result = blend(htmlBg, result);
        if (bodyBg[3] > 0.001) result = blend(bodyBg, result);
      }
      for (let index = layers.length - 1; index >= 0; index -= 1) result = blend(layers[index], result);
      bgCache.set(element, result);
      return result;
    };
    const luminance = (color: number[]): number => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
    };
    const ratio = (a: number[], b: number[]): number => {
      const first = luminance(a);
      const second = luminance(b);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const alphaOf = (element: Element): number => {
      let alpha = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        alpha *= Number.parseFloat(getComputedStyle(node).opacity || '1');
      }
      return alpha;
    };
    const visible = (element: Element): boolean => {
      if (element.closest('.sr-only')) return false;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const describe = (element: Element): string => {
      const text = (element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 48).replace(/\s+/g, ' ');
      return `${element.tagName.toLowerCase()} "${text}"`;
    };
    const failures: string[] = [];
    const controls = Array.from(root.querySelectorAll('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]'));
    for (const control of controls) {
      if (!visible(control)) continue;
      const background = backgroundOf(control);
      const style = getComputedStyle(control);
      const alpha = alphaOf(control);
      const text = (control.textContent || '').trim();
      if (text) {
        const foreground = parse(style.color);
        const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
        const value = ratio(composited, background);
        const fontSize = Number.parseFloat(style.fontSize);
        const bold = Number(style.fontWeight) >= 700;
        const required = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
        if (value < required - 0.01) failures.push(`${describe(control)} text contrast ${value.toFixed(2)} < ${required}`);
      }
      for (const icon of Array.from(control.querySelectorAll('svg'))) {
        if (!visible(icon)) continue;
        const foreground = parse(getComputedStyle(icon).color);
        const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
        const value = ratio(composited, background);
        if (value < 3 - 0.01) failures.push(`${describe(control)} icon contrast ${value.toFixed(2)} < 3`);
      }
    }
    return failures;
  }, scope);
}

export async function runOverlayCase(page: Page, testInfo: TestInfo, overlay: OverlayCase): Promise<void> {
  if (overlay.useSmallSample) await installSmallSample(page);
  await initGuest(page, !overlay.useSmallSample);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await overlay.open(page, 1280);
  const surface = page.locator(overlay.selector).last();
  await expect(surface, `${overlay.id}: opens`).toBeVisible({ timeout: 15_000 });
  await settleAnimations(page, 200);

  const axeSelector = overlay.axeSelector ?? overlay.selector;
  await runMatrix(page, testInfo, overlay.id, {
    surface,
    widths: P41_WIDTHS,
    prepareCell: async (cellPage, width, theme, language) => {
      if (!(await surface.isVisible().catch(() => false))) {
        await setThemeAndLanguage(cellPage, 'light', 'en');
        await overlay.open(cellPage, width);
        await expect(surface, `${overlay.id}: reopens at ${width}`).toBeVisible({ timeout: 15_000 });
      }
      await setThemeAndLanguage(cellPage, theme, language);
    },
    afterCell: async (cellPage, cell) => {
      await settleAnimations(cellPage, 100);
      const label = `${overlay.id} ${cell.width} ${cell.theme} ${cell.language}`;
      const results = await new AxeBuilder({ page: cellPage }).include(axeSelector).withRules(['color-contrast']).analyze();
      const failures = results.violations.flatMap(violation => violation.nodes.map(node => ({
        rule: violation.id, target: node.target.join(' '), summary: node.failureSummary?.replace(/\s+/g, ' ').slice(0, 260),
      })));
      expect(failures, `${label}: overlay text contrast`).toEqual([]);
      const disabledIssues = await disabledContrastProblems(cellPage, axeSelector);
      expect(disabledIssues, `${label}: disabled control contrast`).toEqual([]);
      if (overlay.assertState) await overlay.assertState(cellPage, surface, cell);
    },
  }, 'p41');
}
