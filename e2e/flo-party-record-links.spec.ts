import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

const workspaceId = 'flo-party-phone';
for (const [type, collection, id, name, tab] of [
  ['customer', 'customers', 'c-1', 'Acme Customer', 'sales'],
  ['vendor', 'vendors', 'v-1', 'Paper Vendor', 'purchases'],
] as const) {
  test(`FLO-11 ${type}: answer link and record page at phone width`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, {
      workspaceId,
      ledger: { [collection]: [{ id, workspaceId, uid: 'journey-user', name }] },
      mounts: [
        { module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: { message: { id: 1, role: 'assistant', text: 'Here is the record.', links: [{ type, id, label: name }] } } },
        { module: type === 'customer' ? '/src/components/sales/Sales.tsx' : '/src/components/purchases/Purchases.tsx' },
      ],
    });
    const link = page.getByRole('link', { name: `Open ${name} in a new tab` });
    await expect(link).toHaveAttribute('target', '_blank');
    const href = await link.getAttribute('href');
    expect(href).toMatch(new RegExp(`#${tab}/${type}/${id}$`));
    // The fixture does not bootstrap a second app tab; deliver the same hash in this tab.
    await page.evaluate(hash => { window.location.hash = hash; }, href!.slice(href!.indexOf('#')));
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    const dimensions = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
    await page.getByRole('button', { name: type === 'customer' ? 'Back to Customers' : 'Back to Vendors' }).click();
    await expect(page.getByRole('heading', { name, level: 1 })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('R-8: capped party-transaction preview disables CSV at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mountJourney(page, { workspaceId, ledger: {}, mounts: [{ module: '/src/components/reporting/TransactionsByCustomerView.tsx' }] });
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  await page.evaluate(async () => {
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
    useLedgerStore.setState({ truncatedCollections: { invoices: true } });
  });
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  await expect(page.getByText('No matching transactions are in the loaded preview. The list is incomplete; CSV export is disabled.')).toBeVisible();
  const widths = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, body: document.body.scrollWidth }));
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);
  expect(errors).toEqual([]);
});
