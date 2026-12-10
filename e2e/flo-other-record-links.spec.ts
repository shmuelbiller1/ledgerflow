import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

// The browser database is stubbed; a separate PostgreSQL test verifies direct-read RLS.
for (const [name, module, collection, type, tab, label, data] of [
  ['estimate', '/src/components/sales/EstimatesView.tsx', 'estimates', 'estimate', 'estimates', 'EST-27', { number: 'EST-27', customerName: 'Jade' }],
  ['purchase order', '/src/components/purchases/PurchaseOrdersView.tsx', 'purchaseOrders', 'purchaseOrder', 'purchase-orders', 'PO-27', { poNumber: 'PO-27', vendorName: 'Jade', items: [], receipts: [] }],
  ['payment', '/src/components/finance/PaymentsView.tsx', 'payments', 'payment', 'payments', 'PAY-27', { number: 'PAY-27', contactName: 'Jade' }],
  ['vendor credit', '/src/components/finance/CreditNotesView.tsx', 'vendorCredits', 'vendorCredit', 'credit-notes', 'VC-27', { number: 'VC-27', vendorName: 'Jade' }],
  ['asset', '/src/components/assets/FixedAssetsView.tsx', 'fixedAssets', 'asset', 'assets', 'Equipment', { name: 'Equipment', assetTag: 'AT-27' }],
  ['loan', '/src/components/finance/LoansView.tsx', 'loans', 'loan', 'loans', 'Lender', { lender: 'Lender', reference: 'LOAN-27' }],
  ['journal entry', '/src/components/ledger/TwoLensesLedger.tsx', 'journalEntries', 'journalEntry', 'ledger', 'Adjusting entry', { description: 'Adjusting entry', date: '2026-01-02' }],
  ['document', '/src/components/forensics/Vault.tsx', 'documents', 'document', 'vault', 'Receipt', { name: 'Receipt', mimeType: 'application/pdf' }],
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
