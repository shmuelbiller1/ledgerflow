import { test } from '@playwright/test';
import { realTestAccountSeed } from '../src/tests/helpers/realTestAccount';
import { ROLE_LABEL, WALK_ROLES } from '../src/tests/helpers/moduleRoleMatrix';
import { runModuleRoleWalk, type ScreenExpectation } from './support/moduleRoleWalk';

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
 * The module list, browser walk and server walk come from the shared moduleRole helpers.
 * No live site, live database, real person or real business is used.
 */
const WS = 'p42-real-account-walk';
const seed = realTestAccountSeed(WS);
const ledger = seed.ledger;

const EXPECTATIONS: Record<string, ScreenExpectation> = {
  estimates: { record: '#EST-204' },
  'purchase-orders': { record: 'PO-204' },
  payroll: { record: '$8,200.00', hiddenForReaders: '1 team members' },
  'fixed-assets': { record: 'Panel Saw' },
  loans: { record: 'North Bank' },
  'petty-cash': { record: 'Courier labels' },
  intercompany: { record: 'Shared workshop rent' },
  // Read-only forecast: every workspace role can open it, and it shows the seeded company's forecast.
  forecasting: { record: 'Cash forecast (from your entries, and by chance)' },
  // Read-only query builder: every role can run it; the seeded entry appears in the results.
  'query-builder': { record: 'Courier labels' },
  inventory: {
    record: 'Brass Fitting',
    controls: [
      ['Edit item Brass Fitting'],
      ['Delete Brass Fitting'],
    ],
  },
  projects: { record: 'Workshop Re-fit' },
  // Default test account: only the owner edits budgets.
  budgets: {
    record: '$1,000.00',
    controls: [
      ['Edit budget for Shop Supplies', ['owner']],
      ['Delete budget for Shop Supplies', ['owner']],
    ],
  },
};

const WALK = {
  workspaceId: WS,
  ledger,
  pettyCashBox: 'petty',
  // Purchase orders and inventory read their live REST collections, not just the seeded store.
  rest: [
    { collection: 'purchaseOrders', rows: ledger.purchaseOrders, updatedAt: '2026-02-01T00:00:00Z' },
    { collection: 'inventory', rows: ledger.inventory, updatedAt: '2026-02-01T00:00:00Z' },
  ],
  expectations: EXPECTATIONS,
  checkMenu: true,
};

for (const role of WALK_ROLES) {
  test(`P4.2 real test-account module walk as ${ROLE_LABEL[role]}: data, menu and access state`, async ({ page }) => {
    test.setTimeout(180_000);
    await runModuleRoleWalk(page, { ...WALK, role });
  });
}
