import { test, expect, type Page } from '@playwright/test';

/**
 * Q-3: every control reached with Tab shows a visible focus change, in light and in dark.
 *
 * On each of the 20 main screens the check starts at the screen's content (where "Skip to content"
 * lands) and presses Tab up to MAX_TABS times. For each control that receives focus it takes a
 * picture of the control and a few pixels around it while focused, removes focus, takes the same
 * picture again, and fails when the two are identical: a reader using the keyboard could not see
 * where they are. A ring that a parent with `overflow: hidden` cuts off counts as not visible,
 * because the picture is what the reader sees. The sidebar is checked once, from the top of the page.
 */
const SCREENS = [
  'dashboard', 'inbox', 'transactions', 'sales', 'estimates', 'payments', 'purchases', 'purchase-orders',
  'banking', 'reconciliation', 'ledger', 'register', 'reports', 'inventory', 'assets', 'projects',
  'budgets', 'tasks', 'settings', 'help',
] as const;
const MAX_TABS = 30;
/** Pixels around the control: the global ring is 2px wide with a 2px offset (index.css, E-22). */
const MARGIN = 6;

interface Focused {
  key: string;
  label: string;
  rect: { x: number; y: number; width: number; height: number };
}

async function openScreen(page: Page, theme: 'light' | 'dark', screen: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((t) => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('lf_theme', t);
    // the cookie notice is answered, so it does not sit over the controls being checked
    localStorage.setItem('ledgerflow-cookie-consent', 'essential');
  }, theme);
  // (a URL hash would make the browser start Tab navigation at the element with that id)
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached({ timeout: 30_000 });
  if (screen !== 'dashboard') {
    await page.evaluate((id) => { window.location.hash = `#${id}`; }, screen);
    await page.waitForFunction((id) => window.location.hash === `#${id}`, screen);
  }
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(400);
}

/** The element that has focus now, with a stable key so a full cycle can be noticed. */
async function focused(page: Page): Promise<Focused | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;
    const r = el.getBoundingClientRect();
    const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '')
      .replace(/\s+/g, ' ').trim().slice(0, 60);
    const path: string[] = [];
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      path.unshift(`${node.tagName}:${node.parentElement ? Array.prototype.indexOf.call(node.parentElement.children, node) : 0}`);
    }
    return {
      key: path.join('/'),
      label: `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${label}"`,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  });
}

/** True when focusing the control changes what is on screen around it. */
async function focusIsVisible(page: Page, target: Focused): Promise<boolean> {
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  const x = Math.max(0, Math.floor(target.rect.x - MARGIN));
  const y = Math.max(0, Math.floor(target.rect.y - MARGIN));
  const right = Math.min(viewport.width, Math.ceil(target.rect.x + target.rect.width + MARGIN));
  const bottom = Math.min(viewport.height, Math.ceil(target.rect.y + target.rect.height + MARGIN));
  if (right - x < 4 || bottom - y < 4) return true; // off screen: nothing a reader could compare
  const clip = { x, y, width: right - x, height: bottom - y };
  const withFocus = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    (window as unknown as { __q3?: HTMLElement | null }).__q3 = el;
    el?.blur();
  });
  const withoutFocus = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  // put focus back where Tab left it, so the next Tab continues from here
  await page.evaluate(() => (window as unknown as { __q3?: HTMLElement | null }).__q3?.focus());
  return !withFocus.equals(withoutFocus);
}

async function tabThrough(page: Page, where: string, start: 'content' | 'top'): Promise<{ checked: number; invisible: string[] }> {
  if (start === 'content') {
    await page.locator('#main-content').focus();
  } else {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
  const seen = new Set<string>();
  const invisible: string[] = [];
  let checked = 0;
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press('Tab');
    const target = await focused(page);
    if (!target) continue;
    if (seen.has(target.key)) break; // back to a control already checked: the screen has been walked
    seen.add(target.key);
    if (target.rect.width < 4 || target.rect.height < 4) continue; // visually hidden until focused
    checked += 1;
    if (!(await focusIsVisible(page, target))) invisible.push(`${where}: ${target.label}`);
  }
  return { checked, invisible };
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`Visible focus (${theme})`, () => {
    // up to 30 controls, two pictures each
    test.describe.configure({ timeout: 180_000 });

    test(`${theme}: the sidebar and top bar`, async ({ page }) => {
      await openScreen(page, theme, 'dashboard');
      const { checked, invisible } = await tabThrough(page, `${theme}/top`, 'top');
      expect(checked, 'Tab reached controls').toBeGreaterThan(5);
      expect(invisible, `controls with no visible focus:\n${invisible.join('\n')}`).toEqual([]);
    });

    for (const screen of SCREENS) {
      test(`${theme}: ${screen}`, async ({ page }) => {
        await openScreen(page, theme, screen);
        const { checked, invisible } = await tabThrough(page, `${theme}/${screen}`, 'content');
        expect(checked, `Tab reached controls on ${screen}`).toBeGreaterThan(0);
        expect(invisible, `controls with no visible focus:\n${invisible.join('\n')}`).toEqual([]);
      });
    }
  });
}
