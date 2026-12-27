import type { CommandRole } from '../../server/commands/types';

/**
 * #1333 P4.2/P4.4 (OPEN-463): one module list for the browser and server role walks.
 *
 * Each row has the module's screen for the browser walk and its representative command for
 * the server walk. A row without a screen (vertical-accounting) is server-only: it has no tab
 * and no direct screen. Roles are the app's four workspace roles plus a member with no role
 * entry, who must get read-only treatment like a viewer.
 */
export type WalkRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer' | 'none';
export type TestRole = CommandRole | 'none';

export const WALK_ROLES: WalkRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer', 'none'];
export const WRITER_ROLES: CommandRole[] = ['owner', 'accountant', 'bookkeeper'];
const READER_ROLES: CommandRole[] = [...WRITER_ROLES, 'viewer'];

export const ROLE_LABEL: Record<WalkRole, string> = {
  owner: 'owner',
  accountant: 'accountant (manager)',
  bookkeeper: 'bookkeeper',
  viewer: 'viewer',
  none: 'member with no role',
};

export type ControlRow = [name: string, visibleFor?: WalkRole[]];
export interface ModuleControl {
  name: string;
  visibleFor: WalkRole[];
}

export interface WalkModule {
  id: string;
  /** Source module the browser walk mounts; null for a server-only module. */
  screen: string | null;
  heading: string | RegExp | null;
  /** The representative write action; null marks a read-only screen. */
  command: string | null;
  /** Roles the command's own declaration accepts (before a handler's narrower owner setting). */
  commandRoles: CommandRole[];
  /** Roles that may pass effective authorization with the walk's workspace settings. */
  allowed: TestRole[];
  /** Controls common to every browser seed; a walk can add seed-specific rows. */
  controls: ModuleControl[];
  /** A reader who cannot open the module's records sees this explanation instead. */
  blockedText?: string;
}

export type BrowserModule = WalkModule & { screen: string; heading: string | RegExp };

function walkModule(
  id: string,
  screen: string | null,
  heading: string | RegExp | null,
  command: string | null,
  controls: ControlRow[] | null,
  extra: Partial<WalkModule> = {},
): WalkModule {
  const commandRoles = extra.commandRoles ?? (command ? WRITER_ROLES : []);
  return {
    id,
    screen,
    heading,
    command,
    commandRoles,
    allowed: extra.allowed ?? commandRoles,
    controls: (controls ?? []).map(([name, visibleFor = WRITER_ROLES]) => ({ name, visibleFor })),
    ...extra,
  };
}

export const WALK_MODULES: WalkModule[] = [
  walkModule('estimates', '/src/components/sales/EstimatesView.tsx', 'Estimates & Quotes', 'estimate.save', [
    ['New Estimate'],
    ['Convert to invoice'],
  ]),
  walkModule('purchase-orders', '/src/components/purchases/PurchaseOrdersView.tsx', 'Purchase orders', 'record.save', [['New purchase order']]),
  walkModule('payroll', '/src/components/hr/PayrollView.tsx', 'Payroll', 'payroll.run', [
    ['Add Employee'],
    ['Generate Pay Run', ['owner', 'accountant']],
    ['Import from payroll provider', ['owner', 'accountant']],
  ], {
    commandRoles: ['owner', 'accountant'],
    allowed: ['owner', 'accountant'],
    blockedText: 'Payroll records are restricted to book writers. Ask an authorized person for payroll details.',
  }),
  walkModule('fixed-assets', '/src/components/assets/FixedAssetsView.tsx', 'Fixed Asset Register', 'asset.dispose', [['Add asset']]),
  walkModule('loans', '/src/components/finance/LoansView.tsx', 'Loans', 'loan.payment', [['Add a loan']]),
  // Petty cash posts through the shared ledger writer gate (src/server/middleware/requireLedgerWriter.ts).
  walkModule('petty-cash', '/src/components/finance/PettyCashView.tsx', 'Petty cash', 'journal.create', [['Record the count']]),
  walkModule('intercompany', '/src/components/finance/IntercompanyManager.tsx', 'Intercompany Clearing', 'journal.intercompany', [['Initiate Transfer']]),
  // Read-only forecast and query builder: every workspace role can open them.
  walkModule('forecasting', '/src/components/planning/CashFlowPredictor.tsx', 'Cash Forecasting', null, [], { allowed: READER_ROLES }),
  walkModule('query-builder', '/src/components/ledger/QueryView.tsx', 'Build your own list', null, [], { allowed: READER_ROLES }),
  walkModule('inventory', '/src/components/inventory/Inventory.tsx', 'Inventory', 'inventory.adjust', [
    ['Add item'],
    ['COGS'],
  ]),
  walkModule('projects', '/src/components/projects/Projects.tsx', /^projects$/i, 'project.create', [['New project']]),
  // The command declares writers, but by default only an owner may change a budget.
  walkModule('budgets', '/src/components/planning/BudgetManager.tsx', 'Budgets', 'budget.save', [
    ['New budget', ['owner']],
  ], { allowed: ['owner'] }),
  walkModule('vertical-accounting', null, null, 'revenue.recognize', null),
];

export const BROWSER_MODULES: BrowserModule[] = WALK_MODULES.filter(
  (module): module is BrowserModule => module.screen !== null && module.heading !== null,
);
