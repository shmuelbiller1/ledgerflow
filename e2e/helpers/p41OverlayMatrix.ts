import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { initGuest, runMatrix, setThemeAndLanguage, type Language, type Theme } from './phase9Matrix';
import { installSmallSample } from './sampleFixture';
import { settleAnimations } from '../support/a11yGate';
import { auditContrast } from './contrastAudit';
import { installSignedInWorkspace, type SignedInSampleOptions } from './p41SignedInWorkspace';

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
  /** True when the full guest sample must belong to the guest actor so a write-only dialog can open. */
  guestIsOwner?: boolean;
  /** True when the case opens in a signed-in seeded local workspace, not the guest sample. */
  signedIn?: boolean;
  /** Local rows or workspace fields added for one signed-in case. */
  signedInSample?: SignedInSampleOptions;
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
  // Only real busy states delay the page. Decorative pulse/spin icons (low-stock markers) never finish.
  await expect.poll(() => main.locator('[aria-busy="true"]').count(), { timeout: 10_000 }).toBe(0).catch(() => {});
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
  const failures = await auditContrast(page, scope, 'disabled');
  return failures.map(failure => `${failure.selector} ${failure.reason}`);
}

export interface SignedInOverlayCase {
  title: string;
  id: string;
  component: string;
  open: OverlayCase['open'];
  selector?: string;
  signedInSample?: SignedInSampleOptions;
  assertState?: OverlayCase['assertState'];
}

export function signedInOverlay(
  title: string,
  id: string,
  component: string,
  open: OverlayCase['open'],
  extra: Pick<SignedInOverlayCase, 'selector' | 'signedInSample' | 'assertState'> = {},
): SignedInOverlayCase {
  return { title, id, component, open, ...extra };
}

/** One test per width: each has its own time limit, and a failure names the width it happened at. */
export function overlayTests(title: string, overlay: OverlayCase): void {
  for (const width of P41_WIDTHS) {
    test(`${title} at ${width}`, async ({ page }, testInfo) => runOverlayCase(page, testInfo, overlay, width));
  }
}

/** Register signed-in overlay cases through one shared body so each spec stays a readable case list. */
export function defineSignedInOverlayCases(describeTitle: string, cases: SignedInOverlayCase[]): void {
  test.describe(describeTitle, () => {
    for (const item of cases) {
      overlayTests(item.title, {
        id: item.id,
        component: item.component,
        selector: item.selector ?? '[role="dialog"]',
        signedIn: true,
        signedInSample: item.signedInSample,
        assertState: item.assertState,
        open: item.open,
      });
    }
  });
}

async function runOverlayCase(page: Page, testInfo: TestInfo, overlay: OverlayCase, onlyWidth: number): Promise<void> {
  if (overlay.signedIn) {
    await installSignedInWorkspace(page, overlay.signedInSample);
  } else {
    if (overlay.useSmallSample) await installSmallSample(page);
    await initGuest(page, !overlay.useSmallSample, overlay.guestIsOwner);
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await overlay.open(page, 1280);
  const surface = page.locator(overlay.selector).last();
  await expect(surface, `${overlay.id}: opens`).toBeVisible({ timeout: 15_000 });
  await settleAnimations(page, 200);

  const axeSelector = overlay.axeSelector ?? overlay.selector;
  await runMatrix(page, testInfo, `${overlay.id}-${onlyWidth}`, {
    surface,
    widths: [onlyWidth],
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
