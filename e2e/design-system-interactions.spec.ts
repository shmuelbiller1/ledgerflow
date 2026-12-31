import { words } from './helpers/words';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { initGuest } from './helpers/phase9Matrix';

/**
 * Phase 4 + Phase 11 rendered design-system contracts:
 *  - selected state follows aria-current/aria-pressed (brass-soft fill, one brass boundary,
 *    semibold text, no underline or second border);
 *  - hover does not replace selection, and keyboard focus is a separate visible ring;
 *  - fixed-size selection controls keep their exact dimensions when selected;
 *  - parent navigation and a settings subsection are selected together;
 *  - the user's text-size control changes the rendered root size without horizontal overflow;
 *  - the high-contrast preference applies stronger tokens and a 3px keyboard ring in both themes.
 */

const VIEWPORTS = [
  { width: 390, height: 844, label: 'phone' },
  { width: 1280, height: 850, label: 'desktop' },
] as const;

interface ControlLook {
  backgroundColor: string;
  borderColor: string;
  borderWidth: string;
  fontWeight: string;
  textDecoration: string;
  boxShadow: string;
}

async function look(locator: Locator): Promise<ControlLook> {
  return locator.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderTopColor,
      borderWidth: style.borderTopWidth,
      fontWeight: style.fontWeight,
      textDecoration: style.textDecorationLine,
      boxShadow: style.boxShadow,
    };
  });
}

async function settled(locator: Locator): Promise<void> {
  await locator.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => undefined))));
}

async function openSettingsSection(page: Page, id: string): Promise<void> {
  const workspace = page.locator('details[data-testid="settings-group-workspace"]');
  await expect(workspace).toBeVisible({ timeout: 30_000 });
  const target = workspace.locator(`[data-setting-id="${id}"]`);
  // The section is controlled by React; after a language change the open attribute can lag the visible
  // body. Open it until the chosen button is actually visible, then click it.
  if (!(await target.isVisible().catch(() => false))) {
    await workspace.locator(':scope > summary').click();
  }
  await expect(target).toBeVisible({ timeout: 20_000 });
  await target.click();
}

test.describe.configure({ mode: 'parallel' });

