/**
 * #1333 P4.2 (OPEN-463): a fictional seeded company for the module/role walk.
 *
 * The same seed feeds the browser spec (e2e/p42-seeded-company-role-walk.spec.ts) and the server
 * spec (src/tests/p42-seeded-company-role-walk.test.ts). Every name, address and figure is invented;
 * nothing here comes from a live site, database, customer or real person. The books include
 * invoices, bills, estimates, payments, items, payroll and a closed month (lockDate) so a screen
 * has real records to show, not an empty state.
 */
export const SEEDED_COMPANY_USERS = {
  owner: 'u_seeded_owner',
  accountant: 'u_seeded_accountant',
  bookkeeper: 'u_seeded_bookkeeper',
  viewer: 'u_seeded_viewer',
  none: 'u_seeded_norole',
} as const;

export type SeededCompanyRole = keyof typeof SEEDED_COMPANY_USERS;

export const SEEDED_COMPANY_NAME = 'Lark & Pine Supplies';
export const SEEDED_COMPANY_CLOSED_MONTH_END = '2026-01-31';

type Row = Record<string, unknown> & { id: string };

export interface SeededCompanySeed {
  workspace: Record<string, unknown>;
  /** Keys match useLedgerStore / journeyFixture collection names. */
  ledger: Record<string, Row[]>;
  /** Every seeded collection, including the REST-only purchaseOrders collection. */
  collections: Record<string, Row[]>;
}

