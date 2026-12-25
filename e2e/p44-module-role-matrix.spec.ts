import { test, expect } from '@playwright/test';
import { mountJourney, remountJourney } from './support/journeyFixture';

/**
 * #1333 P4.4 (OPEN-463): one representative screen per module, opened by each real workspace role.
 *
 * The app's roles are owner, accountant (the manager-level role), bookkeeper and viewer. The
 * last case is a workspace member with no role entry: the app must fall back to read-only, the
 * same as a viewer. All data is a fictional sample company in the local fixture; no live site or
 * database is used. vertical-accounting has no tab; its representative action (revenue.recognize)
 * and the server refusals for every module are covered by src/tests/p44-module-role-server.test.ts.
 */
const WS = 'p44-module-roles';
type RoleKey = 'owner' | 'accountant' | 'bookkeeper' | 'viewer' | 'none';
const ROLES: RoleKey[] = ['owner', 'accountant', 'bookkeeper', 'viewer', 'none'];
const WRITERS: RoleKey[] = ['owner', 'accountant', 'bookkeeper'];
const ROLE_LABEL: Record<RoleKey, string> = {
  owner: 'owner',
  accountant: 'accountant (manager)',
  bookkeeper: 'bookkeeper',
  viewer: 'viewer',
  none: 'member with no role',
};

