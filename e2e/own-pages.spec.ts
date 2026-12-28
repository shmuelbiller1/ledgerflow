import { test, expect } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';

// OR-11: Reports → My pages (report 'my-pages', view 'OwnPagesView'): a page put together here is still there after a reload.
for (const width of [1280, 390]) {
  test(`a page of one's own is kept at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => { localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true'); localStorage.setItem('ledgerflow-cookie-consent', 'accepted'); });
    await installSmallSample(page);
    await page.goto('/?report=my-pages#reports');
    const main = page.locator('#main-content');
    await main.getByRole('button', { name: 'New page' }).first().click({ timeout: 20_000 });
    await main.getByLabel('Name of the page').fill('Morning look');
    await main.getByRole('button', { name: 'Save page' }).click();
    await expect(main.getByText('Morning look').first()).toBeVisible();
    await page.reload();
    await expect(page.locator('#main-content').getByText('Morning look').first()).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}
