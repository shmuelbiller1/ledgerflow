import { test, expect } from '@playwright/test';
import { installSmallSample } from './helpers/sampleFixture';

test('new bill offers receipt email staging without expanding the purchases header', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'essential');
  });
  await installSmallSample(page, false);
  await page.goto('/#purchases');
  await page.getByRole('button', { name: 'Record Bill', exact: true }).click();
  const bill = page.getByRole('dialog', { name: 'Record New Bill', exact: true });
  await expect(bill).toBeVisible();
  await bill.getByRole('button', { name: 'Receipt inbox', exact: true }).click();
  const inbox = page.getByRole('dialog', { name: /Receipt.*inbox/i });
  await expect(inbox).toBeVisible();
  await expect(inbox.getByRole('button', { name: /Parse|Read|Extract/i }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(inbox).toBeHidden();
  await expect(bill).toBeVisible();
  await expect(bill.getByRole('button', { name: 'Receipt inbox', exact: true })).toBeFocused();
});
