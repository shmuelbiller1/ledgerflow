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

type ControlRow = [name: string, visibleFor?: RoleKey[]];
type ScreenRow = [id: string, module: string, heading: string | RegExp, controls?: ControlRow[], blockedText?: string];

const SCREEN_ROWS: ScreenRow[] = [
  ['estimates', '/src/components/sales/EstimatesView.tsx', 'Estimates & Quotes', [
    ['New Estimate'],
    ['Convert to invoice'],
  ]],
  ['purchase-orders', '/src/components/purchases/PurchaseOrdersView.tsx', 'Purchase orders', [['New purchase order']]],
  ['payroll', '/src/components/hr/PayrollView.tsx', 'Payroll', [
    ['Add Employee'],
    ['Generate Pay Run', ['owner', 'accountant']],
    ['Import from payroll provider', ['owner', 'accountant']],
  ], 'Payroll records are restricted to book writers. Ask an authorized person for payroll details.'],
  ['fixed-assets', '/src/components/assets/FixedAssetsView.tsx', 'Fixed Asset Register', [['Add asset']]],
  ['loans', '/src/components/finance/LoansView.tsx', 'Loans', [['Add a loan']]],
  ['petty-cash', '/src/components/finance/PettyCashView.tsx', 'Petty cash', [['Record the count']]],
  ['intercompany', '/src/components/finance/IntercompanyManager.tsx', 'Intercompany Clearing', [['Initiate Transfer']]],
  // Read-only forecast: every workspace role can open it, and it has no company-data write control.
  ['forecasting', '/src/components/planning/CashFlowPredictor.tsx', 'Cash Forecasting'],
  // Read-only query builder: saved views are browser preferences, not company-data writes.
  ['query-builder', '/src/components/ledger/QueryView.tsx', 'Build your own list'],
  ['inventory', '/src/components/inventory/Inventory.tsx', 'Inventory', [
    ['Add item'],
    ['COGS'],
    ['Edit item Chair'],
    ['Delete Chair'],
  ]],
  ['projects', '/src/components/projects/Projects.tsx', /^projects$/i, [['New project']]],
  // Default sample workspace: only the owner edits budgets.
  ['budgets', '/src/components/planning/BudgetManager.tsx', 'Budgets', [['New budget', ['owner']]]],
];

const SCREENS: ModuleScreen[] = SCREEN_ROWS.map(([id, module, heading, controls = [], blockedText]) => ({
  id, module, heading, blockedText,
  controls: controls.map(([name, visibleFor = WRITERS]) => ({ name, visibleFor })),
}));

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
    // Inventory owns a live collection rather than reading the store's inventory cache.
    await page.route('**/rest/v1/inventory**', route => route.fulfill({ json: [{
      id: inventory[0].id, workspace_id: WS, updated_at: '2026-11-01T00:00:00Z', data: inventory[0],
    }] }));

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
        // A bookkeeper keeps the roster but cannot run payroll: no run or import control, and a plain line why.
        await expect(page.getByText('Only owners and accountants can run payroll.', { exact: true })).toBeVisible();
        for (const name of ['Generate Pay Run', 'Generate First Pay Run', 'Import from payroll provider']) {
          await expect(page.getByRole('button', { name, exact: true }), `payroll: bookkeeper must not see ${name}`).toHaveCount(0);
        }
      }
    }

    expect(errors, `page errors for ${ROLE_LABEL[role]}`).toEqual([]);
  });
}
