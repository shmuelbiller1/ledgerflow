import { test, expect, type Locator, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

// H-13: keyboard access to two records and their row actions, including dialog focus return.
// PDF requests are stubbed: this exercises the list/preview interaction, not PDF correctness.
test.use({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate(el => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

async function previewAndReturn(page: Page, opener: Locator, title: string) {
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
}

/** Visit every enabled, visible native control in the row in DOM/Tab order. */
async function visitRow(page: Page, row: Locator, previewLabel: string, title: string) {
  await expect(row.getByRole('button', { name: previewLabel, exact: true })).toHaveCount(1);
  const controls = row.locator('button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
  for (const control of await controls.all()) {
    if (!await control.isVisible() || await control.getAttribute('tabindex') === '-1') continue;
    await tabTo(page, control);
    if (await control.getAttribute('aria-label') === previewLabel) await previewAndReturn(page, control, title);
  }
}

const workspaceId = 'kbd-orders-estimates';
const identity = { uid: 'journey-user', workspaceId };
const estimates = ['EST-1', 'EST-2'].map((number, i) => ({
  ...identity, id: `est-${i}`, number, customerId: 'customer-1', customerName: 'Acme', date: '2026-12-01',
  expiryDate: '2026-12-31', amountCents: 10000, currency: 'USD', status: 'draft',
}));
const orders = ['PO-1', 'PO-2'].map((poNumber, i) => ({
  ...identity, id: `po-${i}`, poNumber, vendorId: 'vendor-1', vendorName: 'Parts', issueDate: '2026-12-01',
  status: 'approved', currency: 'USD', totalAmountCents: 10000, createdAt: `2026-12-0${2 - i}T12:00:00Z`,
  items: [{ id: `line-${i}`, description: `Item ${i + 1}`, quantity: 1, unitPriceCents: 10000, totalCents: 10000 }],
}));

async function stubPdf(page: Page) {
  await page.route('**/api/v1/documents/**/pdf?**', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' }));
}

test('H-13 estimates: Tab visits both previews and their next actions, Escape returns to the opener', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await mountJourney(page, { workspaceId, ledger: { estimates, customers: [{ ...identity, id: 'customer-1', name: 'Acme' }] }, mounts: [{ module: '/src/components/sales/EstimatesView.tsx' }] });
  await stubPdf(page);
  const table = page.getByRole('table', { name: 'Estimates', exact: true });
  await expect(table).toBeVisible();
  await page.getByRole('region', { name: 'Estimates table' }).focus();
  for (const number of ['EST-1', 'EST-2']) {
    const row = table.locator('tbody tr').filter({ hasText: number });
    await expect(row).toHaveCount(1);
    await visitRow(page, row, `Preview PDF for estimate ${number}`, `Estimate ${number}`);
  }
  expect(errors).toEqual([]);
});

test('H-13 purchase orders: Tab visits both row controls and previews, Escape returns to the opener', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await mountJourney(page, { workspaceId, ledger: { vendors: [{ ...identity, id: 'vendor-1', name: 'Parts' }] }, mounts: [] });
  await page.route('**/rest/v1/purchaseOrders**', route => route.fulfill({ json: orders.map(order => ({ id: order.id, workspace_id: workspaceId, data: order })) }));
  await stubPdf(page);
  await page.evaluate(async () => {
    await (window as unknown as { __journeyRender: (mounts: unknown[]) => Promise<void> }).__journeyRender([{ module: '/src/components/purchases/PurchaseOrdersView.tsx' }]);
  });
  const table = page.getByRole('table', { name: 'Purchase orders', exact: true });
  await expect(table).toBeVisible();
  await page.getByRole('region', { name: 'Purchase orders', exact: true }).focus();
  for (const number of ['PO-1', 'PO-2']) {
    const row = table.locator('tbody tr').filter({ hasText: number });
    await expect(row).toHaveCount(1);
    await visitRow(page, row, `PDF of ${number}`, `Purchase order ${number}`);
  }
  expect(errors).toEqual([]);
});

test('H-13 purchase order line: Escape cancels an edit and returns focus without writing', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors, requests } = await mountJourney(page, { workspaceId, ledger: { vendors: [{ ...identity, id: 'vendor-1', name: 'Parts' }] }, mounts: [] });
  const writes: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/rest/v1/purchaseOrders') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route('**/rest/v1/purchaseOrders**', route => route.fulfill({ json: orders.map(order => ({ id: order.id, workspace_id: workspaceId, data: order })) }));
  await page.evaluate(async () => {
    await (window as unknown as { __journeyRender: (mounts: unknown[]) => Promise<void> }).__journeyRender([{ module: '/src/components/purchases/PurchaseOrdersView.tsx' }]);
  });
  const opener = page.getByRole('button', { name: 'Lines of PO-1', exact: true });
  await page.getByRole('region', { name: 'Purchase orders table' }).focus();
  await tabTo(page, opener);
  await page.keyboard.press('Enter');
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  const lines = page.getByRole('table', { name: 'Lines of PO-1', exact: true });
  const edit = lines.getByRole('button', { name: /Edit Item on PO-1.*Item 1/ });
  await tabTo(page, edit);
  await page.keyboard.press('Enter');
  const input = lines.getByRole('combobox', { name: 'Item on PO-1', exact: true });
  await expect(input).toBeFocused();
  await input.fill('A discarded change');
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await expect(edit).toContainText('Item 1');
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  expect(writes).toEqual([]);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});
