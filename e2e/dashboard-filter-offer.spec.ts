import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * FILTERS: the filter Flo offers in the chat is applied to the dashboard only when the person presses
 * Show it on the dashboard, and "back to normal" clears it again. The dashboard is not reloaded: the card
 * fires `lf-dashboard-filter` and the page re-reads the stored filter.
 */
for (const width of [1280, 390]) test(`a filter Flo offers is applied to the dashboard by the person, and cleared again at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  let turn = 0;
  const { errors } = await mountJourney(page, {
    workspaceId: 'dashboard-filter-browser',
    ledger: {},
    mounts: [
      { module: '/src/components/dashboard/DashboardWidgets.tsx' },
      { module: '/src/components/intelligence/FloatingAssistant.tsx' },
    ],
    api: ({ url }) => {
      if (url.endsWith('/assistant/turn')) {
        turn += 1;
        return { json: turn === 1
          ? {
            status: 'success', answer: 'Here is a filter for the last quarter.', path: 'model', model: 'example-model',
            dashboardFilter: {
              filter: { range: 'quarter', labels: 'property=H1', accountIds: ['bank'], accounts: [{ id: 'bank', name: 'Business bank' }] },
              period: { startDate: '2026-07-01', endDate: '2026-09-30' },
              follows: ['cash', 'profit'], cannotNarrow: ['owedToYou', 'youOwe'],
            },
          }
          : {
            status: 'success', answer: 'Back to the whole books.', path: 'model', model: 'example-model',
            dashboardFilter: {
              clear: true,
              filter: { range: 'month', labels: null, accountIds: [], accounts: [] },
              period: { startDate: '2026-09-01', endDate: '2026-09-30' },
              follows: ['cash', 'owedToYou', 'youOwe', 'profit'], cannotNarrow: [],
            },
          } };
      }
      return null;
    },
  });

  await expect(page.getByRole('region', { name: 'Dashboard widgets' })).toBeVisible({ timeout: 20_000 });
  // the assistant panel opens from Ask Flo; the first question starts the draft chat
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByLabel('Your question').fill('Filter the dashboard to last quarter for the business bank account.');
  await panel.getByRole('button', { name: 'Send question' }).click();

  const offer = page.getByTestId('flo-dashboard-filter-offer');
  await expect(offer.getByTestId('flo-dashboard-filter-title')).toHaveText('Flo offers a dashboard filter');
  await expect(offer).toBeVisible();
  await expect(offer).toContainText('2026-07-01');
  await expect(offer).toContainText('Business bank');
  await expect(offer).toContainText('Follows the filter: Cash, Profit');
  await expect(offer).toContainText('Cannot be narrowed: Owed to you, You owe');
  // nothing is applied before the person presses the button
  await expect(page.getByTestId('dashboard-filter-showing')).toHaveCount(0);

  await page.getByTestId('flo-dashboard-filter-apply').click();
  await expect(page.getByTestId('flo-dashboard-filter-done')).toContainText('never the books');
  const showing = page.getByTestId('dashboard-filter-showing');
  await expect(showing).toBeVisible();
  await expect(showing).toContainText('property=H1');
  await expect(showing).toContainText('Business bank');

  // back to normal: a second offer that clears the filter the person has in this browser
  await panel.getByLabel('Your question').fill('Back to normal on the dashboard.');
  await panel.getByRole('button', { name: 'Send question' }).click();
  const clear = page.getByTestId('flo-dashboard-filter-offer').last();
  await expect(clear.getByTestId('flo-dashboard-filter-title')).toBeVisible();
  await expect(clear).toContainText('The whole books again');
  await clear.getByTestId('flo-dashboard-filter-apply').click();
  await expect(showing).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('lf_dashboard_filter_v1:journey-user:dashboard-filter-browser'))).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