const accounts = [
  { id: 'cash', uid: 'owner-uid', workspaceId: WS, code: '1000', name: 'Cash', type: 'asset', category: 'Cash', openingBalanceCents: 100000, balanceCents: 100000 },
  { id: 'bank', uid: 'owner-uid', workspaceId: WS, code: '1010', name: 'Operating Bank', type: 'asset', category: 'Cash', openingBalanceCents: 250000, balanceCents: 250000 },
  { id: 'rev', uid: 'owner-uid', workspaceId: WS, code: '4000', name: 'Sales', type: 'income', category: 'Revenue', openingBalanceCents: 0 },
  { id: 'exp', uid: 'owner-uid', workspaceId: WS, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses', openingBalanceCents: 0 },
  { id: 'liab', uid: 'owner-uid', workspaceId: WS, code: '2100', name: 'Loan payable', type: 'liability', category: 'Liabilities', openingBalanceCents: 0 },
];
const customers = [{ id: 'c1', uid: 'owner-uid', workspaceId: WS, name: 'Fern & Co', status: 'active', email: 'fern@example.test', balanceCents: 1200 }];
const estimates = [{
  id: 'est1', uid: 'owner-uid', workspaceId: WS, number: 'EST-104', customerId: 'c1', customerName: 'Fern & Co',
  date: '2026-11-01', expiryDate: '2026-12-01', status: 'draft', amountCents: 120000, currency: 'USD',
  lines: [{ description: 'Advisory', quantity: 1, unitPriceCents: 120000, amountCents: 120000 }],
  createdAt: '2026-11-01T00:00:00Z',
}];
const inventory = [{
  id: 'chair', uid: 'owner-uid', workspaceId: WS, name: 'Chair', sku: 'CH-1', itemType: 'stock',
  quantityAtHand: 8, unitCostCents: 4300, unitPriceCents: 9000, reorderPoint: 0,
}];
const employees = [{
  id: 'emp1', uid: 'owner-uid', workspaceId: WS, name: 'Dana Rowan', email: 'dana@example.test',
  role: 'Analyst', salaryCents: 720000, payFrequency: 'Monthly', filingStatus: 'Single',
  workerType: 'employee', state: 'CA', status: 'Active', createdAt: '2026-01-01',
}];
const ledger = { accounts, customers, estimates, inventory, employees, transactions: [], bills: [], invoices: [], purchaseOrders: [], projects: [], loans: [], payRuns: [] };

interface ModuleScreen {
  id: string;
  module: string;
  heading: string | RegExp;
  /** Button labels that must be present for these roles and absent for every other role. */
  controls: Array<{ name: string; visibleFor: RoleKey[] }>;
  /** A reader who cannot open the module's records sees this explanation instead. */
  blockedText?: string;
}

const SCREENS: ModuleScreen[] = [
  {
    id: 'estimates', module: '/src/components/sales/EstimatesView.tsx', heading: 'Estimates & Quotes',
    controls: [
      { name: 'New Estimate', visibleFor: WRITERS },
      { name: 'Convert to invoice', visibleFor: WRITERS },
    ],
  },
  {
    id: 'purchase-orders', module: '/src/components/purchases/PurchaseOrdersView.tsx', heading: 'Purchase orders',
    controls: [{ name: 'New purchase order', visibleFor: WRITERS }],
  },
  {
    id: 'payroll', module: '/src/components/hr/PayrollView.tsx', heading: 'Payroll',
    controls: [
      { name: 'Add Employee', visibleFor: WRITERS },
      { name: 'Generate Pay Run', visibleFor: WRITERS },
      { name: 'Import from payroll provider', visibleFor: ['owner', 'accountant'] },
    ],
    blockedText: 'Payroll records are restricted to book writers. Ask an authorized person for payroll details.',
  },
  {
    id: 'fixed-assets', module: '/src/components/assets/FixedAssetsView.tsx', heading: 'Fixed Asset Register',
    controls: [{ name: 'Add asset', visibleFor: WRITERS }],
  },
  {
    id: 'loans', module: '/src/components/finance/LoansView.tsx', heading: 'Loans',
    controls: [{ name: 'Add a loan', visibleFor: WRITERS }],
  },
  {
    id: 'petty-cash', module: '/src/components/finance/PettyCashView.tsx', heading: 'Petty cash',
    controls: [{ name: 'Record the count', visibleFor: WRITERS }],
  },
  {
    id: 'intercompany', module: '/src/components/finance/IntercompanyManager.tsx', heading: 'Intercompany Clearing',
    controls: [{ name: 'Initiate Transfer', visibleFor: WRITERS }],
  },
  {
    // Read-only forecast: every workspace role can open it, and it has no company-data write control.
    id: 'forecasting', module: '/src/components/planning/CashFlowPredictor.tsx', heading: 'Cash Forecasting',
    controls: [],
  },
  {
    // Read-only query builder: saved views are browser preferences, not company-data writes.
    id: 'query-builder', module: '/src/components/ledger/QueryView.tsx', heading: 'Build your own list',
    controls: [],
  },
  {
    id: 'inventory', module: '/src/components/inventory/Inventory.tsx', heading: 'Inventory',
    controls: [
      { name: 'Add item', visibleFor: WRITERS },
      { name: 'COGS', visibleFor: WRITERS },
      { name: 'Edit item Chair', visibleFor: WRITERS },
      { name: 'Delete Chair', visibleFor: WRITERS },
    ],
  },
  {
    id: 'projects', module: '/src/components/projects/Projects.tsx', heading: /^projects$/i,
    controls: [{ name: 'New project', visibleFor: WRITERS }],
  },
  {
    id: 'budgets', module: '/src/components/planning/BudgetManager.tsx', heading: 'Budgets',
    // Default sample workspace: only the owner edits budgets.
    controls: [{ name: 'New budget', visibleFor: ['owner'] }],
  },
];

for (const role of ROLES) {
  test(`P4.4 module screens as ${ROLE_LABEL[role]}: what opens and what has no write control`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(workspaceId => {
      try {
        localStorage.setItem(`lf_petty_cash_${workspaceId}`, JSON.stringify({ boxAccountId: 'cash' }));
      } catch {
        // a blocked localStorage leaves the box unset; the test selects no box when the preference is lost
      }
    }, WS);

    const { errors } = await mountJourney(page, {
      workspaceId: WS,
      role,
      ownerUid: 'owner-uid',
      ledger,
      mounts: [{ module: SCREENS[0].module }],
      api: () => ({ json: {} }),
    });

    for (const [index, screen] of SCREENS.entries()) {
      if (index > 0) await remountJourney(page, [{ module: screen.module }]);
      await expect(
        page.getByRole('heading', { name: screen.heading }).first(),
        `${screen.id} opens for ${ROLE_LABEL[role]}`,
      ).toBeVisible({ timeout: 15000 });

      if (screen.blockedText && (role === 'viewer' || role === 'none')) {
        await expect(page.getByText(screen.blockedText, { exact: true })).toBeVisible();
      }

      for (const control of screen.controls) {
        const button = page.getByRole('button', { name: control.name, exact: true });
        if (control.visibleFor.includes(role)) {
          await expect(button.first(), `${screen.id}: ${ROLE_LABEL[role]} sees ${control.name}`).toBeVisible();
        } else {
          await expect(button, `${screen.id}: ${ROLE_LABEL[role]} must not see ${control.name}`).toHaveCount(0);
        }
      }

      if (screen.id === 'payroll' && role === 'bookkeeper') {
        // A bookkeeper keeps the roster but cannot post a pay run; opening the dialog shows the
        // inert post control with the server's own role reason.
        await page.getByRole('button', { name: 'Generate Pay Run', exact: true }).click();
        const post = page.getByRole('button', { name: 'Post the pay run to the ledger', exact: true });
        await expect(post).toBeDisabled();
        await expect(post).toHaveAttribute('title', 'Owners and accountants post pay runs');
      }
    }

    expect(errors, `page errors for ${ROLE_LABEL[role]}`).toEqual([]);
  });
}
