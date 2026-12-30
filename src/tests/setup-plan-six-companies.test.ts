/**
 * Setup part 1: the six varied companies of docs/PLAN.md §18 (mixed group, restaurant branches, builder jobs,
 * online shop warehouses, agency clients/projects, clinic in yen) go through the setup window, Flo and a
 * connected AI with one server save. Opening balances equal the old trial balance to the cent, and the first
 * bill, invoice and bank line land on the planned accounts and labels. Repeat, stopped and concurrent saves
 * leave one setup. One measured run records the connected AI's request and evidence usage.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { setupPlanProblems, setupPlanTry, type OldAccount, type SetupPlan } from '../lib/setupPlan';
import { SerialDb, runnerDependencies } from './helpers/commandTestUtils';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import {
  approvePendingSetupPlan,
  preparePendingSetupPlan,
  readSetupState,
  saveSetupPlan,
  setupPlanPreviewShape,
} from '../areas/setup/server/setupPlanSave';
import { setupPlanCommandInput } from '../areas/setup/server/setupPlanCommand';
import { SETUP_INSTRUCTIONS } from '../areas/setup/domain/setupInstructions';
import { runPartnerOperation } from '../server/services/agentPartner';
import { PARTNER_DEFAULT_BUDGET, PARTNER_POLICY_VERSION } from '../lib/agentPartnerContract';
import type { AgentGrantContext, AgentGrantRecord } from '../server/auth/agentGrant';
import type { Firestore } from '../server/db/firestore';
import { loadBankRuleInputs } from '../areas/banking/server/bankRuleService';
import { suggestFromRules } from '../areas/banking/domain/bankRules';

type Account = { code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'; kind?: string };
type Row = { from: string; account: string; amountCents: number; labels?: Record<string, string> };
type First = { text: string; account: string; labels?: Record<string, string> };
type Spec = {
  title: string;
  currency: string;
  business?: Record<string, unknown>;
  accounts?: Account[];
  labels: Array<{ id: string; name: string; why: string; values: Array<{ code: string; name: string; parent?: string; aliases?: string[] }>; role?: 'informational' | 'self-balancing'; requiredOn?: string[]; onlyWhereUsed?: boolean }>;
  rows: Row[];
  rules?: Array<{ contains: string; account: string; labels?: Record<string, string> }>;
  first: { bill: First; invoice: First; bank: First };
  bankRuleContains?: string;
  questions: Array<{ ask: string; assumed: string }>;
  owners?: Array<{ company: string; owner: string; percent: number }>;
  whatGoesWhere?: Array<{ when: string; account: string; labels?: Record<string, string> }>;
};

const BASE_ACCOUNTS: Account[] = [
  { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' },
  { code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' },
  { code: '1200', name: 'Stock', type: 'asset' },
  { code: '1500', name: 'Equipment', type: 'asset' },
  { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
  { code: '2500', name: 'Loan', type: 'liability', kind: 'loan' },
  { code: '3000', name: 'Owner capital', type: 'equity' },
  { code: '4000', name: 'Sales', type: 'revenue' },
  { code: '4100', name: 'Service income', type: 'revenue' },
  { code: '5000', name: 'Rent', type: 'expense' },
  { code: '5100', name: 'Materials', type: 'expense' },
  { code: '5200', name: 'Fees', type: 'expense' },
  { code: '5300', name: 'Travel', type: 'expense' },
  { code: '5400', name: 'Wages', type: 'expense' },
];

const label = (id: string, name: string, why: string, values: Array<{ code: string; name: string; parent?: string; aliases?: string[] }>, extra: Record<string, unknown> = {}) =>
  ({ id, name, role: 'informational' as const, why, values, ...extra });

const specs: Spec[] = [
  {
    title: 'mixed group: a shop name is not a company; company values carry the shops',
    currency: 'USD',
    business: { name: 'Riverside Holdings', legalName: 'Riverside Holdings LLC', country: 'US', timezone: 'America/New_York', address: { line1: '1 Main St', city: 'Austin', country: 'US' } },
    labels: [label('company', 'Company', 'Which company is this for?', [{ code: 'BAKERY', name: 'Riverside Bakery LLC' }, { code: 'PRINT', name: 'Riverside Print LLC' }, { code: 'DELIV', name: 'Riverside Delivery LLC' }])],
    owners: [{ company: 'BAKERY', owner: 'Dana', percent: 100 }, { company: 'PRINT', owner: 'Dana', percent: 100 }, { company: 'DELIV', owner: 'Dana', percent: 100 }],
    rows: [
      { from: 'Bakery sales', account: '4000', amountCents: 90_000, labels: { company: 'BAKERY' } },
      { from: 'Print sales', account: '4000', amountCents: 60_000, labels: { company: 'PRINT' } },
      { from: 'Bank', account: '1010', amountCents: 150_000 },
      { from: 'Equipment', account: '1500', amountCents: 40_000 },
      { from: 'Loan', account: '2500', amountCents: 30_000 },
      { from: 'Owner capital', account: '3000', amountCents: 50_000 },
      { from: 'Bakery materials', account: '5100', amountCents: 30_000, labels: { company: 'BAKERY' } },
      { from: 'Print rent', account: '5000', amountCents: 10_000, labels: { company: 'PRINT' } },
    ],
    first: {
      bill: { text: 'Print paper stock', account: '5100', labels: { company: 'PRINT' } },
      invoice: { text: 'Bakery counter sales', account: '4000', labels: { company: 'BAKERY' } },
      bank: { text: 'CARD FEE BAKERY', account: '5200', labels: { company: 'BAKERY' } },
    },
    questions: [{ ask: 'Which company owns the shared bank account?', assumed: 'All three companies share the account and card fees go to Bakery.' }],
  },
  {
    title: 'restaurant chain with three branches: every sale and cost carries its branch',
    currency: 'USD',
    labels: [label('branch', 'Branch', 'Which branch earned the sale or cost?', [{ code: 'D', name: 'Downtown' }, { code: 'H', name: 'Harbor' }, { code: 'M', name: 'Mall' }])],
    rows: [
      { from: 'Downtown sales', account: '4000', amountCents: 80_000, labels: { branch: 'D' } },
      { from: 'Harbor sales', account: '4000', amountCents: 60_000, labels: { branch: 'H' } },
      { from: 'Mall sales', account: '4000', amountCents: 50_000, labels: { branch: 'M' } },
      { from: 'Bank', account: '1010', amountCents: 130_000 },
      { from: 'Kitchen equipment', account: '1500', amountCents: 50_000 },
      { from: 'Loan', account: '2500', amountCents: 20_000 },
      { from: 'Owner capital', account: '3000', amountCents: 40_000 },
      { from: 'Downtown supplies', account: '5100', amountCents: 40_000, labels: { branch: 'D' } },
      { from: 'Head office rent', account: '5000', amountCents: 30_000 },
    ],
    first: {
      bill: { text: 'Restaurant supplies', account: '5100', labels: { branch: 'D' } },
      invoice: { text: 'Mall catering sales', account: '4000', labels: { branch: 'M' } },
      bank: { text: 'POS FEE', account: '5200', labels: { branch: 'H' } },
    },
    questions: [{ ask: 'How is head office rent shared between the three branches?', assumed: 'Downtown carries it until you answer.' }],
  },
  {
    title: 'builder with ten jobs: every job has its own value and every old balance is kept to the cent',
    currency: 'USD',
    labels: [label('job', 'Job', 'Which job is this cost or billing for?', Array.from({ length: 10 }, (_, i) => ({ code: `J${i + 1}`, name: `Job ${i + 1}` })))],
    rows: [
      { from: 'Job 1 billing', account: '4000', amountCents: 150_007, labels: { job: 'J1' } },
      { from: 'Job 2 billing', account: '4000', amountCents: 95_003, labels: { job: 'J2' } },
      { from: 'Job 3 billing', account: '4000', amountCents: 90_004, labels: { job: 'J3' } },
      { from: 'Job 4 billing', account: '4000', amountCents: 70_009, labels: { job: 'J4' } },
      { from: 'Site bank', account: '1010', amountCents: 250_000 },
      { from: 'Plant', account: '1500', amountCents: 75_000 },
      { from: 'Equipment loan', account: '2500', amountCents: 50_000 },
      { from: 'Owner capital', account: '3000', amountCents: 99_990 },
      { from: 'Concrete Job 1', account: '5100', amountCents: 120_001, labels: { job: 'J1' } },
      { from: 'Concrete Job 2', account: '5100', amountCents: 80_009, labels: { job: 'J2' } },
      { from: 'Site rent', account: '5000', amountCents: 30_003 },
    ],
    rules: [
      { contains: 'CONCRETE JOB 2', account: '5100', labels: { job: 'J2' } },
      { contains: 'PLANT HIRE JOB 3', account: '5000', labels: { job: 'J3' } },
      { contains: 'JOB 4 STAGE', account: '4000', labels: { job: 'J4' } },
    ],
    first: {
      bill: { text: 'Concrete pour J-1', account: '5100', labels: { job: 'J1' } },
      invoice: { text: 'Progress billing J-1', account: '4000', labels: { job: 'J1' } },
      bank: { text: 'PLANT HIRE JOB 3', account: '5000', labels: { job: 'J3' } },
    },
    questions: [
      { ask: 'Which job owns the site bank account?', assumed: 'Shared by all jobs; job labels stay on income and cost lines.' },
      { ask: 'Is the plant hired to Job 3 weekly?', assumed: 'Weekly plant hire is posted to Job 3.' },
    ],
  },
  {
    title: 'online shop with two warehouses: stock and sales use warehouse and channel labels',
    currency: 'GBP',
    labels: [
      label('warehouse', 'Warehouse', 'Which warehouse holds or sends this?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }]),
      label('channel', 'Channel', 'Where was this sold?', [{ code: 'WEB', name: 'Web shop' }, { code: 'MKT', name: 'Marketplace' }]),
    ],
    rows: [
      { from: 'Web sales', account: '4000', amountCents: 140_030, labels: { channel: 'WEB', warehouse: 'N' } },
      { from: 'Marketplace sales', account: '4000', amountCents: 70_020, labels: { channel: 'MKT', warehouse: 'S' } },
      { from: 'Shop bank', account: '1010', amountCents: 180_045 },
      { from: 'Stock North', account: '1200', amountCents: 60_010, labels: { warehouse: 'N' } },
      { from: 'Stock South', account: '1200', amountCents: 40_020, labels: { warehouse: 'S' } },
      { from: 'Packing plant', account: '1500', amountCents: 30_005 },
      { from: 'Owner capital', account: '3000', amountCents: 100_030 },
    ],
    first: {
      bill: { text: 'Courier fee', account: '5200', labels: { channel: 'WEB', warehouse: 'N' } },
      invoice: { text: 'Web shop sales', account: '4000', labels: { channel: 'WEB', warehouse: 'N' } },
      bank: { text: 'MARKETPLACE SALES payout', account: '4000', labels: { channel: 'MKT', warehouse: 'S' } },
    },
    questions: [{ ask: 'Does every marketplace sale leave the South warehouse?', assumed: 'Yes, until you say otherwise.' }],
  },
  {
    title: 'agency with four people: time and costs follow client and project',
    currency: 'EUR',
    labels: [
      label('client', 'Client', 'Who is this time or cost for?', [{ code: 'C1', name: 'Client One' }, { code: 'C2', name: 'Client Two' }]),
      label('project', 'Project', 'Which project is this for?', [{ code: 'P1', name: 'Retainer' }, { code: 'P2', name: 'Website' }]),
    ],
    rows: [
      { from: 'Retainer revenue', account: '4000', amountCents: 200_000, labels: { client: 'C1', project: 'P1' } },
      { from: 'Website revenue', account: '4000', amountCents: 100_000, labels: { client: 'C2', project: 'P2' } },
      { from: 'Agency bank', account: '1010', amountCents: 200_000 },
      { from: 'Laptops', account: '1500', amountCents: 25_000 },
      { from: 'Owner capital', account: '3000', amountCents: 60_000 },
      { from: 'Salaries', account: '5400', amountCents: 120_000 },
      { from: 'Client One travel', account: '5300', amountCents: 15_000, labels: { client: 'C1', project: 'P1' } },
    ],
    first: {
      bill: { text: 'Client C1 travel', account: '5300', labels: { client: 'C1', project: 'P1' } },
      invoice: { text: 'Retainer C1 monthly', account: '4000', labels: { client: 'C1', project: 'P1' } },
      bank: { text: 'WEBSITE C2 milestone', account: '4100', labels: { client: 'C2', project: 'P2' } },
    },
    questions: [{ ask: 'Is the retainer billed at the start of each month?', assumed: 'Yes, one retainer invoice each month.' }],
  },
  {
    title: 'clinic group in yen: country, currency and clinic values outside the US example',
    currency: 'JPY',
    business: { name: 'Kansai Clinic Group', legalName: 'Kansai Clinic Group KK', country: 'JP', timezone: 'Asia/Tokyo', address: { line1: '2-1 Shibuya', city: 'Tokyo', country: 'JP' } },
    labels: [label('clinic', 'Clinic', 'Which clinic is this for?', [{ code: 'T', name: 'Tokyo Clinic' }, { code: 'O', name: 'Osaka Clinic' }])],
    rows: [
      { from: 'Tokyo visits', account: '4000', amountCents: 4_000_000, labels: { clinic: 'T' } },
      { from: 'Osaka visits', account: '4000', amountCents: 2_500_000, labels: { clinic: 'O' } },
      { from: 'Clinic bank', account: '1010', amountCents: 5_000_000 },
      { from: 'Medical equipment', account: '1500', amountCents: 2_000_000 },
      { from: 'Owner capital', account: '3000', amountCents: 3_000_000 },
      { from: 'Clinic rent', account: '5000', amountCents: 1_500_000, labels: { clinic: 'T' } },
      { from: 'Nursing wages', account: '5400', amountCents: 1_000_000 },
    ],
    first: {
      bill: { text: 'Clinic supplies', account: '5100', labels: { clinic: 'T' } },
      invoice: { text: 'Tokyo visits batch', account: '4000', labels: { clinic: 'T' } },
      bank: { text: 'OSAKA VISITS card', account: '4000', labels: { clinic: 'O' } },
    },
    questions: [{ ask: 'Are nursing wages shared equally between Tokyo and Osaka?', assumed: 'Shared equally until you answer.' }],
  },
];

function build(spec: Spec): { plan: SetupPlan; oldFile: OldAccount[] } {
  const accounts = [...BASE_ACCOUNTS, ...(spec.accounts ?? [])];
  const accountOf = new Map(accounts.map(a => [a.code, a]));
  // An opening balance line cannot keep different label sets merged into one account, so these fixtures keep old-trial-balance labels only where the account has one label set.
  const labelSetsByAccount = new Map<string, Set<string>>();
  for (const row of spec.rows) {
    const sets = labelSetsByAccount.get(row.account) ?? new Set<string>();
    sets.add(JSON.stringify(row.labels ?? {}));
    labelSetsByAccount.set(row.account, sets);
  }
  const oldAccounts = spec.rows.map(r => ({
    from: r.from, account: r.account,
    ...(r.labels && labelSetsByAccount.get(r.account)?.size === 1 ? { labels: r.labels } : {}),
  }));
  const oldBalances = spec.rows.map(r => ({ from: r.from, amountCents: r.amountCents }));
  const opening = new Map<string, number>();
  for (const row of spec.rows) opening.set(row.account, (opening.get(row.account) ?? 0) + row.amountCents);
  const firstRule = { contains: spec.bankRuleContains ?? spec.first.bank.text, account: spec.first.bank.account, ...(spec.first.bank.labels ? { labels: spec.first.bank.labels } : {}) };
  const whatGoesWhere = spec.whatGoesWhere ?? [
    { when: spec.first.bill.text, account: spec.first.bill.account, ...(spec.first.bill.labels ? { labels: spec.first.bill.labels } : {}) },
    { when: spec.first.invoice.text, account: spec.first.invoice.account, ...(spec.first.invoice.labels ? { labels: spec.first.invoice.labels } : {}) },
  ];
  const plan = {
    business: { currency: spec.currency, ...spec.business },
    labels: spec.labels,
    accounts,
    oldAccounts,
    oldBalances,
    openingBalances: { date: '2026-01-01', lines: [...opening].map(([account, amountCents]) => ({ account, amountCents })) },
    rules: [...(spec.rules ?? []), firstRule],
    owners: spec.owners ?? [],
    whatGoesWhere,
    questions: spec.questions,
    stillToSetUp: [],
  } as unknown as SetupPlan;
  const oldFile: OldAccount[] = spec.rows.map(r => ({
    name: r.from,
    type: accountOf.get(r.account)!.type,
    amountCents: r.amountCents,
  }));
  return { plan, oldFile };
}

const WS = 'ws-six';
const OWNER = 'owner-six';
const ACCOUNTANT = 'accountant-six';

function fresh(currency: string): SerialDb {
  const db = new SerialDb();
  db.seed(`workspaces/${WS}`, { id: WS, uid: OWNER, name: 'New books', currency, members: [OWNER, ACCOUNTANT], roles: { [OWNER]: 'owner', [ACCOUNTANT]: 'accountant' } });
  return db;
}

async function seedPartner(db: SerialDb): Promise<AgentGrantContext> {
  const now = new Date().toISOString();
  const grant = {
    id: 'grant-six', workspaceId: WS, clientId: 'claude', clientName: 'Outside AI', clientVersion: '1.0',
    personId: OWNER, operations: ['setup.prepare'], fields: [], sources: ['partner-upload'], purpose: 'Set up the books once',
    budget: { ...PARTNER_DEFAULT_BUDGET }, status: 'active', policyVersion: PARTNER_POLICY_VERSION,
    oauthFlow: 'authorization_code', expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdAt: now, updatedAt: now, revokedAt: null, tokenVersion: 1, usage: null,
  } as unknown as AgentGrantRecord;
  db.seed(`agentGrants/${grant.id}`, grant as unknown as Record<string, unknown>);
  return {
    grant, client: { id: 'client-six', workspaceId: WS, clientId: 'claude', name: 'Outside AI', status: 'active', createdBy: OWNER, createdAt: now, updatedAt: now } as never,
    workspace: db.read(`workspaces/${WS}`)!, workspaceId: WS, personId: OWNER, role: 'owner', plan: 'pro',
    grantOperations: ['setup.prepare'], tokenScope: ['setup.prepare'], operations: ['setup.prepare'],
    fields: [], sources: ['partner-upload'], purpose: 'Set up the books once', budget: grant.budget,
  } as unknown as AgentGrantContext;
}

async function saveThroughWay(way: 'window' | 'flo' | 'connected-ai', spec: Spec, plan: SetupPlan, oldFile: OldAccount[], db: SerialDb) {
  if (way === 'window') return saveSetupPlan(db as unknown as Firestore, { workspaceId: WS, actor: { uid: OWNER }, plan, oldAccounts: oldFile, sampleLines: [spec.first.bill.text, spec.first.invoice.text, spec.first.bank.text] });
  if (way === 'flo') {
    const input = setupPlanCommandInput.parse({ plan, oldAccounts: oldFile, sampleLines: [spec.first.bill.text, spec.first.invoice.text, spec.first.bank.text] });
    const key = spec.title.split(' ')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const outcome = await runRegisteredCommand(syntheticReq(OWNER, `flo-${key}`, input), { definition: commandRegistry.get('workspace.setupplan')!, workspaceId: WS, input }, runnerDependencies(db));
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
    return (outcome.data as unknown as { saved: Awaited<ReturnType<typeof saveSetupPlan>> }).saved;
  }
  const context = await seedPartner(db);
  const read = await runPartnerOperation(db as unknown as Firestore, context, 'setup.prepare', async () => ({ ...await readSetupState(db as unknown as Firestore, WS), instructions: SETUP_INSTRUCTIONS }));
  assert.equal(read.instructions, SETUP_INSTRUCTIONS);
  const prepared = await runPartnerOperation(db as unknown as Firestore, context, 'setup.prepare', async () => {
    const preview = setupPlanPreviewShape(plan, [spec.first.bill.text, spec.first.invoice.text, spec.first.bank.text], oldFile);
    if (!preview.ready) return { ready: false, problems: preview.problems, preview, pending: false as const };
    const pending = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: WS, uid: OWNER, clientName: context.client.name, plan, sampleLines: [spec.first.bill.text, spec.first.invoice.text, spec.first.bank.text], oldAccounts: oldFile });
    return { ready: true, ...pending };
  });
  assert.equal(prepared.ready, true);
  assert.equal(prepared.pending, true);
  if (!('id' in prepared)) throw new Error('connected AI did not prepare a pending plan');
  assert.equal(db.entries('chartAccounts').length, 0, 'nothing is saved before the person says yes');
  return approvePendingSetupPlan(db as unknown as Firestore, { uid: OWNER }, WS, prepared.id, prepared.revision);
}

function accountIds(db: SerialDb): Map<string, string> {
  return new Map(db.entries('chartAccounts').map(e => [String(e.data.code), e.id]));
}

function openingEntry(db: SerialDb): Record<string, unknown> {
  const rows = db.entries('transactions').map(e => e.data as Record<string, unknown>).filter(t => (t.metadata as { type?: string } | undefined)?.type === 'opening-balance');
  assert.equal(rows.length, 1, 'one opening entry');
  return rows[0]!;
}

async function assertFirstLinesLand(spec: Spec, plan: SetupPlan, db: SerialDb) {
  const tries = setupPlanTry(plan, [spec.first.bill.text, spec.first.invoice.text, spec.first.bank.text]);
  assert.deepEqual(tries.map(t => t.account?.code), [spec.first.bill.account, spec.first.invoice.account, spec.first.bank.account], `${spec.title}: plan answers all three first lines without another question`);
  const ids = accountIds(db);
  const billExpected = tries[0]!;
  const invoiceExpected = tries[1]!;
  const bankExpected = tries[2]!;
  const dims = (t: (typeof tries)[number]) => Object.fromEntries(t.labels.map(l => [l.label, l.value]));

  db.seed('customers/cust-six', { id: 'cust-six', workspaceId: WS, customerId: 'cust-six', name: 'First Customer' });
  db.seed('vendors/vend-six', { id: 'vend-six', workspaceId: WS, vendorId: 'vend-six', name: 'First Supplier' });

  const invoiceInput = {
    invoice: {
      workspaceId: WS, status: 'pending', date: '2026-02-10', customerId: 'cust-six', customerName: 'First Customer', number: 'INV-1',
      currency: spec.currency, amountCents: 10_000,
      items: [{ id: 'item-1', description: spec.first.invoice.text, quantity: 1, amountCents: 10_000, accountId: ids.get(spec.first.invoice.account)!, dimensions: dims(invoiceExpected) }],
    },
  };
  const key = spec.title.split(' ')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  const invoiceOutcome = await runRegisteredCommand(syntheticReq(OWNER, `inv-${key}`, invoiceInput), { definition: commandRegistry.get('invoice.create')!, workspaceId: WS, input: invoiceInput }, runnerDependencies(db));
  assert.equal(invoiceOutcome.ok, true, invoiceOutcome.ok ? '' : invoiceOutcome.message);
  const invoiceTransactions = ((invoiceOutcome.data as { transactions?: Array<{ lines?: Array<{ accountId: string; dimensions?: Record<string, string> }> }> }).transactions ?? []);
  const invoiceLine = invoiceTransactions.flatMap(t => t.lines ?? []).find(l => l.accountId === ids.get(spec.first.invoice.account));
  assert.ok(invoiceLine, 'the first invoice posted to the planned sales account');
  assert.deepEqual(invoiceLine!.dimensions ?? {}, dims(invoiceExpected), 'the first invoice kept the labels answered in setup');

  const billInput = {
    bill: {
      workspaceId: WS, status: 'approved', date: '2026-02-11', dueDate: '2026-03-13', vendorId: 'vend-six', vendorName: 'First Supplier',
      number: 'B-1', currency: spec.currency, amountCents: 5_000,
      splits: [{ accountId: ids.get(spec.first.bill.account)!, amountCents: 5_000, dimensions: dims(billExpected) }],
    },
  };
  const billOutcome = await runRegisteredCommand(syntheticReq(OWNER, `bill-${key}`, billInput), { definition: commandRegistry.get('bill.create')!, workspaceId: WS, input: billInput }, runnerDependencies(db));
  assert.equal(billOutcome.ok, true, billOutcome.ok ? '' : billOutcome.message);
  const billTransactions = ((billOutcome.data as { transactions?: Array<{ lines?: Array<{ accountId: string; dimensions?: Record<string, string> }> }> }).transactions ?? []);
  const billLine = billTransactions.flatMap(t => t.lines ?? []).find(l => l.accountId === ids.get(spec.first.bill.account));
  assert.ok(billLine, 'the first bill posted to the planned cost account');
  assert.deepEqual(billLine!.dimensions ?? {}, dims(billExpected), 'the first bill kept the labels answered in setup');

  const { rules, context } = await loadBankRuleInputs(db as unknown as Firestore, null, WS);
  const suggestion = suggestFromRules(rules, { description: spec.first.bank.text, amountCents: -4_200, date: '2026-02-12' }, context);
  assert.ok(suggestion, 'the saved rule matched the first bank line');
  assert.equal(suggestion!.accountId, ids.get(spec.first.bank.account), 'the first bank line chose the planned account');
  assert.deepEqual(suggestion!.dimensions, dims(bankExpected), 'the first bank line got the planned labels');
}

describe('six §18 companies through all three doors, one save each', () => {
  for (const spec of specs) {
    test(`${spec.title}`, async () => {
      const { plan, oldFile } = build(spec);
      assert.deepEqual(setupPlanProblems(plan, oldFile), [], spec.title);
      assert.ok(plan.questions.length <= 2, `${spec.title}: only the few questions that remain`);
      const expected = new Map<string, number>();
      const oldByFrom = new Map(plan.oldAccounts.map(r => [r.from, r.account]));
      for (const row of plan.oldBalances ?? []) {
        const account = oldByFrom.get(row.from)!;
        expected.set(account, (expected.get(account) ?? 0) + row.amountCents);
      }
      const balance = (plan.oldBalances ?? []).reduce((sum, row) => {
        const type = plan.accounts.find(a => a.code === oldByFrom.get(row.from))!.type;
        return sum + (type === 'asset' || type === 'expense' ? row.amountCents : -row.amountCents);
      }, 0);
      assert.equal(balance, 0, `${spec.title}: the old trial balance balances`);

      for (const way of ['window', 'flo', 'connected-ai'] as const) {
        const db = fresh(spec.currency);
        const saved = await saveThroughWay(way, spec, plan, oldFile, db);
        assert.equal(saved.openingBalances, expected.size, `${spec.title}/${way}: all opening lines saved`);
        assert.equal(saved.notSaved, 0, `${spec.title}/${way}: nothing left out`);
        assert.equal(db.entries('transactions').filter(e => (e.data.metadata as { type?: string } | undefined)?.type !== 'opening-balance').length, 0, 'one save posts only the opening entry');

        const ids = accountIds(db);
        const opening = openingEntry(db);
        const lines = (opening.lines as Array<{ accountId: string; amountCents: number }>);
        assert.equal(lines.reduce((sum, l) => sum + l.amountCents, 0), 0, 'the opening entry balances');
        for (const [code, cents] of expected) {
          const line = lines.find(l => l.accountId === ids.get(code));
          assert.ok(line, `${spec.title}/${way}: opening line for account ${code}`);
          assert.equal(Math.abs(line!.amountCents), cents, `${spec.title}/${way}: account ${code} equals old trial balance to the cent`);
        }
        assert.equal(lines.length, expected.size, 'no extra balance line is added when the old trial balance balances');
        assert.equal(db.entries('transactions').filter(e => (e.data.metadata as { type?: string } | undefined)?.type === 'opening-balance').length, 1);

        await assertFirstLinesLand(spec, plan, db);
      }
    });
  }
});

describe('repeat, lost connection and two people saving at once give one setup', () => {
  test('two tries, a stop in the middle and two owners at once leave no doubled entries', async () => {
    const builder = specs.find(s => s.title.startsWith('builder'))!;
    const { plan, oldFile } = build(builder);
    const values = builder.labels.reduce((sum, l) => sum + l.values.length, 0);
    const plannedAccounts = plan.accounts.length + 1;

    // two tries through Flo
    const flopDb = fresh(builder.currency);
    const input = setupPlanCommandInput.parse({ plan, oldAccounts: oldFile, sampleLines: [builder.first.bill.text, builder.first.invoice.text, builder.first.bank.text] });
    const runFlo = (tryNo: number) => runRegisteredCommand(syntheticReq(OWNER, `flo-repeat-${tryNo}`, input), { definition: commandRegistry.get('workspace.setupplan')!, workspaceId: WS, input }, runnerDependencies(flopDb));
    assert.equal((await runFlo(1)).ok, true);
    const countsAfterFirst = {
      accounts: flopDb.entries('chartAccounts').length,
      nodes: flopDb.entries('dimensionNodes').length,
      rules: flopDb.entries('autoRules').length,
      transactions: flopDb.entries('transactions').length,
    };
    assert.equal((await runFlo(2)).ok, true);
    assert.deepEqual({
      accounts: flopDb.entries('chartAccounts').length,
      nodes: flopDb.entries('dimensionNodes').length,
      rules: flopDb.entries('autoRules').length,
      transactions: flopDb.entries('transactions').length,
    }, countsAfterFirst, 'a second try saves nothing again');
    assert.equal(countsAfterFirst.accounts, plannedAccounts);
    assert.equal(countsAfterFirst.nodes, values);
    assert.equal(countsAfterFirst.rules, plan.rules.length);
    assert.equal(typeof openingEntry(flopDb).id, 'string');

    // two tries of the connected-AI plan leave one waiting plan and one setup after the yes
    const aiDb = fresh(builder.currency);
    await seedPartner(aiDb);
    const prepare = () => preparePendingSetupPlan(aiDb as unknown as Firestore, { workspaceId: WS, uid: OWNER, clientName: 'Outside AI', plan, oldAccounts: oldFile, sampleLines: [builder.first.bank.text] });
    const firstPending = await prepare();
    const secondPending = await prepare();
    assert.equal(firstPending.id, secondPending.id, 'the same plan is one waiting plan');
    assert.equal((aiDb.read(`setupPlanSaves/${WS}`)?.pending as unknown[] | undefined)?.length, 1);
    await approvePendingSetupPlan(aiDb as unknown as Firestore, { uid: OWNER }, WS, firstPending.id, firstPending.revision);
    const aiCounts = {
      accounts: aiDb.entries('chartAccounts').length,
      nodes: aiDb.entries('dimensionNodes').length,
      rules: aiDb.entries('autoRules').length,
      transactions: aiDb.entries('transactions').length,
    };
    assert.deepEqual(aiCounts, countsAfterFirst, 'the connected AI saves the same one setup');
    const again = await saveSetupPlan(aiDb as unknown as Firestore, { workspaceId: WS, actor: { uid: OWNER }, plan, oldAccounts: oldFile });
    assert.equal(again.alreadySaved, true, 'a lost answer after the save returns the saved setup');
    assert.equal(aiDb.entries('transactions').length, aiCounts.transactions, 'no second opening entry');

    // lost connection in the middle: copy the state after accounts were kept and marked, then resume
    const fullDb = fresh(builder.currency);
    await saveSetupPlan(fullDb as unknown as Firestore, { workspaceId: WS, actor: { uid: OWNER }, plan, oldAccounts: oldFile });
    const savedDoc = fullDb.read(`setupPlanSaves/${WS}`)!;
    const resumedDb = fresh(builder.currency);
    for (const row of fullDb.entries('chartAccounts')) resumedDb.seed(`chartAccounts/${row.id}`, row.data);
    resumedDb.seed(`setupPlanSaves/${WS}`, { workspaceId: WS, planHash: savedDoc.planHash, status: 'partial', steps: { accounts: true } });
    const resumed = await saveSetupPlan(resumedDb as unknown as Firestore, { workspaceId: WS, actor: { uid: OWNER }, plan, oldAccounts: oldFile });
    assert.equal(resumed.alreadySaved, false);
    assert.equal(resumed.accounts, plan.accounts.length);
    assert.equal(resumed.openingBalances, 7);
    assert.deepEqual({
      accounts: resumedDb.entries('chartAccounts').length,
      nodes: resumedDb.entries('dimensionNodes').length,
      rules: resumedDb.entries('autoRules').length,
      transactions: resumedDb.entries('transactions').length,
      opening: resumedDb.entries('transactions').filter(e => (e.data.metadata as { type?: string } | undefined)?.type === 'opening-balance').length,
    }, { accounts: plannedAccounts, nodes: values, rules: plan.rules.length, transactions: 1, opening: 1 }, 'the resumed save kept the accounts once and finished the rest once');
    const openingLines = (db: SerialDb) => ((openingEntry(db).lines as Array<{ accountId: string; amountCents: number }>)).map(l => [l.accountId, l.amountCents]).sort();
    assert.deepEqual(openingLines(resumedDb), openingLines(fullDb), 'the resumed setup has the same single opening entry as a clean save');

    // two people saving at once (owner and accountant)
    const raceDb = fresh(builder.currency);
    const [a, b] = await Promise.all([
      saveSetupPlan(raceDb as unknown as Firestore, { workspaceId: WS, actor: { uid: OWNER }, plan, oldAccounts: oldFile }),
      saveSetupPlan(raceDb as unknown as Firestore, { workspaceId: WS, actor: { uid: ACCOUNTANT }, plan, oldAccounts: oldFile }),
    ]);
    assert.equal([a, b].filter(r => !r.alreadySaved).length, 1, 'one person saves, the other gets the same setup');
    assert.deepEqual({
      accounts: raceDb.entries('chartAccounts').length,
      nodes: raceDb.entries('dimensionNodes').length,
      rules: raceDb.entries('autoRules').length,
      transactions: raceDb.entries('transactions').length,
    }, countsAfterFirst, 'two people at once do not double accounts, labels, rules or the opening entry');
  });

  test('measured first setup on the builder (10 jobs) uses 2 requests and 0 evidence papers', async () => {
    const builder = specs.find(s => s.title.startsWith('builder'))!;
    const { plan, oldFile } = build(builder);
    const db = fresh(builder.currency);
    const context = await seedPartner(db);
    const read = await runPartnerOperation(db as unknown as Firestore, context, 'setup.prepare', async () => ({ ...await readSetupState(db as unknown as Firestore, WS), instructions: SETUP_INSTRUCTIONS }));
    assert.ok(read.instructions.length > 0);
    const prepared = await runPartnerOperation(db as unknown as Firestore, context, 'setup.prepare', async () => {
      const preview = setupPlanPreviewShape(plan, [builder.first.bill.text, builder.first.invoice.text, builder.first.bank.text], oldFile);
      assert.equal(preview.ready, true);
      return preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: WS, uid: OWNER, clientName: context.client.name, plan, oldAccounts: oldFile, sampleLines: [builder.first.bill.text, builder.first.invoice.text, builder.first.bank.text] });
    });
    const beforeYes = db.read(`agentGrants/${context.grant.id}`)?.usage as { requests: number; evidence: number; proposals: number };
    assert.equal(beforeYes.requests, 2, 'one setup read and one setup prepare');
    assert.equal(beforeYes.evidence, 0, 'setup uses no evidence paper submission');
    assert.equal(beforeYes.proposals, 0);
    assert.equal(db.entries('chartAccounts').length, 0, 'still nothing saved before the owner says yes');
    await approvePendingSetupPlan(db as unknown as Firestore, { uid: OWNER }, WS, prepared.id, prepared.revision);
    const afterYes = db.read(`agentGrants/${context.grant.id}`)?.usage as { requests: number; evidence: number; proposals: number };
    assert.equal(afterYes.requests, 2, 'the owner’s yes is not another connection request');
    assert.equal(afterYes.evidence, 0);
    assert.equal(afterYes.proposals, 0);
    assert.ok(afterYes.requests < PARTNER_DEFAULT_BUDGET.requestsPerDay);
    assert.ok(afterYes.evidence < PARTNER_DEFAULT_BUDGET.evidencePerDay);
    assert.equal(PARTNER_DEFAULT_BUDGET.requestsPerDay, 500);
    assert.equal(PARTNER_DEFAULT_BUDGET.evidencePerDay, 50);
    assert.equal(plan.labels.reduce((n, l) => n + l.values.length, 0), 10);
    assert.equal(plan.oldBalances?.length, 11);
  });
});
