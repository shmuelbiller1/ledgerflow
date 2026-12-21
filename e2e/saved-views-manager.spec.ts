import { test, expect, type Page } from '@playwright/test';

/**
 * #274 §2, in a real browser. The manager's overlay was `z-50` while the sidebar is `z-[100]`, so at
 * 1280 px the sidebar covered the dialog's title and Close button; and the panel painted with
 * `--surface-card` / `--surface-elevated` / `--text-muted` / `--line-strong`, none of which the theme
 * declares, so it painted nothing and the dark ledger showed through.
 *
 * The unit suite checks the classes and the token list; these two tests check what a person sees.
 */
async function openManager(page: Page, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
  });
  await page.goto('/');
  await page.waitForSelector('text="Overview"', { timeout: 15000 });
  const cookies = page.getByRole('button', { name: 'Essential Only' });
  if (await cookies.isVisible()) await cookies.click();
  await page.getByRole('button', { name: /Manage All Views/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Saved Views & Default Lenses' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the manager sits above the sidebar: the panel is the topmost thing where they overlap', async ({ page }) => {
  const dialog = await openManager(page);
  const panel = dialog.locator('> div').first();
  const panelBox = (await panel.boundingBox())!;
  const titleBox = (await dialog.getByRole('heading', { name: 'Saved Views & Default Lenses' }).boundingBox())!;
  // 1280 px: the 896 px panel starts at x≈192 and the sidebar is 240 px wide, so the panel's left
  // strip is exactly where the sidebar used to sit on top of the dialog (the reported "title and
  // Close button hard to see near the navigation").
  const topmost = await page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return { inDialog: Boolean(element?.closest('[role="dialog"]')), text: (element?.textContent || '').slice(0, 60) };
    },
    { x: panelBox.x + 6, y: titleBox.y + titleBox.height / 2 },
  );
  expect(topmost.inDialog, `the sidebar covers the dialog's left edge (hit: ${topmost.text})`).toBe(true);
});

test('the panel is painted, and `?` does not open the help behind it', async ({ page }) => {
  const dialog = await openManager(page);
  const painted = await dialog.evaluate(node => getComputedStyle(node.firstElementChild as Element).backgroundColor);
  expect(painted, 'the panel has a visible background, not "painted nothing"').not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

  // The help is a dialog too and sits at z-[100], under the manager: opening it here would trap the
  // keyboard in something the person cannot see.
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('saved views wrap on phone and desktop without clipping a view name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
  });
  await page.goto('/');
  await page.waitForSelector('text="Overview"', { timeout: 15000 });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const view = page.getByRole('button', { name: /Liquid Cash & Bank Funds/ }).first();
    const toggle = page.getByRole('button', { name: /^(Show|Hide) views/ });
    if (width <= 390) {
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(view).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(toggle).toHaveAccessibleName(/Hide views/);
    } else {
      await expect(toggle).toBeHidden();
    }
    await expect(view).toBeVisible();
    await expect(page.getByRole('button', { name: /Manage All Views/ }).first()).toBeVisible();
    const layout = await view.evaluate(el => {
      const name = el.querySelector('span[title]') as HTMLElement | null;
      const nameBox = name?.getBoundingClientRect();
      const buttonBox = el.getBoundingClientRect();
      const bar = el.closest('div.w-full') as HTMLElement | null;
      return {
        nameBox: nameBox ? { left: nameBox.left, right: nameBox.right, width: nameBox.width } : null,
        buttonBox: { left: buttonBox.left, right: buttonBox.right, width: buttonBox.width },
        nameText: name?.textContent ?? '',
        nameVisible: Boolean(name && getComputedStyle(name).visibility !== 'hidden' && nameBox && nameBox.width > 0),
        barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 0,
      };
    });
    expect(layout.nameVisible).toBe(true);
    expect(layout.nameBox, 'the view name keeps its full width inside the button').toBeTruthy();
    expect(layout.nameBox!.left).toBeGreaterThanOrEqual(layout.buttonBox.left - 1);
    expect(layout.nameBox!.right).toBeLessThanOrEqual(layout.buttonBox.right + 1);
    expect(layout.nameBox!.right).toBeLessThanOrEqual(width + 1);
    expect(layout.barOverflow, `the saved views bar does not scroll sideways at ${width}px`).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
});

for (const width of [320, 390] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`saved views start compact and expand accessibly on phone ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(selectedTheme => {
        localStorage.setItem('isGuest', 'true');
        localStorage.setItem('has_seen_onboarding', 'true');
        localStorage.setItem('ledgerflow-cookie-consent', 'essential');
        localStorage.setItem('lf_theme', selectedTheme);
        localStorage.setItem('lf_language', 'en');
      }, theme);
      await page.goto('/#dashboard');
      await expect(page.locator('#main-content').getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 20_000 });
      const toggle = page.getByRole('button', { name: /^Show views/ });
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const toggleBox = await toggle.boundingBox();
      expect(toggleBox!.height).toBeGreaterThanOrEqual(43.5);
      const chips = page.locator('[id^="saved-views-chips"] button.option-state');
      await expect(chips.first()).toBeHidden();
      const manage = page.getByRole('button', { name: /Manage All Views/ }).first();
      await expect(manage).toBeVisible();
      const collapsedBar = await toggle.evaluate(element => {
        const bar = element.closest('div.w-full');
        return bar ? bar.getBoundingClientRect().height : 0;
      });
      expect(collapsedBar, 'collapsed summary does not take most of the first phone screen').toBeLessThan(170);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

      await toggle.click();
      await expect(page.getByRole('button', { name: /^Hide views/ })).toHaveAttribute('aria-expanded', 'true');
      const chipCount = await chips.count();
      expect(chipCount).toBeGreaterThanOrEqual(4);
      for (let index = 0; index < chipCount; index += 1) {
        await expect(chips.nth(index)).toBeVisible();
        const box = await chips.nth(index).boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      }
      const pinButtons = page.getByRole('button', { name: /^(Pin|Unpin) view$/ });
      expect(await pinButtons.count()).toBeGreaterThanOrEqual(chipCount);
      for (let index = 0; index < await pinButtons.count(); index += 1) {
        await expect(pinButtons.nth(index)).toBeVisible();
      }
      await expect(manage).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await page.getByRole('button', { name: /^Hide views/ }).click();
      await expect(chips.first()).toBeHidden();
    });
  }
}
