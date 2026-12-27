import { test } from '@playwright/test';
import { ROLE_LABEL, WALK_ROLES } from '../src/tests/helpers/moduleRoleMatrix';
import { runModuleRoleWalk, type ScreenExpectation } from './support/moduleRoleWalk';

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
const EXPECTATIONS: Record<string, ScreenExpectation> = {
  inventory: {
    controls: [
      ['Edit item Chair'],
      ['Delete Chair'],
    ],
  },
};

const WALK = {
  workspaceId: WS,
  ledger,
  pettyCashBox: 'cash',
  // Inventory owns a live collection rather than reading the store's inventory cache.
  rest: [{ collection: 'inventory', rows: inventory, updatedAt: '2026-11-01T00:00:00Z' }],
  expectations: EXPECTATIONS,
};

for (const role of WALK_ROLES) {
  test(`P4.4 module screens as ${ROLE_LABEL[role]}: what opens and what has no write control`, async ({ page }) => {
    test.setTimeout(180_000);
    await runModuleRoleWalk(page, { ...WALK, role });
  });
}
