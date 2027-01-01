import { installSmallSample } from './helpers/sampleFixture';
import { getLocalDateISO } from '../src/lib/calendarDate';
import { test, expect } from '@playwright/test';

/** The demo books in the current year, so the grid's default this-year filter shows them on any day. */
const currentYear = Number(getLocalDateISO().slice(0, 4));

/**
 * #104 browser re-check: the transaction grid is one keyboard region. The old code listened on
 * `window`, swallowed Tab everywhere (the keyboard could not leave the grid) and pointed the
 * highlight at rows the virtualized list had not drawn. The fix (#416) is pinned in jsdom by
 * `ledger-grid-keyboard-region.test.tsx` / `ledger-grid-nav.test.ts`; this spec walks the same
 * contract in a real browser on the real Transactions screen (guest demo books, two entries — the
 * 200-row scroll mechanics stay with the unit suites, which assert the `scrollToItem` call).
 */

test('ledger grid: arrows move the announced highlight, Tab leaves, Escape clears (#104)', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
  await installSmallSample(page, false, {}, currentYear);
  await page.goto('/#transactions');
  await expect(page.getByRole('heading', { name: 'Journal Entries', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(async () => {
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts') as typeof import('../src/stores/useLedgerStore');
    return useLedgerStore.getState().transactions.length;
  }), { message: 'the demo entries are loaded' }).toBe(2);

  const region = page.getByRole('region', { name: 'Transaction list' });
  const status = region.getByRole('status');
  await region.focus();
  await expect(region, 'the grid region itself takes keyboard focus').toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(status, 'the first arrow lands on the first row and says so').toContainText('Row 1 of 2');
  await page.keyboard.press('ArrowDown');
  await expect(status).toContainText('Row 2 of 2');
  await page.keyboard.press('ArrowUp');
  await expect(status).toContainText('Row 1 of 2');
  await page.keyboard.press('End');
  await expect(status).toContainText('Row 2 of 2');

  // The announced row is actually drawn on screen: exactly one cell carries the drawn keyboard
  // highlight (TransactionRow: ring-2 ring-inset ring-[var(--focus)] on the focused cell, the row
  // tinted brass), it is the date cell of the announced row (row 2 = data-row-index 1; with the
  // default layout the arrows start on `date` and Up/Down/End keep the field), and it sits
  // inside the viewport. (The announcement itself contains commas —
  // "Row 2 of 2, Oct 29, 2026, Acme …" — so the highlight, not comma-splitting, is the check.)
  await expect(region.locator('[class~="ring-[var(--focus)]"]'), 'exactly one cell carries the drawn keyboard highlight').toHaveCount(1);
  const cell = region.locator('[data-row-index="1"] [data-column="date"][class~="ring-[var(--focus)]"]');
  await expect(cell, 'the highlighted cell is the announced row 2 date cell').toHaveCount(1);
  await expect(cell, 'the highlighted cell is drawn').toBeVisible();
  await expect(cell).toBeInViewport({ ratio: 0.5 });

  // Tab is the browser's again: the region holds many tabbable controls (toolbar, column
  // headers, each row's inline-edit cells), so the proof is that tabbing through all of them
  // eventually leaves the region entirely — not just that one press moves focus off the region
  // element but onto a child. The bound is the region's own tabbable count plus slack.
  // Shift+Tab walks out the other way, equally free.
  const focusOutside = () => region.evaluate((el) => !el.contains(document.activeElement));
  const tabbables = await region.evaluate((el) => el.querySelectorAll(
    'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), ' +
    'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])').length);
  const bound = Math.min(tabbables + 10, 400);
  await region.focus();
  let left = false;
  for (let i = 0; i < bound && !left; i += 1) {
    await page.keyboard.press('Tab');
    left = await focusOutside();
  }
  expect(left, `Tab eventually leaves the grid (${tabbables} tabbable controls inside)`).toBe(true);
  await region.focus();
  left = false;
  for (let i = 0; i < bound && !left; i += 1) {
    await page.keyboard.press('Shift+Tab');
    left = await focusOutside();
  }
  expect(left, 'Shift+Tab eventually leaves the grid').toBe(true);

  // Escape clears the highlight (the live region goes quiet) instead of leaving a stale row named.
  await region.focus();
  await page.keyboard.press('Escape');
  await expect(status).toHaveText('');

  expect(errors).toEqual([]);
});

// Rendered focus proof in both themes: the ring on the focused financial cell uses --focus and meets 3:1
// against the focused cell's tinted row background.
for (const theme of ['light', 'dark'] as const) {
  test(`focused transaction cell ring is visible in ${theme} theme`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
      localStorage.setItem('lf_theme', selectedTheme);
    }, theme);
    await installSmallSample(page, false, {}, currentYear);
    await page.goto('/#transactions');
    await expect(page.getByRole('heading', { name: 'Journal Entries', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => page.evaluate(async () => {
      const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts') as typeof import('../src/stores/useLedgerStore');
      return useLedgerStore.getState().transactions.length;
    })).toBe(2);
    const region = page.getByRole('region', { name: 'Transaction list' });
    await region.focus();
    await page.keyboard.press('ArrowDown');
    const cell = region.locator('[data-row-index="0"] [data-column="date"][class~="ring-[var(--focus)]"]');
    await expect(cell).toHaveCount(1);
    const measured = await cell.evaluate(el => {
      const parse = (value: string) => (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number);
      const luminance = ([r, g, b]: number[]) => {
        const channels = [r, g, b].map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      };
      const probe = document.createElement('span');
      probe.style.color = 'var(--focus)';
      probe.style.backgroundColor = 'var(--ink)';
      document.body.append(probe);
      const focusRgb = parse(getComputedStyle(probe).color);
      const baseRgb = parse(getComputedStyle(probe).backgroundColor);
      probe.style.color = 'var(--brass)';
      const tint = parse(getComputedStyle(probe).color);
      probe.remove();
      const boxShadow = getComputedStyle(el).boxShadow;
      const colors = (boxShadow.match(/rgba?\([^)]*\)/g) ?? []).filter(color => !/,\s*0(?:\.0+)?\)$/.test(color));
      const ringRgb = parse(colors.at(-1) ?? boxShadow);
      // Row gets brass/15 and the focused cell gets brass/5; approximate tint over --ink.
      const mixed = baseRgb.map((v, i) => Math.round(v * 0.8 + (tint[i] ?? 0) * 0.2));
      const l1 = luminance(ringRgb), l2 = luminance(mixed);
      const contrast = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return { focusRgb, ringRgb, boxShadow, contrast };
    });
    expect(measured.boxShadow).toContain('inset');
    expect(measured.focusRgb).toEqual(measured.ringRgb);
    expect(measured.contrast).toBeGreaterThanOrEqual(3);
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
  });
}