for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`selection contract and a control that does not move: ${viewport.label} ${theme}`, async ({ page }) => {
      await initGuest(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
      const main = page.locator('#main-content');
      await expect(main.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
      await page.evaluate(async nextTheme => {
        const mod = '/src/stores/useUIStore.ts';
        const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
        useUIStore.getState().setTheme(nextTheme);
      }, theme);
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
      const sections = page.getByRole('navigation', { name: 'Settings sections' });
      const workspace = sections.locator('details[data-testid="settings-group-workspace"]');
      await workspace.locator(':scope > summary').click();
      await expect(workspace).toHaveAttribute('open', '');
      const appearance = workspace.getByRole('button', { name: 'Appearance & Display', exact: true });
      const team = workspace.getByRole('button', { name: 'Team & Invites', exact: true });
      await expect(appearance).toBeVisible({ timeout: 20_000 });
      await expect(team).toBeVisible();

      let unselected: ControlLook;
      if (viewport.width < 1024) {
        // On a phone the group list is the section picker; choosing a page replaces it with the
        // single page and its Back control. Check the picker controls, then open Appearance.
        for (const control of [appearance, team]) {
          const box = (await control.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(43.5);
          const style = await look(control);
          expect(style.textDecoration).toBe('none');
          expect(style.boxShadow).toBe('none');
        }
        unselected = await look(team);
        await appearance.click();
        await expect(page).toHaveURL(/#settings\/appearance$/);
        await expect(page.getByRole('heading', { name: 'Text Sizing & Font Scale', exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('#settings-panel')).toBeFocused();
        await expect(sections).toHaveCount(0);
      } else {
        // On a computer the side groups stand beside the open page; only the page's group is open.
        await appearance.click();
        await expect(appearance).toHaveAttribute('aria-current', 'page');
        await expect(appearance).toHaveClass(/option-state/);
        await expect(team).not.toHaveAttribute('aria-current', 'page');
        await settled(appearance);

        const selected = await look(appearance);
        unselected = await look(team);
        expect(selected.fontWeight).toBe('600');
        expect(unselected.fontWeight).not.toBe('600');
        expect(selected.backgroundColor).not.toBe(unselected.backgroundColor);
        expect(selected.borderColor).not.toBe(unselected.borderColor);
        expect(selected.borderWidth).toBe(unselected.borderWidth);
        expect(selected.textDecoration).toBe('none');
        expect(selected.boxShadow).toBe('none');

        // Hovering the selected option keeps selection; hovering an option never looks selected.
        await appearance.hover();
        const selectedHover = await look(appearance);
        expect(selectedHover.backgroundColor).toBe(selected.backgroundColor);
        expect(selectedHover.borderColor).toBe(selected.borderColor);
        await team.hover();
        const unselectedHover = await look(team);
        expect(unselectedHover.backgroundColor).not.toBe(selected.backgroundColor);
        expect(unselectedHover.borderColor).not.toBe(selected.borderColor);
        expect(unselectedHover.fontWeight).not.toBe('600');

        // Keyboard focus is a separate ring from the selected fill.
        await appearance.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await expect(appearance).toBeFocused();
        const focused = await appearance.evaluate(element => {
          const style = getComputedStyle(element);
          return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor };
        });
        expect(focused.outlineStyle).toBe('solid');
        expect(focused.outlineWidth).toBe('2px');
        const selectedFocused = await look(appearance);
        expect(selectedFocused.backgroundColor).toBe(selected.backgroundColor);
        expect(selectedFocused.borderColor).toBe(selected.borderColor);
        expect(selectedFocused.fontWeight).toBe('600');

        // Switching selection follows aria-current and leaves the other option unselected.
        await team.click();
        await expect(team).toHaveAttribute('aria-current', 'page');
        await expect(appearance).not.toHaveAttribute('aria-current', 'page');
        await settled(team);
        await settled(appearance);
        await expect.poll(async () => (await look(team)).fontWeight).toBe('600');
        expect((await look(appearance)).fontWeight).not.toBe('600');
        await appearance.click();
        await settled(appearance);
      }

      // Team & Invites is signed-in only in the guest sample, so it can show a staying error message.
      // Close it before the pin click, because the toast can cover that control on a phone.
      const guestError = page.locator('[data-sonner-toast]');
      if (await guestError.count()) {
        await guestError.getByRole('button', { name: 'Close message' }).first().click();
        await expect(guestError).toHaveCount(0);
      }

      // An icon-only control toggles aria-pressed without changing its 44px box.
      const pin = page.getByRole('button', { name: 'Pin this page' });
      const before = await pin.boundingBox();
      expect(before).not.toBeNull();
      expect(before!.width).toBeGreaterThanOrEqual(43.5);
      expect(before!.height).toBeGreaterThanOrEqual(43.5);
      await pin.click();
      const unpin = page.getByRole('button', { name: 'Unpin this page' });
      await expect(unpin).toHaveAttribute('aria-pressed', 'true');
      await settled(unpin);
      const pinnedLook = await look(unpin);
      expect(pinnedLook.fontWeight).toBe('600');
      expect(pinnedLook.borderColor).not.toBe(unselected.borderColor);
      const after = await unpin.boundingBox();
      expect(after).not.toBeNull();
      expect(Math.abs(after!.width - before!.width)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(0.5);
      await unpin.click();
      await expect(page.getByRole('button', { name: 'Pin this page' })).toHaveAttribute('aria-pressed', 'false');

      // Parent (Preferences in the main navigation) and subsection (Appearance) are both selected.
      if (viewport.width >= 1024) {
        const parent = page.getByTestId('nav-settings');
        await expect(parent).toHaveAttribute('aria-current', 'page');
        await expect(parent).toHaveClass(/option-state/);
        const parentLook = await look(parent);
        expect(parentLook.fontWeight).toBe('600');
        const other = page.getByTestId('nav-help');
        expect((await look(other)).fontWeight).not.toBe('600');
        expect(parentLook.backgroundColor).not.toBe((await look(other)).backgroundColor);
        expect(await look(appearance).then(style => style.fontWeight)).toBe('600');
      }
    });
  }
}

test('selection keeps its contract in Hebrew RTL', async ({ page }) => {
  await initGuest(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().setLanguage('he');
  });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await openSettingsSection(page, 'appearance');
  await expect(page).toHaveURL(/#settings\/appearance$/);
  const sections = page.getByRole('navigation', { name: 'אזורי ההגדרות' });
  const current = sections.locator('button[aria-current="page"]').first();
  await expect(current).toBeVisible({ timeout: 15_000 });
  const selected = await look(current);
  expect(selected.fontWeight).toBe('600');
  expect(selected.textDecoration).toBe('none');
  expect(selected.boxShadow).toBe('none');
  const other = sections.locator('button.option-state:not([aria-current])').first();
  await expect(other).toBeVisible();
  const unselected = await look(other);
  expect(unselected.fontWeight).not.toBe('600');
  expect(selected.backgroundColor).not.toBe(unselected.backgroundColor);
  expect(selected.borderColor).not.toBe(unselected.borderColor);
  // Pinning in RTL keeps the same square icon control and toggles aria-pressed.
  const pin = page.getByRole('button', { name: words('he', 'layout', 'pinnedPagesBar.pinPage') });
  await pin.click();
  const unpin = page.getByRole('button', { name: words('he', 'layout', 'pinnedPagesBar.unpinPage') });
  await expect(unpin).toHaveAttribute('aria-pressed', 'true');
  const box = await unpin.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
});

test('Text size presets scale the app without horizontal overflow at phone and desktop', async ({ page }) => {
  await initGuest(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await openSettingsSection(page, 'appearance');
  const panel = page.locator('[data-settings-section="appearance"]');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  const xlarge = panel.getByRole('button', { name: /Extra Large\s*130%/ });
  await expect(xlarge).toBeVisible({ timeout: 20_000 });

  await xlarge.click();
  await expect.poll(() => page.evaluate(() => document.documentElement.style.fontSize)).toBe('130%');
  const scaled = await page.evaluate(() => ({
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  expect(Math.abs(scaled.root - 20.8)).toBeLessThan(0.25);
  expect(scaled.overflow).toBeLessThanOrEqual(1);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
  await openSettingsSection(page, 'appearance');
  const presets = page.locator('[data-settings-section="appearance"]');
  await expect(presets).toBeVisible({ timeout: 30_000 });
  await presets.getByRole('button', { name: /Small\s*90%/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.style.fontSize)).toBe('90%');
  const smallRoot = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(Math.abs(smallRoot - 14.4)).toBeLessThan(0.25);
  await presets.getByRole('button', { name: /Normal\s*100%/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.style.fontSize)).toBe('100%');
});

test('High contrast preference applies stronger tokens and a 3px keyboard ring in both themes', async ({ page }) => {
  await initGuest(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/#settings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  await openSettingsSection(page, 'appearance');
  await expect(page.locator('[data-settings-section="appearance"]')).toBeVisible({ timeout: 30_000 });
  const root = page.locator('html');
  const tokens = () => page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return { line: style.getPropertyValue('--line').trim().toUpperCase(), text: style.getPropertyValue('--text').trim().toUpperCase() };
  });
  const normal = await tokens();
  expect(normal.line).toBe('#D4DEDB');
  const toggle = page.getByRole('switch', { name: 'High contrast' });
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(root).toHaveClass(/high-contrast/);
  const lightHigh = await tokens();
  expect(lightHigh.line).toBe('#42605E');
  expect(lightHigh.text).toBe('#000000');

  await page.evaluate(async () => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().setTheme('dark');
  });
  await expect(root).toHaveClass(/dark/);
  await expect(root).toHaveClass(/high-contrast/);
  const darkHigh = await tokens();
  expect(darkHigh.line).toBe('#7FA2A5');
  expect(darkHigh.text).toBe('#FFFFFF');

  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element) return null;
    const style = getComputedStyle(element);
    return { tag: element.tagName, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
  });
  expect(ring).not.toBeNull();
  expect(ring!.outlineStyle).toBe('solid');
  expect(ring!.outlineWidth).toBe('3px');

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  }
});

for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    for (const language of ['en', 'he'] as const) {
      test(`module tabs move aria-current and selected weight together: ${viewport.label} ${theme} ${language}`, async ({ page }) => {
        test.setTimeout(60_000); // opens a page and changes its language, each of which may take up to 30 s
        await initGuest(page);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto('/#sales', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
        await page.evaluate(async ({ nextTheme, nextLanguage }) => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().setTheme(nextTheme);
          useUIStore.getState().setLanguage(nextLanguage);
        }, { nextTheme: theme, nextLanguage: language });
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
        await expect(page.locator('html')).toHaveAttribute('dir', language === 'he' ? 'rtl' : 'ltr');

        const nav = page.locator('[data-testid="module-navigation"]');
        await expect(nav).toBeVisible({ timeout: 30_000 });
        const tabs = nav.getByRole('button');
        const tabCount = await tabs.count();
        expect(tabCount).toBeGreaterThanOrEqual(2);
        const activeIndex = await tabs.evaluateAll(elements => elements.findIndex(element => element.getAttribute('aria-current') === 'page'));
        expect(activeIndex).toBeGreaterThanOrEqual(0);
        const active = tabs.nth(activeIndex);
        const other = tabs.nth(activeIndex === 0 ? 1 : 0);
        await expect(active).toHaveAttribute('aria-current', 'page');
        await expect(other).not.toHaveAttribute('aria-current', 'page');
        await settled(active);
        await settled(other);
        expect((await look(active)).fontWeight).toBe('600');
        expect((await look(other)).fontWeight).toBe('500');

        await other.hover();
        expect((await look(other)).fontWeight).toBe('500');
        await other.focus();
        await expect(other).toBeFocused();

        const labels = await tabs.evaluateAll(elements => elements.map(element => {
          const label = element.querySelector('span');
          return label ? { text: label.textContent || '', overflow: label.scrollWidth - label.clientWidth } : { text: '', overflow: 0 };
        }));
        expect(labels.filter(label => label.overflow > 1)).toEqual([]);

        await other.click();
        await expect(other).toHaveAttribute('aria-current', 'page');
        await expect(other).toHaveAttribute('data-state', 'active');
        await expect(active).not.toHaveAttribute('aria-current', 'page');
        await expect(active).toHaveAttribute('data-state', 'inactive');
        await settled(other);
        await settled(active);
        await expect.poll(async () => (await look(other)).fontWeight).toBe('600');
        await expect.poll(async () => (await look(active)).fontWeight).toBe('500');
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      });
    }
  }
}
