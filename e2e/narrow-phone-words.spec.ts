import { expect, test } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';

// A 320 px screen (a small phone, or 400% zoom): no button's words may run out of the button and over
// the next one, and the page itself may not scroll sideways.
const PAGES = ['transactions', 'ledger', 'api-hub', 'architecture', 'settings/appearance', 'settings/team', 'purchase-orders/purchaseOrder/new', 'sales/invoice/new'];

for (const id of PAGES) {
  test(`words stay inside their buttons on a 320 px screen: ${id}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    });
    await installSmallSample(page);
    await page.goto(`/#${id}`);
    await expect(id.endsWith('/new') ? page.getByRole('dialog') : page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => {
      const found: string[] = [];
      const root = document.querySelector('[role="dialog"]') ?? document.querySelector('#main-content')!;
      for (const button of root.querySelectorAll<HTMLElement>('button')) {
        // cells of the transaction table have their own column widths and scroll with the table
        if (!button.clientWidth || button.closest('[data-testid="tx-header"], [data-inline-edit]') || getComputedStyle(button).overflowX !== 'visible') continue;
        if (button.scrollWidth > button.clientWidth + 3) found.push(button.textContent!.trim());
      }
      if (document.documentElement.scrollWidth > window.innerWidth) found.push('the page scrolls sideways');
      return found;
    }), { timeout: 15_000 }).toEqual([]);
  });
}
