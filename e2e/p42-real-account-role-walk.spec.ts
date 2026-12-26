import { test, expect } from '@playwright/test';
import { mountJourney, remountJourney } from './support/journeyFixture';
import { realTestAccountSeed } from '../src/tests/helpers/realTestAccount';

/**
 * #1333 P4.2 (OPEN-463): the module-by-module role walk against a fictional test account with
 * real data in it (invoices, bills, estimates, payments, items, payroll and a closed month).
 *
 * P4.4 walks the screens against a mostly empty sample; this spec proves each screen loads and
 * shows the seeded company's records for every real role (owner, accountant, bookkeeper, viewer
 * and a member with no role entry), or shows the module's "no access" state. Each module is one
 * of three outcomes per role:
 *   - loads and shows its seeded data (readers and writers for read-only screens; writers for
 *     modules whose write controls are hidden from readers);
 *   - is hidden from the menu and has no page address (vertical-accounting has no tab and no
 *     screen; its direct action is refused on the server in the P4.2 server spec);
 *   - shows the module's "no access" state (payroll for viewer and no-role).
 *
 * The seed comes from src/tests/helpers/realTestAccount.ts and is shared with the server spec.
 * No live site, live database, real person or real business is used.
 */
const WS = 'p42-real-account-walk';
const seed = realTestAccountSeed(WS);
const ledger = seed.ledger;
const purchaseOrders = ledger.purchaseOrders;
const inventoryItems = ledger.inventory;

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

interface ModuleScreen {
  id: string;
  module: string;
  heading: string | RegExp;
  /** Text from the seeded company that must be visible when the module loads for this role. */
  record: string;
  /** Text that must not leak to a reader who sees the "no access" state. */
  hiddenForReaders?: string;
  /** Button labels present for these roles and absent for every other role. */
  controls: Array<{ name: string; visibleFor: RoleKey[] }>;
  /** A reader who cannot open the module's records sees this explanation instead. */
  blockedText?: string;
}

type ControlRow = [name: string, visibleFor?: RoleKey[]];
type ScreenRow = [id: string, module: string, heading: string | RegExp, record: string, controls?: ControlRow[], extra?: Partial<ModuleScreen>];

const SCREEN_ROWS: ScreenRow[] = [
  ['estimates', '/src/components/sales/EstimatesView.tsx', 'Estimates & Quotes', '#EST-204', [
    ['New Estimate'],
    ['Convert to invoice'],
  ]],
  ['purchase-orders', '/src/components/purchases/PurchaseOrdersView.tsx', 'Purchase orders', 'PO-204', [['New purchase order']]],
  ['payroll', '/src/components/hr/PayrollView.tsx', 'Payroll', '$8,200.00', [
    ['Add Employee'],
    ['Generate Pay Run'],
    ['Import from payroll provider', ['owner', 'accountant']],
  ], {
    hiddenForReaders: '1 team members',
    blockedText: 'Payroll records are restricted to book writers. Ask an authorized person for payroll details.',
  }],
  ['fixed-assets', '/src/components/assets/FixedAssetsView.tsx', 'Fixed Asset Register', 'Panel Saw', [['Add asset']]],
  ['loans', '/src/components/finance/LoansView.tsx', 'Loans', 'North Bank', [['Add a loan']]],
  ['petty-cash', '/src/components/finance/PettyCashView.tsx', 'Petty cash', 'Courier labels', [['Record the count']]],
  ['intercompany', '/src/components/finance/IntercompanyManager.tsx', 'Intercompany Clearing', 'Shared workshop rent', [['Initiate Transfer']]],
  // Read-only forecast: every workspace role can open it, and it shows the seeded company's forecast.
  ['forecasting', '/src/components/planning/CashFlowPredictor.tsx', 'Cash Forecasting', 'Cash forecast (from your entries, and by chance)'],
  // Read-only query builder: every role can run it; the seeded entry appears in the results.
  ['query-builder', '/src/components/ledger/QueryView.tsx', 'Build your own list', 'Courier labels'],
  ['inventory', '/src/components/inventory/Inventory.tsx', 'Inventory', 'Brass Fitting', [
    ['Add item'],
    ['COGS'],
    ['Edit item Brass Fitting'],
    ['Delete Brass Fitting'],
  ]],
  ['projects', '/src/components/projects/Projects.tsx', /^projects$/i, 'Workshop Re-fit', [['New project']]],
  // Default test account: only the owner edits budgets.
  ['budgets', '/src/components/planning/BudgetManager.tsx', 'Budgets', '$1,000.00', [
    ['New budget', ['owner']],
    ['Edit budget for Shop Supplies', ['owner']],
    ['Delete budget for Shop Supplies', ['owner']],
  ]],
];

