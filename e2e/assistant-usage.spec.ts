import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

test('G-27: recent assistant turns show the server cost and never imply an unknown price is free', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen: string[] = [];
  const { errors } = await mountJourney(page, {
    workspaceId: 'usage-journey', ledger: {}, mounts: [{ module: '/src/components/platform/settings/RecentAssistantTurns.tsx' }],
    api: request => {
      seen.push(request.url);
      if (request.url.includes('/usage/assistant-turns?')) return { json: { turns: [
        { at: '2026-12-06T12:00:00Z', path: 'model', model: 'model-a', steps: 2, costCents: null, providerCostCents: 0.5, chargedCredits: null, ok: true },
        { at: '2026-12-06T11:00:00Z', path: 'code', model: null, steps: 0, costCents: 0, providerCostCents: null, chargedCredits: 0, ok: true },
      ] } };
      return null;
    },
  });
  await expect(page.getByRole('button', { name: 'Show recent turns' })).toBeVisible();
  expect(seen).toHaveLength(0);
  await page.getByRole('button', { name: 'Show recent turns' }).click();
  const table = page.getByRole('table', { name: 'Recent assistant turns' });
  const rows = table.getByRole('row');
  await expect(rows.nth(1)).toContainText('Not priced yet');
  await expect(rows.nth(1)).toContainText('model-a');
  await expect(rows.nth(2)).toContainText('Code');
  await expect(rows.nth(2)).toContainText('0');
  expect(seen.filter(url => url.includes('/usage/assistant-turns?'))).toHaveLength(1);
  const widths = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect(errors).toEqual([]);
});