export function seededCompanySeed(workspaceId: string): SeededCompanySeed {
  const ownerUid = SEEDED_COMPANY_USERS.owner;
  const row = (id: string, fields: Record<string, unknown> = {}): Row => ({ id, uid: ownerUid, workspaceId, ...fields });

  const accounts = [
    row('bank', { code: '1010', name: 'Operating Bank', type: 'asset', category: 'Cash', openingBalanceCents: 250000, balanceCents: 250000 }),
    row('petty', { code: '1020', name: 'Petty Cash Box', type: 'asset', category: 'Cash', openingBalanceCents: 30000, balanceCents: 28150 }),
    row('ar', { code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', openingBalanceCents: 0 }),
    row('inventory', { code: '1400', name: 'Inventory', type: 'asset', category: 'Inventory', openingBalanceCents: 0 }),
    row('equip', { code: '1500', name: 'Equipment', type: 'asset', category: 'Fixed Assets', openingBalanceCents: 0 }),
    row('accum', { code: '1590', name: 'Accumulated Depreciation', type: 'asset', category: 'Fixed Assets', openingBalanceCents: 0 }),
    row('ap', { code: '2100', name: 'Accounts Payable', type: 'liability', category: 'Payables', openingBalanceCents: 0 }),
    row('loan', { code: '2200', name: 'North Bank Loan', type: 'liability', category: 'Liabilities', openingBalanceCents: 0 }),
    row('wages', { code: '2300', name: 'Wages Payable', type: 'liability', category: 'Payroll', openingBalanceCents: 0 }),
    row('clearing', { code: '2400', name: 'Intercompany Clearing', type: 'liability', category: 'Liabilities', openingBalanceCents: 0 }),
    row('equity', { code: '3000', name: 'Owner Equity', type: 'equity', category: 'Equity', openingBalanceCents: 0 }),
    row('rev', { code: '4000', name: 'Workshop Sales', type: 'income', category: 'Revenue', openingBalanceCents: 0 }),
    row('expense', { code: '5000', name: 'Shop Supplies', type: 'expense', category: 'Expenses', openingBalanceCents: 0 }),
    row('rent', { code: '5100', name: 'Workshop Rent', type: 'expense', category: 'Expenses', openingBalanceCents: 0 }),
  ];

  const customers = [
    row('c1', { name: 'Lark & Pine Supplies', email: 'ap@larkpine.example.test', status: 'active', balanceCents: 70000 }),
  ];
  const vendors = [
    row('v1', { name: 'Juniper Tools', email: 'billing@junipertools.example.test', category: 'Supplier', status: 'active' }),
  ];

  const estimates = [
    row('est-204', {
      number: 'EST-204', customerId: 'c1', customerName: 'Lark & Pine Supplies',
      date: '2026-02-02', expiryDate: '2026-03-04', status: 'draft', amountCents: 120000, currency: 'USD',
      lines: [{ description: 'Workshop shelving build', quantity: 1, unitPriceCents: 120000, amountCents: 120000 }],
      createdAt: '2026-02-02T09:00:00Z',
    }),
  ];

  const invoices = [
    row('inv-204', {
      number: 'INV-204', customerId: 'c1', customerName: 'Lark & Pine Supplies',
      date: '2026-01-12', dueDate: '2026-02-11', status: 'partially_paid', amountCents: 120000,
      amountPaidCents: 50000, settledByRecordsCents: 50000, currency: 'USD',
      items: [{ description: 'Workshop shelving build', quantity: 1, rateCents: 120000, amountCents: 120000 }],
      createdAt: '2026-01-12T10:00:00Z',
    }),
    row('inv-205', {
      number: 'INV-205', customerId: 'c1', customerName: 'Lark & Pine Supplies',
      date: '2026-02-10', dueDate: '2026-03-12', status: 'sent', amountCents: 60000,
      amountPaidCents: 0, currency: 'USD',
      items: [{ description: 'Brass fittings', quantity: 4, rateCents: 15000, amountCents: 60000 }],
      createdAt: '2026-02-10T10:00:00Z',
    }),
  ];

  const bills = [
    row('bill-204', {
      number: 'B-204', vendorId: 'v1', vendorName: 'Juniper Tools',
      date: '2026-01-15', dueDate: '2026-02-14', status: 'approved', amountCents: 45000,
      currency: 'USD', createdAt: '2026-01-15T11:00:00Z',
      splits: [{ accountId: 'expense', amountCents: 45000, description: 'Shop supplies' }],
    }),
  ];

  const payments = [
    row('pay-1', {
      number: 'PAY-1', direction: 'received', contactId: 'c1', contactName: 'Lark & Pine Supplies',
      date: '2026-01-20', amountCents: 50000, currency: 'USD', method: 'bank_transfer',
      depositAccountId: 'bank', allocations: [{ invoiceId: 'inv-204', amountCents: 50000 }],
      unappliedCents: 0, status: 'posted', createdAt: '2026-01-20T12:00:00Z',
    }),
    row('pay-2', {
      number: 'PAY-2', direction: 'made', contactId: 'v1', contactName: 'Juniper Tools',
      date: '2026-02-01', amountCents: 15000, currency: 'USD', method: 'bank_transfer',
      depositAccountId: 'bank', allocations: [{ billId: 'bill-204', amountCents: 15000 }],
      unappliedCents: 0, status: 'posted', createdAt: '2026-02-01T12:00:00Z',
    }),
  ];

  const inventory = [
    row('item-1', {
      name: 'Brass Fitting', sku: 'BF-01', itemType: 'stock', quantityAtHand: 24,
      unitCostCents: 800, unitPriceCents: 1500, reorderPoint: 6, category: 'Hardware',
    }),
    row('item-2', {
      name: 'Shop Stool', sku: 'SS-02', itemType: 'stock', quantityAtHand: 5,
      unitCostCents: 4200, unitPriceCents: 7900, reorderPoint: 2, category: 'Furniture',
    }),
  ];

  const employees = [
    row('emp-1', {
      name: 'Dana Rowan', email: 'dana.rowan@larkpine.example.test', role: 'Bench Maker',
      salaryCents: 9840000, payFrequency: 'Monthly', filingStatus: 'Single', workerType: 'employee',
      state: 'CA', status: 'Active', createdAt: '2025-06-01T00:00:00Z',
    }),
    row('emp-2', {
      name: 'Owen Pike', email: 'owen.pike@larkpine.example.test', role: 'Shop Assistant',
      salaryCents: 4560000, payFrequency: 'Monthly', filingStatus: 'Single', workerType: 'employee',
      state: 'CA', status: 'Active', createdAt: '2025-09-01T00:00:00Z',
    }),
  ];

  const payRuns = [
    row('run-1', {
      date: '2026-01-28', totalAmountCents: 820000, employeeCount: 1, status: 'processed',
      schedule: 'all', grossCents: 820000, netCents: 650000, withheldCents: 170000,
      createdAt: '2026-01-28T16:00:00Z', transactionId: 'tx-payroll',
    }),
  ];

  const assets = [
    row('asset-1', {
      name: 'Panel Saw', purchaseDate: '2025-03-01', purchasePriceCents: 1800000,
      salvageValueCents: 200000, usefulLifeYears: 8, depreciationMethod: 'straight-line',
      accumulatedDepreciationCents: 333300, status: 'active', createdAt: '2025-03-01T09:00:00Z',
      assetAccountId: 'equip', expenseAccountId: 'expense', accumulatedAccountId: 'accum',
    }),
  ];

  const loans = [
    row('loan-1', {
      lender: 'North Bank', principalCents: 1200000, annualRate: 0.065, termMonths: 36,
      startDate: '2026-01-05', firstPaymentDate: '2026-02-05', liabilityAccountId: 'loan',
      interestAccountId: 'rent', bankAccountId: 'bank', currency: 'USD', reference: 'LOAN-3',
      payments: [], createdAt: '2026-01-05T09:00:00Z',
    }),
  ];

  const projects = [
    row('project-1', {
      name: 'Workshop Re-fit', description: 'Refit the bench area', type: 'book', status: 'active',
      pipelineStage: 'in_progress', budgetCents: 500000, dimensions: [],
      costCodes: [], laborBuckets: [], materialsBuckets: [], subcontractCosts: [],
      createdAt: '2026-01-05T09:00:00Z',
    }),
  ];

  const budgets = [
    row('budget-1', {
      targetId: 'expense', targetType: 'account', period: 'monthly', amountCents: 100000,
      startDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z',
    }),
  ];

  const transactions = [
    row('tx-inv-204', {
      date: '2026-01-12', description: 'Invoice INV-204', reference: 'INV-204',
      type: 'income', status: 'completed', totalAmountCents: 120000, currency: 'USD',
      createdAt: '2026-01-12T10:00:00Z',
      lines: [
        { accountId: 'ar', accountName: 'Accounts Receivable', amountCents: 120000, debitCents: 120000, creditCents: 0 },
        { accountId: 'rev', accountName: 'Workshop Sales', amountCents: -120000, debitCents: 0, creditCents: 120000 },
      ],
    }),
    row('tx-bill-204', {
      date: '2026-01-15', description: 'Bill B-204', reference: 'B-204',
      type: 'expense', status: 'completed', totalAmountCents: 45000, currency: 'USD',
      createdAt: '2026-01-15T11:00:00Z',
      lines: [
        { accountId: 'expense', accountName: 'Shop Supplies', amountCents: 45000, debitCents: 45000, creditCents: 0 },
        { accountId: 'ap', accountName: 'Accounts Payable', amountCents: -45000, debitCents: 0, creditCents: 45000 },
      ],
    }),
    row('tx-payroll', {
      date: '2026-01-28', description: 'Payroll run January', reference: 'PR-1',
      type: 'expense', status: 'completed', totalAmountCents: 820000, currency: 'USD',
      createdAt: '2026-01-28T16:00:00Z',
      lines: [
        { accountId: 'wages', accountName: 'Wages Payable', amountCents: 820000, debitCents: 820000, creditCents: 0 },
        { accountId: 'bank', accountName: 'Operating Bank', amountCents: -820000, debitCents: 0, creditCents: 820000 },
      ],
    }),
    row('tx-petty', {
      date: '2026-02-05', description: 'Courier labels', reference: 'PC-9',
      type: 'expense', status: 'completed', totalAmountCents: 1850, currency: 'USD',
      metadata: { pettyCash: 'spend' }, createdAt: '2026-02-05T14:00:00Z',
      lines: [
        { accountId: 'petty', accountName: 'Petty Cash Box', amountCents: -1850, debitCents: 0, creditCents: 1850 },
        { accountId: 'expense', accountName: 'Shop Supplies', amountCents: 1850, debitCents: 1850, creditCents: 0 },
      ],
    }),
    row('tx-inter', {
      date: '2026-02-08', description: 'Shared workshop rent', reference: 'IC-1',
      type: 'expense', status: 'completed', totalAmountCents: 50000, currency: 'USD',
      metadata: { isIntercompany: true, targetWorkspaceId: 'sibling-books' },
      createdAt: '2026-02-08T09:00:00Z',
      lines: [
        { accountId: 'clearing', accountName: 'Intercompany Clearing', amountCents: 50000, debitCents: 50000, creditCents: 0 },
        { accountId: 'bank', accountName: 'Operating Bank', amountCents: -50000, debitCents: 0, creditCents: 50000 },
      ],
    }),
    row('tx-inv-205', {
      date: '2026-02-10', description: 'Invoice INV-205', reference: 'INV-205',
      type: 'income', status: 'completed', totalAmountCents: 60000, currency: 'USD',
      createdAt: '2026-02-10T10:00:00Z',
      lines: [
        { accountId: 'ar', accountName: 'Accounts Receivable', amountCents: 60000, debitCents: 60000, creditCents: 0 },
        { accountId: 'rev', accountName: 'Workshop Sales', amountCents: -60000, debitCents: 0, creditCents: 60000 },
      ],
    }),
    row('tx-mar-sale', {
      date: '2026-03-15', description: 'March counter sales', reference: 'MS-3',
      type: 'income', status: 'completed', totalAmountCents: 90000, currency: 'USD',
      createdAt: '2026-03-15T15:00:00Z',
      lines: [
        { accountId: 'bank', accountName: 'Operating Bank', amountCents: 90000, debitCents: 90000, creditCents: 0 },
        { accountId: 'rev', accountName: 'Workshop Sales', amountCents: -90000, debitCents: 0, creditCents: 90000 },
      ],
    }),
    row('tx-apr-sale', {
      date: '2026-04-12', description: 'April counter sales', reference: 'MS-4',
      type: 'income', status: 'completed', totalAmountCents: 95000, currency: 'USD',
      createdAt: '2026-04-12T15:00:00Z',
      lines: [
        { accountId: 'bank', accountName: 'Operating Bank', amountCents: 95000, debitCents: 95000, creditCents: 0 },
        { accountId: 'rev', accountName: 'Workshop Sales', amountCents: -95000, debitCents: 0, creditCents: 95000 },
      ],
    }),
  ];

  const purchaseOrders = [
    row('po-204', {
      poNumber: 'PO-204', vendorId: 'v1', vendorName: 'Juniper Tools',
      issueDate: '2026-01-10', expectedDeliveryDate: '2026-01-24', status: 'billed',
      items: [{ id: 'po-line-1', description: 'Brass fittings', quantity: 10, unitPriceCents: 800, totalCents: 8000 }],
      totalAmountCents: 8000, currency: 'USD', billId: 'bill-204',
      createdAt: '2026-01-10T09:00:00Z', updatedAt: '2026-01-15T11:00:00Z',
    }),
  ];

  const workspace = {
    id: workspaceId,
    uid: ownerUid,
    ownerId: ownerUid,
    name: SEEDED_COMPANY_NAME,
    members: Object.values(SEEDED_COMPANY_USERS),
    roles: {
      [SEEDED_COMPANY_USERS.owner]: 'owner',
      [SEEDED_COMPANY_USERS.accountant]: 'accountant',
      [SEEDED_COMPANY_USERS.bookkeeper]: 'bookkeeper',
      [SEEDED_COMPANY_USERS.viewer]: 'viewer',
    },
    status: 'active',
    currency: 'USD',
    fiscalYearStartMonth: 1,
    // January is closed; later months in the seed stay open for normal writes.
    lockDate: SEEDED_COMPANY_CLOSED_MONTH_END,
  };

  const collections: Record<string, Row[]> = {
    accounts, customers, vendors, estimates, invoices, bills, payments, inventory, employees,
    payRuns, assets, loans, projects, budgets, transactions, purchaseOrders,
  };

  return { workspace, ledger: collections, collections };
}