const SCREENS: ModuleScreen[] = SCREEN_ROWS.map(([id, module, heading, record, controls = [], extra = {}]) => ({
  id, module, heading, record,
  controls: controls.map(([name, visibleFor = WRITERS]) => ({ name, visibleFor })),
  ...extra,
}));

for (const role of ROLES) {
  test(`P4.2 real test-account module walk as ${ROLE_LABEL[role]}: data, menu and access state`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(workspaceId => {
      try {
        localStorage.setItem(`lf_petty_cash_${workspaceId}`, JSON.stringify({ boxAccountId: 'petty' }));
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
    // Purchase orders and inventory read their live REST collections, not just the seeded store.
    await page.route('**/rest/v1/purchaseOrders**', route => route.fulfill({ json: purchaseOrders.map(row => ({
      id: row.id, workspace_id: WS, updated_at: '2026-02-01T00:00:00Z', data: row,
    })) }));
    await page.route('**/rest/v1/inventory**', route => route.fulfill({ json: inventoryItems.map(row => ({
      id: row.id, workspace_id: WS, updated_at: '2026-02-01T00:00:00Z', data: row,
    })) }));

    // Check the app's real menu rule for this role: every module's tabs, and whether a screen exists.
    const menu = await page.evaluate(async ({ role: currentRole, moduleIds }) => {
      const registry = await import('/src/config/registry.tsx');
      const modules = await import('/src/lib/modules.ts');
      const visibility = { isOwner: currentRole === 'owner', isProMode: false, developerMode: false, modules: {}, showAll: true };
      const tabsByModule: Record<string, string[]> = {};
      for (const module of modules.MODULES) {
        tabsByModule[module.id] = module.tabs.filter(tabId => {
          const tab = registry.APP_TABS.find(candidate => candidate.id === tabId);
          return Boolean(tab && registry.isTabVisible(tab, visibility));
        });
      }
      return {
        tabsByModule,
        missingModules: moduleIds.filter(id => !(id in tabsByModule)),
        verticalAccountingHasView: Object.hasOwn(registry.VIEW_COMPONENTS, 'vertical-accounting'),
      };
    }, { role, moduleIds: SCREENS.map(screen => screen.id) });

    expect(menu.missingModules, 'every walked screen belongs to a Settings -> Modules entry').toEqual([]);
    for (const screen of SCREENS) {
      expect(menu.tabsByModule[screen.id]?.length, `${screen.id} has a menu tab for ${ROLE_LABEL[role]}`).toBeGreaterThan(0);
    }
    // Hidden from the menu and refused at the page address: vertical-accounting has neither a tab nor a screen.
    expect(menu.tabsByModule['vertical-accounting']).toEqual([]);
    expect(menu.verticalAccountingHasView, 'vertical-accounting must not expose a direct screen').toBe(false);

    for (const [index, screen] of SCREENS.entries()) {
      if (index > 0) await remountJourney(page, [{ module: screen.module }]);
      await expect(
        page.getByRole('heading', { name: screen.heading }).first(),
        `${screen.id} opens for ${ROLE_LABEL[role]}`,
      ).toBeVisible({ timeout: 15000 });

      const noAccess = Boolean(screen.blockedText) && (role === 'viewer' || role === 'none');
      if (noAccess) {
        await expect(page.getByText(screen.blockedText!, { exact: true })).toBeVisible();
        if (screen.hiddenForReaders) {
          await expect(page.getByText(screen.hiddenForReaders, { exact: true }), `${screen.id} must not leak records to ${ROLE_LABEL[role]}`).toHaveCount(0);
        }
      } else {
        // The seeded company's own record is visible, so the screen loaded real data rather than an empty state.
        await expect(
          page.getByText(screen.record, { exact: true }).first(),
          `${screen.id} shows seeded record "${screen.record}" for ${ROLE_LABEL[role]}`,
        ).toBeVisible({ timeout: 15000 });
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
