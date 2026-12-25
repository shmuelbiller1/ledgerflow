import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * P4.4 (role visibility) and P2-13 (phone 390): a viewer reads the books and never meets a
 * write control; a bookkeeper still gets the same write controls. The Intercompany filter fits
 * a 390 px phone. No live site is used: seeded fictional ledger in the local app.
 */
const WS = 'p42-p44';
const accounts = [
  { id: 'cash', uid: 'owner-uid', workspaceId: WS, code: '1000', name: 'Cash', type: 'asset', category: 'Cash', balanceCents: 100000 },
  { id: 'rev', uid: 'owner-uid', workspaceId: WS, code: '4000', name: 'Sales', type: 'income', category: 'Revenue', balanceCents: 0 },
  { id: 'exp', uid: 'owner-uid', workspaceId: WS, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses', balanceCents: 0 },
];
const customers = [{ id: 'c1', uid: 'owner-uid', workspaceId: WS, name: 'Fern & Co', status: 'active', email: 'fern@example.test', balanceCents: 1200 }];
const vendors = [{ id: 'v1', uid: 'owner-uid', workspaceId: WS, name: 'Harbor Paper', status: 'active', email: 'harbor@example.test', balanceCents: 500 }];
const invoices = [{ id: 'i1', uid: 'owner-uid', workspaceId: WS, number: 'INV-1', customerId: 'c1', customerName: 'Fern & Co', date: '2026-11-01', dueDate: '2026-11-30', status: 'sent', amountCents: 1200, currency: 'USD', items: [{ description: 'Work', quantity: 1, unitPrice: 1200, amountCents: 1200 }] }];
const bills = [{ id: 'b1', uid: 'owner-uid', workspaceId: WS, number: 'B-1', vendorId: 'v1', vendorName: 'Harbor Paper', date: '2026-11-02', dueDate: '2026-12-02', status: 'pending', amountCents: 500, currency: 'USD', splits: [{ accountId: 'exp', amountCents: 500, description: 'Paper' }] }];
const transactions = [{ id: 't1', uid: 'owner-uid', workspaceId: WS, date: '2026-11-03', description: 'Paper purchase', totalAmountCents: 500, currency: 'USD', status: 'posted', type: 'expense', lines: [{ accountId: 'exp', accountName: 'Office expense', amountCents: 500 }, { accountId: 'cash', accountName: 'Cash', amountCents: -500 }] }];
const purchaseOrders = [{ id: 'po1', uid: 'owner-uid', workspaceId: WS, poNumber: 'PO-1', vendorId: 'v1', vendorName: 'Harbor Paper', issueDate: '2026-11-04', status: 'approved', currency: 'USD', items: [], totalAmountCents: 0 }];
const projects = [{ id: 'p1', uid: 'owner-uid', workspaceId: WS, name: 'Harbor rollout', status: 'active' }];
const ledger = { accounts, customers, vendors, invoices, bills, transactions, purchaseOrders, projects };

const viewerScreens: Array<{ name: string; module: string; forbidden: string[] }> = [
  { name: 'sales', module: '/src/components/sales/Sales.tsx', forbidden: ['Add Invoice', 'Add Customer'] },
  { name: 'purchases', module: '/src/components/purchases/Purchases.tsx', forbidden: ['Record Bill', 'Add Vendor'] },
  { name: 'banking', module: '/src/components/banking/Banking.tsx', forbidden: ['Money in', 'Money out', 'Transfer Funds', 'Make deposit', 'Connect Bank'] },
  { name: 'transactions', module: '/src/components/ledger/TransactionGrid.tsx', forbidden: ['New Entry', 'Create new entry'] },
  { name: 'purchase-orders', module: '/src/components/purchases/PurchaseOrdersView.tsx', forbidden: ['New purchase order'] },
  { name: 'inventory', module: '/src/components/inventory/Inventory.tsx', forbidden: ['Add item'] },
  { name: 'projects', module: '/src/components/projects/Projects.tsx', forbidden: ['New project', 'Initialize project'] },
  { name: 'estimates', module: '/src/components/sales/EstimatesView.tsx', forbidden: ['New Estimate'] },
];

for (const screen of viewerScreens) {
  test(`viewer sees no write controls on ${screen.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountJourney(page, { workspaceId: WS, role: 'viewer', ownerUid: 'owner-uid', ledger, mounts: [{ module: screen.module }], api: () => ({ json: {} }) });
    for (const name of screen.forbidden) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
  });
}

const writerScreens: Array<{ name: string; module: string; control: string }> = [
  { name: 'sales', module: '/src/components/sales/Sales.tsx', control: 'Add Invoice' },
  { name: 'transactions', module: '/src/components/ledger/TransactionGrid.tsx', control: 'Create new entry' },
  { name: 'banking', module: '/src/components/banking/Banking.tsx', control: 'Money in' },
];
for (const screen of writerScreens) {
  test(`bookkeeper keeps the write controls on ${screen.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountJourney(page, { workspaceId: WS, role: 'bookkeeper', ownerUid: 'owner-uid', ledger, mounts: [{ module: screen.module }], api: () => ({ json: {} }) });
    await expect(page.getByRole('button', { name: screen.control, exact: true })).toBeEnabled();
  });
}

test('Intercompany filter fits a 390px phone with no sideways page scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountJourney(page, { workspaceId: WS, role: 'owner', ledger: { accounts }, mounts: [{ module: '/src/components/finance/IntercompanyManager.tsx' }], api: () => ({ json: {} }) });
  await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const inputs = await page.locator('input').evaluateAll(els => els.filter(el => el.getBoundingClientRect().width > 0).map(el => ({ left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right })));
  expect(inputs.length).toBeGreaterThan(0);
  for (const box of inputs) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(391);
  }
});
