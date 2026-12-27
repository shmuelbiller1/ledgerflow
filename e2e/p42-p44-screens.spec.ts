import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';
import { installFinalQueueBooks } from './helpers/finalQueueBooks';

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

/**
 * P4.5 reports walk: Reports home, report picker and period filter, trial balance, general ledger
 * and customer/vendor statements at 390 and 1280, light and dark, with empty, one row, many
 * rows, long text, loading/refused server calls and a refused date range. Seeded fictional rows
 * in the local app only. Screens already walked in #1904 (P&L, balance sheet, A/R and A/P aging
 * and their date pickers) are not repeated here.
 */
const glModule = '/src/components/ledger/GeneralLedgerView.tsx';
const statementModule = '/src/components/reporting/StatementView.tsx';
const reportsWalkViewports = [{ width: 1280, height: 900 }, { width: 390, height: 844 }] as const;

async function guestReports(page: import('@playwright/test').Page) {
  await installFinalQueueBooks(page);
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'essential');
    localStorage.setItem('lf_theme', 'light');
    localStorage.setItem('lf_language', 'en');
  });
}

async function expectNoSidewaysPage(page: import('@playwright/test').Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

test('P4.5 reports walk: Reports home, picker and period filter fit 390 and 1280 light and dark; trial balance downloads name the report and its totals match', async ({ page }) => {
  test.setTimeout(150_000);
  await guestReports(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?report=trial-balance&start=2026-01-01&end=2026-12-31&cmp=none#reports');
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible({ timeout: 45000 });
  await expect(page.locator('[data-report-view="trial-balance"]')).toBeVisible({ timeout: 45000 });

  // a shared link with its own dates is a custom range: no preset claims to be selected
  const period = page.getByRole('region', { name: 'Report period', exact: true });
  const month = period.getByRole('button', { name: 'Month', exact: true });
  const quarter = period.getByRole('button', { name: 'Quarter', exact: true });
  const year = period.getByRole('button', { name: 'Year', exact: true });
  for (const preset of [month, quarter, year]) await expect(preset).toHaveAttribute('aria-pressed', 'false');
  await month.click();
  await expect(month).toHaveAttribute('aria-pressed', 'true');
  await expect(quarter).toHaveAttribute('aria-pressed', 'false');
  await expect(page).toHaveURL(/[?&]t=month/);
  await expect.poll(() => new URL(page.url()).searchParams.get('start')).toBeNull();

  // report picker: no match says so; choosing a report opens it
  await page.getByRole('navigation', { name: 'Report pages' }).locator('summary').click();
  const search = page.getByLabel('Search reports', { exact: true });
  await search.fill('zzzz-no-report');
  await expect(page.getByText('No reports match. Clear the search to see all reports.', { exact: true })).toBeVisible();
  await search.fill('general ledger');
  await page.getByLabel('Choose report', { exact: true }).selectOption('general-ledger');
  await expect(page.locator('[data-report-view="general-ledger"]')).toBeVisible({ timeout: 45000 });

  // many rows on the trial balance; the download buttons say which report they download; both totals match
  await page.goto('/?report=trial-balance&start=2026-01-01&end=2026-12-31&cmp=none#reports');
  const tb = page.locator('[data-report-view="trial-balance"]');
  await expect(tb).toBeVisible({ timeout: 45000 });
  const csv = tb.getByRole('button', { name: 'Download CSV — Trial Balance', exact: true });
  const excel = tb.getByRole('button', { name: 'Export to Excel — Trial Balance', exact: true });
  await expect(csv).toBeVisible();
  await expect(excel).toBeVisible();
  expect(await tb.locator('tbody tr').count()).toBeGreaterThan(10);
  const totals = await tb.evaluate(el => [...el.querySelectorAll('*')]
    .filter(node => node.children.length === 0 && /^total (debits|credits)$/i.test((node.textContent || '').trim()))
    .map(node => ({ label: (node.textContent || '').trim(), value: (node.parentElement?.textContent || '').replace(/[^0-9.,-]/g, '') })));
  expect(totals.map(row => row.label.toLowerCase()).sort()).toEqual(['total credits', 'total debits']);
  expect(totals[0].value).not.toBe('');
  expect(totals[0].value).toBe(totals[1].value);

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(t => { localStorage.setItem('lf_theme', t); document.documentElement.className = t; }, theme);
    for (const viewport of reportsWalkViewports) {
      await page.setViewportSize(viewport);
      await expectNoSidewaysPage(page);
    }
  }
});

test('P4.5 reports walk: general ledger search no-match keeps a message and a clear button, a missing category leaves no stray bullet, and an empty chart says so', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const glAccounts = [
    { id: 'dep', uid: 'owner-uid', workspaceId: WS, code: '1550', name: 'Accumulated Depreciation', type: 'asset', category: '', openingBalanceCents: -70000 },
    { id: 'cash', uid: 'owner-uid', workspaceId: WS, code: '1000', name: 'Operating checking', type: 'asset', category: 'Cash', openingBalanceCents: 100000 },
  ];
  const glTransactions = [{
    id: 'tx-gl-1', uid: 'owner-uid', workspaceId: WS, date: '2026-03-01', type: 'expense', status: 'posted', currency: 'USD', totalAmountCents: 5000,
    description: 'A very long general ledger description that should wrap or scroll without pushing the page sideways and still stay readable',
    lines: [
      { accountId: 'cash', accountName: 'Operating checking', amountCents: -5000 },
      { accountId: 'dep', accountName: 'Accumulated Depreciation', amountCents: 5000 },
    ],
  }];
  // the report server answers with an error: the screen keeps its figures from the loaded entries
  const first = await mountJourney(page, {
    workspaceId: WS, ledger: { accounts: glAccounts, transactions: glTransactions }, mounts: [{ module: glModule, props: { startDate: '2026-01-01', endDate: '2026-12-31' } }],
    api: () => ({ status: 500, json: { status: 'error', message: 'Refused: the general ledger is unavailable.' } }),
  });
  await expect(page.getByRole('heading', { name: 'General Ledger', exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('Accumulated Depreciation', { exact: true })).toBeVisible();
  await expect(page.locator('#general-ledger-sheet')).not.toContainText('• )');
  await expect(page.getByText(/^\(asset\)$/i)).toBeVisible();

  const search = page.getByLabel('Search GL accounts', { exact: true });
  await search.fill('zzzz-no-account');
  await expect(page.getByText('No accounts match your search', { exact: true })).toBeVisible();
  await expect(page.locator('#general-ledger-sheet tbody tr')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByText('Accumulated Depreciation', { exact: true })).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(t => { localStorage.setItem('lf_theme', t); document.documentElement.className = t; }, theme);
    for (const viewport of reportsWalkViewports) {
      await page.setViewportSize(viewport);
      await expectNoSidewaysPage(page);
    }
  }
  expect(first.errors).toEqual([]);

  const empty = await mountJourney(page, {
    workspaceId: WS, ledger: { accounts: [], transactions: [] }, mounts: [{ module: glModule, props: { startDate: '2026-01-01', endDate: '2026-12-31' } }],
  });
  await expect(page.getByRole('heading', { name: 'General Ledger', exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('No accounts found', { exact: true })).toBeVisible();
  await expect(page.getByText(/Set up the chart of accounts/)).toBeVisible();
  expect(empty.errors).toEqual([]);
});

test('P4.5 reports walk: customer and vendor statement toggles say which is selected, the phone-wide table is keyboard reachable, the skip target exists, a backwards range is refused and long text fits', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const longCustomer = 'A customer with a very long legal name that wraps on a phone and stays readable in the statement header and select';
  const journey = await mountJourney(page, {
    workspaceId: WS,
    ledger: {
      accounts,
      customers: [{ id: 'c1', uid: 'owner-uid', workspaceId: WS, name: longCustomer, status: 'active', email: 'long@example.test' }],
      vendors: [{ id: 'v1', uid: 'owner-uid', workspaceId: WS, name: 'Harbor Paper', status: 'active', email: 'harbor@example.test' }],
      invoices: [
        { ...invoices[0], id: 'i1', customerId: 'c1', customerName: longCustomer, number: 'INV-1', date: '2026-11-01', amountCents: 1200 },
        { ...invoices[0], id: 'i2', customerId: 'c1', customerName: longCustomer, number: 'INV-2', date: '2026-11-15', amountCents: 3400 },
      ],
      bills: [{ ...bills[0], id: 'b1', vendorId: 'v1', vendorName: 'Harbor Paper', date: '2026-11-02', amountCents: 500 }],
    },
    mounts: [{ module: statementModule, props: { startDate: '2026-01-01', endDate: '2026-12-31' } }],
  });
  await expect(page.getByRole('heading', { name: 'STATEMENT OF ACCOUNT', exact: true })).toBeVisible({ timeout: 30000 });
  const customer = page.getByRole('button', { name: 'Customer Statement', exact: true });
  const vendor = page.getByRole('button', { name: 'Vendor Statement', exact: true });
  await expect(customer).toHaveAttribute('aria-pressed', 'true');
  await expect(customer).toHaveClass(/option-state/);
  await expect(vendor).toHaveAttribute('aria-pressed', 'false');
  await expect(vendor).toHaveClass(/option-state/);

  await vendor.click();
  await expect(vendor).toHaveAttribute('aria-pressed', 'true');
  await expect(customer).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('heading', { name: 'STATEMENT OF ACCOUNT', exact: true })).toBeVisible();
  await customer.click();
  await expect(customer).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#statement-sheet')).toContainText(longCustomer);

  const activity = page.getByRole('region', { name: 'Statement activity', exact: true });
  await expect(activity).toHaveAttribute('tabindex', '0');
  await expect(page.locator('#statement-activity-end')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  const sizes = await activity.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(sizes.scrollWidth).toBeGreaterThan(sizes.clientWidth);
  await activity.focus();
  await expect(activity).toBeFocused();

  const from = page.getByLabel('From', { exact: true });
  const to = page.getByLabel('To', { exact: true });
  await from.fill('2026-12-31');
  await to.fill('2026-01-01');
  await expect(page.getByRole('status').filter({ hasText: 'The statement period starts after it ends.' })).toBeVisible();
  await from.fill('2026-01-01');
  await to.fill('2026-12-31');
  await expect(page.getByRole('heading', { name: 'STATEMENT OF ACCOUNT', exact: true })).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(t => { localStorage.setItem('lf_theme', t); document.documentElement.className = t; }, theme);
    for (const viewport of reportsWalkViewports) {
      await page.setViewportSize(viewport);
      await expectNoSidewaysPage(page);
    }
  }
  expect(journey.errors).toEqual([]);
});
