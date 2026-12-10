import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

// The browser database is stubbed; a separate PostgreSQL test verifies direct-read RLS.
for (const [name, module, collection, type, tab, label, data] of [
  ['estimate', '/src/components/sales/EstimatesView.tsx', 'estimates', 'estimate', 'estimates', 'EST-27', { number: 'EST-27', customerName: 'Jade' }],
  ['purchase order', '/src/components/purchases/PurchaseOrdersView.tsx', 'purchaseOrders', 'purchaseOrder', 'purchase-orders', 'PO-27', { poNumber: 'PO-27', vendorName: 'Jade', items: [], receipts: [] }],
  ['payment', '/src/components/finance/PaymentsView.tsx', 'payments', 'payment', 'payments', 'PAY-27', { number: 'PAY-27', contactName: 'Jade' }],
  ['credit note', '/src/components/finance/CreditNotesView.tsx', 'creditNotes', 'creditNote', 'credit-notes', 'CR-27', { number: 'CR-27', customerName: 'Jade' }],
  ['vendor credit', '/src/components/finance/CreditNotesView.tsx', 'vendorCredits', 'vendorCredit', 'credit-notes', 'VC-27', { number: 'VC-27', vendorName: 'Jade' }],
  ['asset', '/src/components/assets/FixedAssetsView.tsx', 'fixedAssets', 'asset', 'assets', 'Equipment', { name: 'Equipment', assetTag: 'AT-27' }],
  ['loan', '/src/components/finance/LoansView.tsx', 'loans', 'loan', 'loans', 'Lender', { lender: 'Lender', reference: 'LOAN-27' }],
  ['journal entry', '/src/components/ledger/TwoLensesLedger.tsx', 'journalEntries', 'journalEntry', 'ledger', 'Adjusting entry', { description: 'Adjusting entry', date: '2026-01-02' }],
  ['document', '/src/components/forensics/Vault.tsx', 'documents', 'document', 'vault', 'Receipt', { name: 'Receipt', mimeType: 'application/pdf' }],
  ['period', '/src/components/finance/FiscalPeriodManager.tsx', 'periods', 'period', 'fiscal-periods', '2026-01', { periodId: '2026-01', status: 'open' }],
  ['reconciliation', '/src/components/ledger/Reconciliation.tsx', 'reconciliations', 'reconciliation', 'reconciliation', 'January statement', { statementDate: 'January statement', status: 'completed' }],
  ['stock move', '/src/components/inventory/Inventory.tsx', 'stockMoves', 'stockMove', 'inventory', 'Chair', { itemName: 'Chair', kind: 'purchase' }],
  ['budget', '/src/components/planning/BudgetManager.tsx', 'budgets', 'budget', 'budgets', '2026 budget', { targetId: '2026 budget', targetType: 'project', period: '2026' }],
  ['tax code', '/src/components/finance/TaxManager.tsx', 'taxRates', 'taxRate', 'taxes', 'Sales tax', { name: 'Sales tax', type: 'Sales', rate: 0.05 }],
] as const) {
  test(`${name}: Flo link opens the live record at phone width`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const workspaceId = 'flo-other-phone';
    const { errors, requests } = await mountJourney(page, { workspaceId, role: 'viewer', ledger: {}, mounts: [
      { module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: { message: { id: 1, role: 'assistant', text: 'Here is the record.', links: [{ type, id: 'r1', label }] } } },
      { module },
    ] });
    await page.route(`**/rest/v1/${collection}**`, route => route.fulfill({ json: new URL(route.request().url()).searchParams.has('id') ? [{ id: 'r1', data: { workspaceId, ...data } }] : [] }));
    const link = page.getByRole('link', { name: `Open ${label} in a new tab` });
    await expect(link).toHaveAttribute('target', '_blank');
    const href = await link.getAttribute('href');
    expect(href).toContain(`#${tab}/${type}/r1`);
    await page.evaluate(hash => { window.location.hash = hash; }, href!.slice(href!.indexOf('#')));
    await expect(page.getByRole('heading', { name: `Linked ${name}` }), JSON.stringify(errors)).toBeVisible();
    await expect(page.getByText('This is a read-only live record.', { exact: false })).toBeVisible();
    const width = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
    expect(width.body).toBeLessThanOrEqual(width.viewport);
    expect(errors).toEqual([]);
    expect(requests).toEqual([]);
  });
}

test('desktop payment: retry, explicit JPY figure and back to list', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const workspaceId = 'flo-desktop-retry';
  const { errors, requests } = await mountJourney(page, { workspaceId, role: 'viewer', ledger: {}, mounts: [
    { module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: { message: { id: 1, role: 'assistant', text: 'Here is the payment.', links: [{ type: 'payment', id: 'p1', label: 'PAY-9' }] } } },
    { module: '/src/components/finance/PaymentsView.tsx' },
  ] });
  let attempts = 0;
  await page.route('**/rest/v1/payments**', route => {
    if (!new URL(route.request().url()).searchParams.has('id')) return route.fulfill({ json: [] });
    attempts++;
    return attempts === 1 ? route.fulfill({ status: 500, json: { message: 'Offline' } })
      : route.fulfill({ json: [{ id: 'p1', data: { workspaceId, number: 'PAY-9', currency: 'JPY', amountCents: 1234 } }] });
  });
  const href = await page.getByRole('link', { name: 'Open PAY-9 in a new tab' }).getAttribute('href');
  await page.evaluate(hash => { window.location.hash = hash; }, href!.slice(href!.indexOf('#')));
  await expect(page.getByText('The linked payment could not be checked.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Linked payment' })).toBeVisible();
  await expect(page.getByText('JPY 1,234')).toBeVisible();
  expect(attempts).toBeGreaterThanOrEqual(2);
  await page.getByRole('button', { name: 'Back to list' }).click();
  await expect(page.getByRole('heading', { name: 'Linked payment' })).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toContain('/payment/p1');
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});

test('phone recent records show a scoped name without loading a whole collection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const workspaceId = 'flo-recent-phone';
  const { errors, requests } = await mountJourney(page, { workspaceId, role: 'viewer', ledger: {}, mounts: [
    { module: '/src/components/layout/CommandPalette.tsx', props: { isOpen: true } },
  ] });
  const reads: string[] = [];
  await page.route('**/rest/v1/payments**', route => {
    reads.push(route.request().url());
    return route.fulfill({ json: new URL(route.request().url()).searchParams.has('id')
      ? [{ id: 'p1', data: { workspaceId, number: 'PAY-27' } }] : [] });
  });
  await page.evaluate(async () => {
    const { useRecentRecordsStore } = await import('/src/stores/useRecentRecordsStore.ts');
    useRecentRecordsStore.setState({ records: [{ type: 'payment', id: 'p1' }] });
  });
  await expect(page.getByRole('button', { name: /Payment PAY-27/ })).toBeVisible();
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(url => new URL(url).searchParams.has('id'))).toBe(true);
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});
