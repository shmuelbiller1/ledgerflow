import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

test('N-1 first-week checklist fits desktop and mobile and records the report visit', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const workspaceId = 'n1-e2e';
  const { errors } = await mountJourney(page, {
    workspaceId,
    ledger: { accounts: [], customers: [], invoices: [], payments: [] },
    mounts: [{ module: '/src/components/dashboard/FirstWeekChecklist.tsx' }],
  });

  const checklist = page.getByRole('region', { name: 'Set up your books, step by step' });
  await expect(checklist).toBeVisible();
  // new books: the first question and the open list; the owner sees two steps more than others (accounts, opening balances)
  await expect(checklist.getByRole('heading', { name: 'What do you want to do?' })).toBeVisible();
  await expect(checklist.getByText('Setup: 0 of 8 done — Hide')).toBeVisible();
  await expect(checklist.getByRole('listitem')).toHaveCount(8);
  await checklist.locator('summary').click();
  await expect(checklist.getByText('Setup: 0 of 8 done — Show')).toBeVisible();
  await checklist.locator('summary').click();
  await expect(checklist.getByRole('listitem')).toHaveCount(8);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const button of await checklist.getByRole('button').all()) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      expect(box, 'every checklist action has a visible box').not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }

  await checklist.getByRole('button', { name: 'Open profit and loss' }).click();
  expect(await page.evaluate(async () => (await import('/src/stores/useUIStore.ts')).useUIStore.getState().activeReportTab)).toBe('pnl');
  expect(await page.evaluate(() => localStorage.getItem('lf_first_week_v1:journey-user:n1-e2e:pnl'))).toBe('visited');

  await checklist.getByRole('button', { name: 'Hide the setup list' }).click();
  await expect(page.getByRole('region', { name: 'Set up your books, step by step' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
