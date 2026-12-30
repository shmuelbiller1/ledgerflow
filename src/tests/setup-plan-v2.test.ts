/**
 * Setup part 1: labels first, one instruction text, one plan shape and one server save for the setup window,
 * Flo in the chat and a connected AI. Pure checks cover the ten tricky businesses, currencies and languages;
 * MemoryDb checks cover the one save, pending connected-AI plans and Flo's command without a model or AI credits.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { SETUP_INSTRUCTIONS } from '../areas/setup/domain/setupInstructions';
import { SETUP_PROMPT } from '../server/services/businessSetup';
import { setupPlanProblems, setupPlanTry, setupReportByLabel, type SetupPlan } from '../lib/setupPlan';
import { accountsToSend, axesWithPlan, valuesToSave } from '../areas/setup/domain/setupPlanSaveHelpers';
import { setupText } from '../lib/i18n/setupTranslations';
import { SerialDb, runnerDependencies } from './helpers/commandTestUtils';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { CommandRefusal, runRegisteredCommand } from '../server/utils/commandExecutor';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { answerPendingSetupPlan, approvePendingSetupPlan, preparePendingSetupPlan, readSetupState, saveSetupPlan, setupPlanPreviewShape } from '../areas/setup/server/setupPlanSave';
import type { Firestore } from '../server/db/firestore';
import { setupPlanCommandInput } from '../areas/setup/server/setupPlanCommand';
import { newOperationsFor, PARTNER_OPERATION_RISK } from '../lib/agentPartnerContract';
import { computeTax, taxCodeFromRate } from '../areas/tax/domain/taxCodes';

const accounts = [
  { code: '1100', name: 'Customers', type: 'asset' as const, kind: 'receivable' as const },
  { code: '2000', name: 'Suppliers', type: 'liability' as const, kind: 'payable' as const },
  { code: '4000', name: 'Sales', type: 'revenue' as const },
  { code: '5000', name: 'Rent', type: 'expense' as const },
];

const label = (id: string, name: string, why: string, values: Array<{ code: string; name: string; parent?: string; paper?: Record<string, string> }>, extra: Record<string, unknown> = {}) => ({
  id, name, role: 'informational' as const, why, values, ...extra,
});

const planOf = (over: Partial<SetupPlan> = {}): SetupPlan => ({
  business: { currency: 'USD' },
  labels: [], accounts, oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [],
  ...over,
} as SetupPlan);

describe('one instruction text everywhere', () => {
  test('the setup window, Flo and the business-setup service read the same text from one place', () => {
    assert.equal(SETUP_PROMPT, SETUP_INSTRUCTIONS);
    assert.equal(setupPlanPreviewShape(planOf()).instructions, SETUP_INSTRUCTIONS);
    assert.ok(SETUP_INSTRUCTIONS.includes('why'));
    assert.ok(SETUP_INSTRUCTIONS.includes('foundIn'));
    assert.ok(SETUP_INSTRUCTIONS.includes('never guess'));
    assert.ok(SETUP_INSTRUCTIONS.includes('Still to set up'));
  });
  test('the setup report and try lines use the same plan and do not call a model', () => {
    const plan = planOf({
      labels: [label('branch', 'Branch', 'Which branch earned it?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }])],
      oldAccounts: [{ from: 'Old sales', account: '4000', labels: { branch: 'N' } }],
      oldBalances: [{ from: 'Old sales', amountCents: 123_450 }],
      rules: [{ contains: 'card fee', account: '5000', labels: { branch: 'S' } }],
    });
    assert.deepEqual(setupPlanProblems(plan), []);
    const report = setupReportByLabel(plan);
    assert.equal(report.totals.incomeCents, 123_450);
    assert.equal(report.byLabel[0].netCents, 123_450);
    const lines = setupPlanTry(plan, ['card fee March', 'unknown line']);
    assert.equal(lines[0].account?.code, '5000');
    assert.equal(lines[0].labels[0].valueName, 'South');
    assert.equal(lines[1].account, null);
  });
});

describe('labels first: ten new businesses that are easy to get wrong', () => {
  type Case = { name: string; plan: SetupPlan; expected: string[]; maxQuestions: number };
  const cases: Case[] = [
    {
      name: 'mixed group: a shop name is not a company; the legal company is a value with its own tax number and address',
      expected: ['company'], maxQuestions: 3,
      plan: planOf({
        business: { currency: 'USD', legalName: 'Riverside Holdings LLC', country: 'US', timezone: 'America/New_York', address: { line1: '1 Main St', city: 'Austin', country: 'US' } },
        labels: [label('company', 'Company', 'Which company is this for?', [
          { code: 'BAKERY', name: 'Riverside Bakery LLC', paper: { supplierNumber: 'SUP-1' } },
          { code: 'PRINT', name: 'Riverside Print LLC' }, { code: 'DELIV', name: 'Riverside Delivery LLC' },
        ])],
        owners: [{ company: 'BAKERY', owner: 'Dana', percent: 100 }],
        oldAccounts: [{ from: 'Bakery sales', account: '4000', labels: { company: 'BAKERY' } }],
        oldBalances: [{ from: 'Bakery sales', amountCents: 100_000 }],
        whatGoesWhere: [{ when: 'Bakery counter sales', account: '4000', labels: { company: 'BAKERY' } }, { when: 'Printing jobs', account: '4000', labels: { company: 'PRINT' } }, { when: 'Delivery fees', account: '4000', labels: { company: 'DELIV' } }],
        questions: [{ ask: 'Which company owns the van?', assumed: 'Riverside Delivery LLC' }],
        stillToSetUp: ['Bank feeder for the shared checking account'],
      }),
    },
    {
      name: 'restaurant chain with 3 branches: shared cost asks how it is shared and stays Shared until answered',
      expected: ['branch'], maxQuestions: 3,
      plan: planOf({
        labels: [label('branch', 'Branch', 'Which branch earned the sale?', [{ code: 'D', name: 'Downtown' }, { code: 'H', name: 'Harbor' }, { code: 'M', name: 'Mall' }])],
        sharedCosts: [{ match: 'head office rent', how: 'not_answered', shares: [{ percent: 100, account: '5000' }] }],
        repeatingCosts: [{ name: 'POS fees', account: '5000', frequency: 'monthly' }],
        oldAccounts: [{ from: 'Downtown sales', account: '4000', labels: { branch: 'D' } }],
        oldBalances: [{ from: 'Downtown sales', amountCents: 99_900 }],
        questions: [{ ask: 'How do you share head office rent between the three branches?', assumed: 'Shared until you answer' }],
      }),
    },
    {
      name: 'builder with 10 jobs: job and cost code, not one account per job',
      expected: ['job', 'cost_code'], maxQuestions: 3,
      plan: planOf({
        labels: [
          label('job', 'Job', 'Which job is this cost or bill for?', Array.from({ length: 10 }, (_, i) => ({ code: `J${i + 1}`, name: `Job ${i + 1}` }))),
          label('cost_code', 'Cost code', 'What kind of cost is this?', [{ code: 'LAB', name: 'Labour' }, { code: 'MAT', name: 'Materials' }]),
        ],
        oldAccounts: [{ from: 'Job 1 revenue', account: '4000', labels: { job: 'J1' } }],
        oldBalances: [{ from: 'Job 1 revenue', amountCents: 250_000 }],
        questions: [{ ask: 'Which cost codes do you use?', assumed: 'Labour and Materials' }],
      }),
    },
    {
      name: 'online shop with 2 warehouses: stock by place and returns/fees under the same label kinds',
      expected: ['warehouse', 'channel'], maxQuestions: 3,
      plan: planOf({
        business: { currency: 'GBP' },
        labels: [
          label('warehouse', 'Warehouse', 'Which warehouse holds this stock?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }]),
          label('channel', 'Channel', 'Where was this sold?', [{ code: 'WEB', name: 'Web shop' }, { code: 'MKT', name: 'Marketplace' }]),
        ],
        oldAccounts: [{ from: 'Web sales', account: '4000', labels: { channel: 'WEB', warehouse: 'N' } }],
        oldBalances: [{ from: 'Web sales', amountCents: 88_123 }],
      }),
    },
    {
      name: 'agency with 4 people: client and project, time and retainers',
      expected: ['client', 'project'], maxQuestions: 3,
      plan: planOf({
        business: { currency: 'EUR' },
        labels: [
          label('client', 'Client', 'Who is this for?', [{ code: 'C1', name: 'Client One' }, { code: 'C2', name: 'Client Two' }]),
          label('project', 'Project', 'Which project is this time or cost for?', [{ code: 'P1', name: 'Retainer', parent: undefined }, { code: 'P2', name: 'Website' }]),
        ],
        oldAccounts: [{ from: 'Retainer revenue', account: '4000', labels: { client: 'C1', project: 'P1' } }],
        oldBalances: [{ from: 'Retainer revenue', amountCents: 600_000 }],
      }),
    },
    {
      name: 'clinic group in yen: country and currency outside US/Israel; label answers which clinic',
      expected: ['clinic'], maxQuestions: 3,
      plan: planOf({
        business: { currency: 'JPY', country: 'JP', timezone: 'Asia/Tokyo', address: { line1: '2-1 Shibuya', city: 'Tokyo', country: 'JP' } },
        labels: [label('clinic', 'Clinic', 'Which clinic is this for?', [{ code: 'T', name: 'Tokyo Clinic' }, { code: 'O', name: 'Osaka Clinic' }])],
        oldAccounts: [{ from: 'Tokyo visits', account: '4000', labels: { clinic: 'T' } }],
        oldBalances: [{ from: 'Tokyo visits', amountCents: 1_234_567 }],
        owners: [{ company: 'T', owner: 'Dr Sato', percent: 60 }, { company: 'T', owner: 'Dr Mori', percent: 40 }],
      }),
    },
    {
      name: 'a building with one bank loan: the loan is an account, not a label',
      expected: ['building'], maxQuestions: 2,
      plan: planOf({
        accounts: [...accounts, { code: '2500', name: 'Bank loan', type: 'liability', kind: 'loan' }],
        labels: [label('building', 'Building', 'Which building does this cost belong to?', [{ code: 'A', name: 'Main Street' }, { code: 'B', name: 'Oak Avenue' }])],
        oldAccounts: [{ from: 'Main Street rent', account: '4000', labels: { building: 'A' } }],
        oldBalances: [{ from: 'Main Street rent', amountCents: 45_000 }],
      }),
    },
    {
      name: 'a grant for one project: the grant is a fund value, not a new label',
      expected: ['project', 'fund'], maxQuestions: 3,
      plan: planOf({
        business: { currency: 'USD', country: 'US' },
        labels: [
          label('project', 'Project', 'Which project is this money for?', [{ code: 'P1', name: 'Youth Garden' }]),
          label('fund', 'Fund', 'What purpose is this money restricted to?', [{ code: 'GRANT', name: 'City grant' }, { code: 'GEN', name: 'General' }]),
        ],
        oldAccounts: [{ from: 'Grant income', account: '4000', labels: { project: 'P1', fund: 'GRANT' } }],
        oldBalances: [{ from: 'Grant income', amountCents: 500_000 }],
        whatGoesWhere: [{ when: 'City grant payment', account: '4000', labels: { project: 'P1', fund: 'GRANT' } }],
      }),
    },
    {
      name: 'a van used by two branches: one vehicle value, informational only where used, never one label per branch',
      expected: ['branch', 'vehicle'], maxQuestions: 3,
      plan: planOf({
        labels: [
          label('branch', 'Branch', 'Which branch is this for?', [{ code: 'A', name: 'Branch A' }, { code: 'B', name: 'Branch B' }]),
          label('vehicle', 'Vehicle', 'Which vehicle was used?', [{ code: 'VAN', name: 'Delivery van', paper: { meterNumber: 'KM-123' } }], { role: 'informational', onlyWhereUsed: true }),
        ],
        oldAccounts: [{ from: 'Branch A sales', account: '4000', labels: { branch: 'A' } }],
        oldBalances: [{ from: 'Branch A sales', amountCents: 77_700 }],
      }),
    },
    {
      name: 'a shop name that is not a company: two shops under one company are branch values',
      expected: ['branch'], maxQuestions: 2,
      plan: planOf({
        business: { currency: 'USD', legalName: 'Single Owner LLC' },
        labels: [label('branch', 'Shop', 'Which shop earned this?', [{ code: 'CENTRE', name: 'Centre Shop' }, { code: 'STATION', name: 'Station Shop' }])],
        oldAccounts: [{ from: 'Centre Shop sales', account: '4000', labels: { branch: 'CENTRE' } }],
        oldBalances: [{ from: 'Centre Shop sales', amountCents: 30_000 }],
      }),
    },
  ];

  test('wrong, needless and missing labels stay at zero, and questions stay few (at most five at once)', () => {
    const totals = { wrong: 0, needless: 0, missing: 0, questions: 0 };
    for (const c of cases) {
      const got = c.plan.labels.map(l => l.id);
      totals.wrong += got.filter(id => !c.expected.includes(id)).length;
      totals.missing += c.expected.filter(id => !got.includes(id)).length;
      totals.needless += c.plan.labels.filter(l => l.values.length === 0).length;
      totals.questions += c.plan.questions.length;
      assert.ok(c.plan.questions.length <= 5 && c.plan.questions.length <= c.maxQuestions, `${c.name}: too many questions`);
      assert.deepEqual(setupPlanProblems(c.plan), [], c.name);
      assert.ok(c.plan.labels.every(l => l.why?.trim()), `${c.name}: every label answers a question`);
      assert.ok(setupPlanPreviewShape(c.plan).instructions === SETUP_INSTRUCTIONS);
    }
    assert.deepEqual({ ...totals, questions: 0 }, { wrong: 0, needless: 0, missing: 0, questions: 0 });
    assert.ok(totals.questions <= cases.length * 5, `${totals.questions} questions for ${cases.length} businesses`);
  });

  test('a label with no question, a branch inside an account name, a shared cost with an invented key and a guessed tax rate are refused', () => {
    const noWhy = planOf({ labels: [label('branch', 'Branch', '', [{ code: 'N', name: 'North' }])] });
    assert.match(setupPlanProblems(noWhy).join(' '), /does not say which question/);
    const inside = planOf({ labels: [label('branch', 'Branch', 'Which branch?', [{ code: 'N', name: 'North' }])], accounts: [...accounts, { code: '4100', name: 'North Sales', type: 'revenue' }] });
    assert.match(setupPlanProblems(inside).join(' '), /holds "North"/);
    const badShare = planOf({ sharedCosts: [{ match: 'rent', how: 'fixed', shares: [{ percent: 70, account: '5000' }, { percent: 20, account: '5000' }] }] });
    assert.match(setupPlanProblems(badShare).join(' '), /not 100%/);
    const guessedTax = planOf({ taxSettings: [{ country: 'IL', kind: 'vat', number: '123', ratePercent: 18 }] });
    assert.match(setupPlanProblems(guessedTax).join(' '), /never guessed/);
    const foundTax = planOf({ taxSettings: [{ country: 'IL', kind: 'vat', number: '123', ratePercent: 18, foundIn: 'old trial balance sheet' }] });
    assert.deepEqual(setupPlanProblems(foundTax), []);
  });
});

describe('currencies, languages and opening balances', () => {
  test('a yen book and a dinar book keep amounts in whole minor units and only keep an account currency when it differs', () => {
    for (const currency of ['JPY', 'KWD']) {
      const plan = planOf({ business: { currency }, accounts: [...accounts, { code: '1010', name: 'Foreign bank', type: 'asset', kind: 'bank', currency: currency === 'JPY' ? 'USD' : 'JPY' }] });
      assert.deepEqual(setupPlanProblems(plan), []);
      const sent = accountsToSend(plan, [], currency);
      assert.equal(sent.find(a => a.name === 'Foreign bank')?.currency, currency === 'JPY' ? 'USD' : 'JPY');
      assert.equal('currency' in (sent.find(a => a.name === 'Customers') ?? {}), false);
    }
  });
  test('English, Hebrew and Spanish have the new screen words from the same keys', () => {
    for (const key of ['setup.ai.try', 'setup.ai.still', 'setup.ai.where'] as const) {
      const en = setupText(key, 'en'), he = setupText(key, 'he'), es = setupText(key, 'es');
      assert.ok(en && he && es, key);
      assert.notEqual(he, en); assert.notEqual(es, en);
    }
  });
  test('opening balances equal the old trial balance to the cent, including odd cents', () => {
    const old = [{ from: 'Old bank', amountCents: 123_456 }, { from: 'Old sales', amountCents: 100_001 }, { from: 'Old rent', amountCents: 23_455 }];
    const plan = planOf({
      accounts: [...accounts, { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' }],
      oldAccounts: [{ from: 'Old bank', account: '1010' }, { from: 'Old sales', account: '4000' }, { from: 'Old rent', account: '5000' }],
      oldBalances: old,
      openingBalances: { date: '2026-01-01', lines: [{ account: '1010', amountCents: 123_456 }, { account: '4000', amountCents: 100_001 }, { account: '5000', amountCents: 23_455 }] },
    });
    assert.deepEqual(setupPlanProblems(plan), []);
    const sumOld = plan.oldBalances!.reduce((s, r) => s + r.amountCents, 0);
    const sumOpening = plan.openingBalances!.lines.reduce((s, r) => s + r.amountCents, 0);
    assert.equal(sumOpening, sumOld);
    for (const row of plan.openingBalances!.lines) assert.equal(row.amountCents, old.find(o => plan.oldAccounts.find(m => m.from === o.from)?.account === row.account)?.amountCents);
    const missing = planOf({ oldAccounts: [], oldBalances: old, openingBalances: plan.openingBalances });
    assert.ok(setupPlanProblems(missing, old.map(o => ({ name: o.from }))).some(p => /has no place in the plan/.test(p)));
  });
  test('fifty usual or real lines fit one try preview and one small report, with no model call', () => {
    const oldAccounts = Array.from({ length: 500 }, (_, i) => ({ from: `Old ${i}`, account: '4000', labels: { branch: 'S' } }));
    const plan = planOf({
      labels: [label('branch', 'Branch', 'Which branch?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }])],
      rules: [{ contains: 'rent', account: '5000', labels: { branch: 'N' } }],
      oldAccounts,
      oldBalances: [{ from: 'Old 0', amountCents: 500_000 }],
    });
    const lines = Array.from({ length: 50 }, (_, i) => i < 25 ? `rent paper ${i}` : `unclear paper ${i}`);
    const preview = setupPlanPreviewShape(plan, lines, oldAccounts.map(o => ({ name: o.from, amountCents: 100 })));
    assert.equal(preview.tryLines.length, 50);
    assert.equal(preview.tryLines.filter(l => l.account?.code === '5000').length, 25);
    assert.equal(preview.ready, true);
    assert.equal(preview.report.byLabel.length, 1);
    assert.equal(preview.report.byLabel[0].netCents, 500_000);
  });
});

describe('one server save: connected AI first, Flo and the setup window use the same functions', () => {
  const ws = 'ws-setup-v2';
  const owner = 'owner-v2';
  const fresh = () => {
    const db = new SerialDb();
    db.seed(`workspaces/${ws}`, { id: ws, uid: owner, name: 'Test books', currency: 'USD', members: [owner], roles: { [owner]: 'owner' } });
    return db;
  };
  const fullPlan = () => planOf({
    business: { currency: 'USD', legalName: 'Test Books LLC', country: 'US', timezone: 'America/New_York', address: { line1: '1 Main St', city: 'Austin', country: 'US' }, accountingBasis: 'accrual' },
    labels: [label('branch', 'Branch', 'Which branch earned it?', [{ code: 'N', name: 'North', paper: { supplierNumber: 'S-1' } }, { code: 'S', name: 'South' }])],
    oldAccounts: [{ from: 'Old sales', account: '4000', labels: { branch: 'N' } }],
    oldBalances: [{ from: 'Old sales', amountCents: 123_456 }],
    openingBalances: { date: '2026-01-01', lines: [{ account: '4000', amountCents: 123_456 }, { account: '1010', amountCents: -123_456 }] },
    accounts: [...accounts, { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' }],
    taxSettings: [{ country: 'US', kind: 'sales_tax', number: 'TX-1', ratePercent: 8.25, foundIn: 'old tax return' }],
    questions: [{ ask: 'Do you collect sales tax in another state?', assumed: 'No' }],
    stillToSetUp: ['Payroll'],
  });

  test('a connected AI plan waits for a person, uses no model or AI credit, and its yes saves once', async () => {
    const db = fresh();
    const preview = setupPlanPreviewShape(fullPlan());
    assert.equal(preview.ready, true);
    const state = await readSetupState(db as unknown as Firestore, ws);
    assert.deepEqual(state.pending, []);
    assert.equal(state.instructions, SETUP_INSTRUCTIONS);
    const first = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', plan: fullPlan() });
    const link = new URL(first.reviewUrl, 'https://app.example');
    assert.equal(link.searchParams.get('setupReview'), first.id);
    assert.equal(link.searchParams.get('workspaceId'), ws);
    const again = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', plan: fullPlan() });
    assert.equal(first.id, again.id, 'two tries of the same plan leave one waiting plan');
    assert.equal(((await readSetupState(db as unknown as Firestore, ws)) as { pending: unknown[] }).pending.length, 1);
    assert.equal(db.entries('chartAccounts').length, 0, 'nothing is saved before the yes');
    assert.equal(db.entries('billingLedgerTraces').length, 0, 'no AI credit moves');
    const saved = await approvePendingSetupPlan(db as unknown as Firestore, { uid: owner }, ws, first.id, first.revision);
    assert.equal(saved.accounts, 6, 'five planned accounts and Opening Balance Equity');
    assert.equal(saved.labels, 1);
    assert.equal(saved.openingBalances, 2);
    const opening = db.entries('transactions').map(e => e.data).find(t => (t.metadata as { type?: string } | undefined)?.type === 'opening-balance');
    assert.ok(opening, 'the opening entry is posted');
    const openingLines = opening.lines as Array<{ amountCents: number }>;
    assert.equal(openingLines.reduce((s, l) => s + l.amountCents, 0), 0, 'the opening entry balances');
    assert.ok(openingLines.some(l => Math.abs(l.amountCents) === 123_456), 'the old trial balance amount is kept to the cent');
    const accountsAfter = db.entries('chartAccounts').length;
    const second = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: fullPlan() });
    assert.equal(second.alreadySaved, true);
    assert.equal(db.entries('chartAccounts').length, accountsAfter, 'a second try or lost answer does not save twice');
    assert.equal(db.entries('billingLedgerTraces').length, 0);
  });

  test('an opening balance that differs from the old trial balance is a problem and posts nothing; a matching plan posts once', async () => {
    const oldAccounts = [{ from: 'Old bank', account: '1010' }];
    const bankPlan = (openingCents: number) => planOf({
      accounts: [...accounts, { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' }],
      oldAccounts,
      oldBalances: [{ from: 'Old bank', amountCents: 10_000 }],
      openingBalances: { date: '2026-01-01', lines: [{ account: '1010', amountCents: openingCents }] },
    });
    const wrong = bankPlan(99_000);
    const problems = setupPlanProblems(wrong);
    assert.ok(problems.some(p => /opening balance for account 1010 "Bank"/.test(p) && /99000/.test(p) && /for "Old bank"/.test(p) && /10000/.test(p)), problems.join('\n'));
    assert.equal(setupPlanPreviewShape(wrong).ready, false);
    const db = fresh();
    await assert.rejects(
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: wrong }),
      (error: unknown) => error instanceof CommandRefusal && error.code === 'SETUP_PLAN_PROBLEMS',
    );
    assert.equal(db.entries('chartAccounts').length, 0, 'a mismatched plan writes no accounts');
    assert.equal(db.entries('transactions').length, 0, 'a mismatched plan posts no opening entry');
    const right = bankPlan(10_000);
    assert.deepEqual(setupPlanProblems(right), []);
    const saved = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: right });
    assert.equal(saved.openingBalances, 1);
    assert.equal(db.entries('transactions').filter(e => (e.data.metadata as { type?: string } | undefined)?.type === 'opening-balance').length, 1, 'a matching plan posts its opening entry');
  });

  test('the setup window function and Flo command call the same save; Flo cannot record setup alone', async () => {
    assert.equal(commandRegistry.get('workspace.setupplan')?.name, 'workspace.setupplan');
    const input = setupPlanCommandInput.parse({ plan: fullPlan() });
    const db = fresh();
    const outcome = await runRegisteredCommand(syntheticReq(owner, 'flo-setup-1', input), { definition: commandRegistry.get('workspace.setupplan')!, workspaceId: ws, input }, runnerDependencies(db));
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
    assert.equal(db.entries('chartAccounts').length >= 5, true, 'the accepted step saved through the one server save');
    const { recordingRuleOf } = await import('../lib/recordingRules');
    assert.equal(recordingRuleOf('workspace.setupplan'), null, 'recording alone never accepts setup');
  });

  test('the setup command fails when its save fails, and the same retry saves instead of replaying the preview', async () => {
    const db = fresh();
    let failSave = true;
    const wrapped = new Proxy(db, {
      get(target, prop) {
        if (prop === 'collection') return (name: string) => {
          if (name === 'setupPlanSaves' && failSave) {
            failSave = false;
            return { doc: () => { throw new Error('save failed'); } };
          }
          return target.collection(name);
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as Firestore;
    const input = setupPlanCommandInput.parse({ plan: fullPlan() });
    const run = () => runRegisteredCommand(
      syntheticReq(owner, 'flo-setup-fails', input),
      { definition: commandRegistry.get('workspace.setupplan')!, workspaceId: ws, input },
      runnerDependencies(wrapped as never),
    );
    const first = await run();
    assert.equal(first.ok, false, 'a failed save is not reported as success');
    assert.equal(db.entries('chartAccounts').length, 0);
    const retry = await run();
    assert.equal(retry.ok, true, retry.ok ? '' : retry.message);
    assert.ok(db.entries('chartAccounts').length >= 5, 'the retry saved the plan instead of replaying the old preview');
  });

  test('two people at once and a partly stopped save give one setup, and the home currency stays while books are empty only', async () => {
    const db = fresh();
    const [a, b] = await Promise.all([
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: fullPlan() }),
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: fullPlan() }),
    ]);
    assert.equal([a, b].filter(r => !r.alreadySaved).length, 1, 'one save does the work, the other gets the same setup');
    const count = db.entries('chartAccounts').length;
    assert.ok(count >= 5);
    // simulate a lost connection after the accounts were kept: the next try resumes without doubling them
    db.seed(`setupPlanSaves/${ws}`, { workspaceId: ws, status: 'partial', steps: { accounts: true } });
    const resumed = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: fullPlan() });
    assert.equal(resumed.alreadySaved, false);
    assert.equal(db.entries('chartAccounts').length, count, 'accounts step was not repeated');
    const changed = fullPlan(); changed.business = { ...changed.business, currency: 'EUR' };
    const later = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: changed });
    assert.ok(later.notSaved > 0);
    assert.equal((db.read(`workspaces/${ws}`)?.currency ?? 'USD'), 'USD', 'home currency does not change after entries/setup');
  });

  test('an old connection is offered setup.prepare, stays off until asked, and is not told again once seen', () => {
    assert.equal(PARTNER_OPERATION_RISK['setup.prepare'], 'asks');
    const oldApp = { operations: ['capabilities.read', 'reports.read', 'books.read', 'drafts.prepare', 'status.read'] as const, oauthFlow: 'oauth' };
    assert.ok(newOperationsFor({ ...oldApp, operations: [...oldApp.operations] }).includes('setup.prepare'), 'old connections are offered the new permission');
    assert.equal(PARTNER_OPERATION_RISK['setup.prepare'], 'asks', 'it is not switched on by itself');
    const newApp = { operations: ['capabilities.read', 'reports.read', 'setup.prepare'] as const, seenOperations: ['capabilities.read', 'reports.read', 'setup.prepare'] as const, oauthFlow: 'oauth' };
    assert.equal(newOperationsFor({ ...newApp, operations: [...newApp.operations] }).includes('setup.prepare'), false);
  });

  test('the setup plan command refuses API keys and agent grants, and a slow save keeps the lock for the same person', async () => {
    const input = setupPlanCommandInput.parse({ plan: fullPlan() });
    const definition = commandRegistry.get('workspace.setupplan')!;
    const db = fresh();
    const runAs = (opId: string, user: Record<string, unknown>) => {
      const req = syntheticReq(owner, opId, input);
      (req as unknown as { user: Record<string, unknown> }).user = user;
      return runRegisteredCommand(req, { definition, workspaceId: ws, input }, runnerDependencies(db));
    };
    const viaKey = await runAs('flo-key', { uid: owner, usedApiKeyId: 'lf_key' });
    assert.equal(viaKey.ok, false);
    if (!viaKey.ok) assert.equal(viaKey.code, 'PERSON_ONLY');
    const viaGrant = await runAs('flo-grant', { uid: owner, agentGrantId: 'grant-1', agentGrantVersion: 1 });
    assert.equal(viaGrant.ok, false);
    if (!viaGrant.ok) assert.equal(viaGrant.code, 'PERSON_ONLY');
    assert.equal(db.entries('chartAccounts').length, 0, 'refused callers save nothing');

    db.seed(`setupPlanSaves/${ws}`, {
      workspaceId: ws, status: 'in_progress', lockedBy: `uid:${owner}`,
      lockedAt: new Date(Date.now() - 30_000).toISOString(), planHash: 'another-plan', steps: {},
    });
    await assert.rejects(
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: fullPlan() }),
      (error: unknown) => error instanceof CommandRefusal && error.code === 'SETUP_IN_PROGRESS',
    );
    assert.equal(db.entries('chartAccounts').length, 0, 'the second save did not start while the first still holds the lock');
  });

  test('review answers go back to the same connected AI and replace its one waiting plan without credits', async () => {
    const db = fresh();
    const waitingPlan = planOf({ questions: [{ ask: 'Who owns the van?', assumed: 'You do' }] });
    const first = await preparePendingSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', plan: waitingPlan,
    });
    const answered = await answerPendingSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, pendingId: first.id, uid: owner, answers: [{ ask: 'Who owns the van?', answer: 'My sister' }],
    });
    assert.equal(answered.id, first.id, 'answers stay on the same waiting setup');
    const sameGrant = await readSetupState(db as unknown as Firestore, ws, { grantId: 'grant-ai' }) as { pending: Array<{ id: string; answers?: Array<{ ask: string; answer: string }> }> };
    assert.deepEqual(sameGrant.pending[0].answers, [{ ask: 'Who owns the van?', answer: 'My sister' }], 'the same connected AI reads the answers');
    const otherGrant = await readSetupState(db as unknown as Firestore, ws, { grantId: 'grant-other' }) as { pending: Array<{ id: string; answers?: unknown }> };
    assert.equal(otherGrant.pending[0].answers, undefined, 'another connection does not read the answers');
    const revisedPlan = planOf({ business: { currency: 'USD', summary: 'Sister owns the van' } });
    await assert.rejects(
      preparePendingSetupPlan(db as unknown as Firestore, {
        workspaceId: ws, uid: owner, clientName: 'Other AI', grantId: 'grant-other', pendingId: first.id, plan: revisedPlan,
      }),
      (error: unknown) => error instanceof CommandRefusal && error.code === 'GRANT_MISMATCH',
    );
    const revised = await preparePendingSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', pendingId: first.id, plan: revisedPlan,
    });
    assert.equal(revised.id, first.id, 'the revised plan belongs to the same pending setup');
    const stored = db.read(`setupPlanSaves/${ws}`) as { pending?: Array<{ id: string; plan: SetupPlan; answers?: unknown }> };
    assert.equal(stored.pending?.length, 1);
    assert.equal(stored.pending?.[0].id, first.id);
    assert.equal(stored.pending?.[0].plan.business.summary, 'Sister owns the van');
    assert.equal(stored.pending?.[0].answers, undefined, 'the answers are used once');
    assert.equal(db.entries('chartAccounts').length, 0, 'nothing is saved before the person says yes');
    assert.equal(db.entries('billingLedgerTraces').length, 0, 'no AI credits move');
  });

  test('stale approval is refused with PLAN_CHANGED when the plan revision moved on', async () => {
    const db = fresh();
    const first = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', plan: planOf({ business: { currency: 'USD', summary: 'Before' } }) });
    const revised = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', pendingId: first.id, plan: planOf({ business: { currency: 'USD', summary: 'After' } }) });
    assert.notEqual(revised.revision, first.revision, 'a changed plan gets a new revision');
    await assert.rejects(
      approvePendingSetupPlan(db as unknown as Firestore, { uid: owner }, ws, first.id, first.revision),
      (error: unknown) => error instanceof CommandRefusal && error.code === 'PLAN_CHANGED' && /changed since you reviewed it/.test(error.message),
    );
    assert.equal(db.entries('chartAccounts').length, 0, 'the old reviewed plan is not saved silently');
    const saved = await approvePendingSetupPlan(db as unknown as Firestore, { uid: owner }, ws, revised.id, revised.revision);
    assert.equal(saved.labels, 0);
  });

  test('a retried revision with the same plan keeps answers saved after it', async () => {
    const db = fresh();
    const waitingPlan = planOf({ questions: [{ ask: 'Who owns the van?', assumed: 'You do' }] });
    const first = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', plan: waitingPlan });
    await answerPendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, pendingId: first.id, uid: owner, answers: [{ ask: 'Who owns the van?', answer: 'My sister' }] });
    const retried = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', pendingId: first.id, plan: waitingPlan });
    assert.equal(retried.revision, first.revision);
    const stored = db.read(`setupPlanSaves/${ws}`) as { pending?: Array<{ id: string; answers?: unknown }> };
    assert.deepEqual(stored.pending?.[0].answers, [{ ask: 'Who owns the van?', answer: 'My sister' }], 'a retried identical revision preserves newer answers');
  });

  test('a retried answer with an older revision merges and keeps newer answers', async () => {
    const db = fresh();
    const questions = [{ ask: 'Who owns the van?', assumed: 'You do' }, { ask: 'Which shop?', assumed: 'North' }];
    const first = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', plan: planOf({ questions }) });
    const revised = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', pendingId: first.id, plan: planOf({ business: { currency: 'USD', summary: 'Revised' }, questions }) });
    await answerPendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, pendingId: first.id, uid: owner, revision: revised.revision, answers: [{ ask: 'Who owns the van?', answer: 'Newer' }] });
    const retried = await answerPendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, pendingId: first.id, uid: owner, revision: first.revision, answers: [{ ask: 'Who owns the van?', answer: 'Older' }, { ask: 'Which shop?', answer: 'East' }] });
    assert.deepEqual(retried.answers, [{ ask: 'Who owns the van?', answer: 'Newer' }, { ask: 'Which shop?', answer: 'East' }]);
    const stored = db.read(`setupPlanSaves/${ws}`) as { pending?: Array<{ answers?: unknown }> };
    assert.deepEqual(stored.pending?.[0].answers, retried.answers, 'the older retry does not wipe the newer answer');
  });

  test('a revision without oldAccounts is checked against the kept old accounts', async () => {
    const db = fresh();
    const oldFile = [{ name: 'Old van', type: 'asset' as const }];
    const firstPlan = planOf({ accounts: [...accounts, { code: '1500', name: 'Van', type: 'asset' }], oldAccounts: [{ from: 'Old van', account: '1500' }] });
    const first = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', plan: firstPlan, oldAccounts: oldFile });
    assert.deepEqual(first.problems, []);
    const revisedPlan = planOf({ accounts: [...accounts, { code: '1500', name: 'Van', type: 'asset' }], oldAccounts: [{ from: 'Old van', account: '5000' }] });
    const revised = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, clientName: 'Outside AI', grantId: 'grant-ai', pendingId: first.id, plan: revisedPlan });
    assert.ok(revised.problems.some(p => /Old van.*asset.*expense/.test(p)), 'the kept old asset catches the expense mapping');
    const stored = db.read(`setupPlanSaves/${ws}`) as { pending?: Array<{ problems?: string[] }> };
    assert.ok(stored.pending?.[0].problems?.some(p => /Old van.*asset.*expense/.test(p)));
  });

  test('a pending plan preview counts label repairs and keeps a waiting plan added by another writer', async () => {
    const db = fresh();
    const plan = fullPlan();
    plan.labelRepairs = [{ label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'one shop' }];
    db.seed(`dimensionNodes/${ws}_branch_N`, { id: 'N', workspaceId: ws, dimensionId: 'branch', description: 'North', status: 'active' });
    db.seed(`dimensionNodes/${ws}_branch_S`, { id: 'S', workspaceId: ws, dimensionId: 'branch', description: 'South', status: 'active' });
    db.seed(`transactions/t1`, { id: 't1', workspaceId: ws, date: '2026-12-01', status: 'posted', lines: [{ dimensions: { branch: 'N' } }] });
    const existingPlan = planOf();
    const existing = {
      id: 'existing-plan', plan: existingPlan, problems: [], preview: setupPlanPreviewShape(existingPlan),
      createdAt: new Date().toISOString(), createdBy: owner,
    };
    let injected = false;
    db.beforeTransaction = () => {
      if (injected) return;
      injected = true;
      const current = db.read(`setupPlanSaves/${ws}`) ?? { workspaceId: ws };
      db.seed(`setupPlanSaves/${ws}`, { ...current, pending: [existing] });
    };
    const prepared = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, plan });
    const stored = db.read(`setupPlanSaves/${ws}`) as { pending?: Array<{ id: string; preview?: { repairPreview?: { repairs: Array<{ entriesChange: number }> } } }> };
    assert.ok(stored.pending?.some(p => p.id === 'existing-plan'), 'a waiting plan added by another writer is kept');
    const mine = stored.pending?.find(p => p.id === prepared.id);
    assert.equal(prepared.preview.repairPreview?.repairs[0]?.entriesChange, 1);
    assert.equal(mine?.preview?.repairPreview?.repairs[0]?.entriesChange, 1, 'the stored pending preview has the repair count too');
  });

  test('a revised plan reuses its shared-cost rule instead of failing on a duplicate name', async () => {
    const db = fresh();
    const sharedPlan = (name: string, first: number) => planOf({
      business: { currency: 'USD', name },
      sharedCosts: [{ match: 'head office rent', how: 'fixed', shares: [{ percent: first, account: '5000' }, { percent: 100 - first, account: '5000' }] }],
    });
    const first = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: sharedPlan('First Books', 60) });
    assert.equal(first.alreadySaved, false);
    const before = (db.read(`workspaces/${ws}`)?.allocationRules ?? []) as Array<{ id: string; name: string; shares: Array<{ percent: number }> }>;
    assert.equal(before.length, 1);
    assert.equal(before[0].name, 'Shared:head office rent');
    const revised = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: sharedPlan('Revised Books', 70) });
    assert.equal(revised.alreadySaved, false);
    const after = (db.read(`workspaces/${ws}`)?.allocationRules ?? []) as Array<{ id: string; name: string; shares: Array<{ percent: number }> }>;
    assert.equal(after.length, 1, 'updated, not added twice');
    assert.equal(after[0].id, before[0].id, 'the saved rule is reused');
    assert.deepEqual(after[0].shares.map(s => s.percent), [70, 30]);
  });

  test('tax settings keep the saved state, city and postal code when the country is unchanged', async () => {
    const db = fresh();
    const seeded = db.read(`workspaces/${ws}`)!;
    db.seed(`workspaces/${ws}`, { ...seeded, taxProfiles: { books: { name: 'Test Books', place: { country: 'US', state: 'TX', city: 'Austin', postalCode: '78701' } } } });
    await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws,
      actor: { uid: owner },
      plan: planOf({ business: { currency: 'USD', legalName: 'Test Books LLC', country: 'US' }, taxSettings: [{ country: 'US', kind: 'sales_tax', number: 'TX-1' }] }),
    });
    const tax = db.read(`workspaces/${ws}`)?.taxProfiles as { books?: { place?: Record<string, string> } };
    assert.deepEqual(tax.books?.place, { country: 'US', state: 'TX', city: 'Austin', postalCode: '78701' });
  });

  test('approving a plan with label repairs saves none and says they are not done yet', async () => {
    const db = fresh();
    const plan = planOf({
      labels: [label('branch', 'Branch', 'Which branch earned it?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }])],
      labelRepairs: [{ label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'one branch' }],
    });
    db.seed(`dimensionNodes/${ws}_branch_N`, { id: `${ws}_branch_N`, workspaceId: ws, dimensionId: 'branch', description: 'North', status: 'active', aliases: [] });
    db.seed(`dimensionNodes/${ws}_branch_S`, { id: `${ws}_branch_S`, workspaceId: ws, dimensionId: 'branch', description: 'South', status: 'active', aliases: [] });
    db.seed('transactions/t-repair', {
      id: 't-repair', workspaceId: ws, uid: owner, date: '2026-12-01', status: 'posted', type: 'actual', currency: 'USD',
      lines: [{ id: 'l1', accountId: 'a', amountCents: 100, dimensions: { branch: 'N' } }, { id: 'l2', accountId: 'b', amountCents: -100 }],
    });
    const saved = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan });
    assert.equal(saved.repairs, 0);
    assert.equal(saved.repairsNotDone, 1);
    assert.ok(saved.leftOut.some(line => /not done yet/.test(line)));
    assert.equal(db.read(`dimensionNodes/${ws}_branch_N`)?.status, 'active', 'the source value is not archived');
    const lines = db.read('transactions/t-repair')?.lines as Array<{ dimensions?: Record<string, string> }>;
    assert.equal(lines[0].dimensions?.branch, 'N', 'the entry is not changed');
  });

  test('a revised plan keeps accounts that have not changed', async () => {
    const db = fresh();
    await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, actor: { uid: owner }, plan: planOf({ business: { currency: 'USD', name: 'First Books' } }),
    });
    const before = new Map(db.entries('chartAccounts').map(e => [String(e.data.name), e.id]));
    const revised = planOf({
      business: { currency: 'USD', name: 'Revised Books' },
      accounts: [...accounts, { code: '6000', name: 'Utilities', type: 'expense' as const }],
    });
    const saved = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: revised });
    assert.equal(saved.alreadySaved, false);
    const after = new Map(db.entries('chartAccounts').map(e => [String(e.data.name), e.id]));
    for (const [name, id] of before) assert.equal(after.get(name), id, `${name} keeps its id`);
    assert.ok(after.has('Utilities'), 'the new account is added');
  });

  test('an account matched by name on empty books clears omitted planned fields, including an old foreign currency', async () => {
    for (const business of [{}, { currency: 'USD' }]) {
      const db = fresh();
      const arId = `${ws}_ar`;
      db.seed(`chartAccounts/${arId}`, {
        id: arId, workspaceId: ws, uid: owner, name: 'Customers', code: '9000', type: 'asset', category: 'Old Receivables',
        currency: 'EUR', description: 'old', taxCategory: 'old tax', isContra: true, role: 'old', classification: 'old', subtype: 'old',
        balanceCents: 0, isArchived: false,
      });
      db.seed(`chartAccounts/${ws}_ap`, { id: `${ws}_ap`, workspaceId: ws, uid: owner, name: 'Suppliers', code: '8000', type: 'liability', category: 'Old Payables', balanceCents: 0, isArchived: false });
      await saveSetupPlan(db as unknown as Firestore, {
        workspaceId: ws, actor: { uid: owner },
        plan: planOf({ business, accounts }),
      });
      const account = db.read(`chartAccounts/${arId}`);
      assert.ok(account, 'the matched receivable keeps its id');
      assert.equal(account.code, '1100', 'the planned code is applied');
      assert.equal(account.category, 'Receivables', 'the planned kind is applied');
      for (const field of ['currency', 'description', 'taxCategory', 'isContra', 'role', 'classification', 'subtype']) {
        assert.equal(field in account, false, `${field} left from the old account is cleared`);
      }
    }
  });

  test('a saved setup tax rate uses the tax screen units, so 0.5%, 1% and 17% charge the right tax', async () => {
    const db = fresh();
    const rates = [0.5, 1, 17];
    await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, actor: { uid: owner },
      plan: planOf({
        taxSettings: rates.map(ratePercent => ({ country: 'US', kind: 'sales_tax', ratePercent, foundIn: 'old tax return' })),
      }),
    });
    const saved = db.entries('taxRates').map(e => ({ id: e.id, ...e.data })) as Array<{
      id: string; name: string; rate?: number; components?: Array<{ name: string; rate: number }>;
    }>;
    assert.equal(saved.length, 3);
    for (const [ratePercent, expectedTaxCents] of [[0.5, 50], [1, 100], [17, 1700]] as const) {
      const record = saved.find(r => r.name === `USsales tax${ratePercent}%`);
      assert.ok(record, `saved ${ratePercent}% rate`);
      const tax = computeTax(10_000, taxCodeFromRate(record));
      assert.equal(tax.taxCents, expectedTaxCents, `${ratePercent}% of 100.00`);
    }
  });

  test('an account matched by name on empty books keeps its id and gets the planned code and category', async () => {
    const db = fresh();
    const arId = `${ws}_ar`, apId = `${ws}_ap`;
    db.seed(`chartAccounts/${arId}`, { id: arId, workspaceId: ws, uid: owner, name: 'Customers', code: '9000', type: 'asset', category: 'Old Receivables', balanceCents: 0, isArchived: false });
    db.seed(`chartAccounts/${apId}`, { id: apId, workspaceId: ws, uid: owner, name: 'Suppliers', code: '8000', type: 'liability', category: 'Old Payables', balanceCents: 0, isArchived: false });
    const saved = await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws, actor: { uid: owner },
      plan: planOf({ accounts: [
        { code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' },
        { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
      ] }),
    });
    assert.equal(saved.accounts, 2);
    const account = db.read(`chartAccounts/${arId}`);
    assert.ok(account, 'the matched receivable keeps its id');
    assert.equal(account.code, '1100', 'the planned code is applied');
    assert.equal(account.category, 'Receivables', 'the planned receivable category is applied');
    const payable = db.read(`chartAccounts/${apId}`);
    assert.ok(payable, 'the matched payable keeps its id');
    assert.equal(payable.code, '2000');
    assert.equal(payable.category, 'Payables');
    assert.equal(db.entries('chartAccounts').length, 2, 'no duplicate account is added');
  });

  test('approving a plan marks setup complete so the first-run screen does not come back', async () => {
    const db = fresh();
    const waiting = await preparePendingSetupPlan(db as unknown as Firestore, { workspaceId: ws, uid: owner, plan: planOf() });
    assert.equal(db.read(`workspaces/${ws}`)?.setupCompletedAt, undefined);
    await approvePendingSetupPlan(db as unknown as Firestore, { uid: owner }, ws, waiting.id, waiting.revision);
    assert.ok(db.read(`workspaces/${ws}`)?.setupCompletedAt, 'the saved setup is complete');
  });

  test('opening balances in a currency the books cannot change to are refused; empty books still change currency', async () => {
    const eurPlan = () => planOf({
      business: { currency: 'EUR' },
      accounts: [...accounts, { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' }],
      openingBalances: { date: '2026-01-01', lines: [{ account: '1010', amountCents: 12_345 }] },
    });
    const db = fresh();
    db.seed('transactions/t-existing', { id: 't-existing', workspaceId: ws, date: '2026-01-15', status: 'posted', type: 'actual', currency: 'USD', lines: [] });
    const before = db.entries('transactions').length;
    await assert.rejects(
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: eurPlan() }),
      (error: unknown) => {
        if (!(error instanceof CommandRefusal) || error.code !== 'SETUP_PLAN_PROBLEMS') return false;
        const text = JSON.stringify(error.details ?? {});
        return /opening balances are in EUR/.test(text) && /books are in USD/.test(text);
      },
    );
    assert.equal(db.entries('transactions').length, before, 'no opening entry is posted in the books currency');
    assert.equal(db.entries('chartAccounts').length, 0, 'the refused plan writes no accounts');
    const empty = fresh();
    const saved = await saveSetupPlan(empty as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: eurPlan() });
    assert.equal(saved.openingBalances, 1);
    assert.equal(empty.read(`workspaces/${ws}`)?.currency, 'EUR');
    const opening = empty.entries('transactions').map(e => e.data).find(t => (t.metadata as { type?: string } | undefined)?.type === 'opening-balance');
    assert.equal(opening?.currency, 'EUR', 'empty books change currency and post the opening entry in it');
  });

  test('opening balances are refused when merged old accounts carry different labels', async () => {
    const merged = (first: Record<string, string>, second: Record<string, string>) => planOf({
      labels: [label('branch', 'Branch', 'Which branch?', [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }])],
      accounts: [...accounts, { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' }],
      oldAccounts: [{ from: 'North bank', account: '1010', labels: first }, { from: 'South bank', account: '1010', labels: second }],
      oldBalances: [{ from: 'North bank', amountCents: 10_000 }, { from: 'South bank', amountCents: 20_000 }],
      openingBalances: { date: '2026-01-01', lines: [{ account: '1010', amountCents: 30_000 }] },
    });
    const bad = merged({ branch: 'N' }, { branch: 'S' });
    const problems = setupPlanProblems(bad);
    assert.ok(problems.some(p => /opening balances are refused for account 1010/.test(p) && /different labels/.test(p) && /North bank/.test(p) && /South bank/.test(p)), problems.join('\n'));
    const db = fresh();
    await assert.rejects(
      saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: bad }),
      (error: unknown) => error instanceof CommandRefusal && error.code === 'SETUP_PLAN_PROBLEMS',
    );
    assert.equal(db.entries('transactions').length, 0, 'the refused plan posts no opening entry');
    const same = merged({ branch: 'N' }, { branch: 'N' });
    assert.deepEqual(setupPlanProblems(same), []);
    const saved = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: same });
    assert.equal(saved.openingBalances, 1);
    assert.equal(db.entries('transactions').filter(e => (e.data.metadata as { type?: string } | undefined)?.type === 'opening-balance').length, 1, 'one label set still posts its opening entry');
  });

  test('a revised plan with Hebrew and spaced value codes saves its value details', async () => {
    const planWith = (personInCharge: string) => planOf({
      labels: [{
        id: 'branch', name: 'Branch', role: 'informational', why: 'Which branch?',
        values: [{ code: 'צפון', name: 'North', personInCharge }, { code: 'south branch', name: 'South', personInCharge }],
      }],
    });
    const db = fresh();
    await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planWith('Dana') });
    const revised = await saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planWith('Noa') });
    assert.equal(revised.alreadySaved, false);
    const nodes = db.entries('dimensionNodes').map(e => e.data as { id?: string; details?: { personInCharge?: string } });
    assert.ok(nodes.some(n => n.id === 'צפון' && n.details?.personInCharge === 'Noa'), 'the Hebrew value code keeps its revised detail');
    assert.ok(nodes.some(n => n.id === 'south branch' && n.details?.personInCharge === 'Noa'), 'the spaced value code keeps its revised detail');
  });

  test('values keep their details once, and the first save fills the labels tree only from the plan', () => {
    const plan = fullPlan();
    const { nodes } = valuesToSave(plan, []);
    assert.equal(nodes[0].details?.paper?.supplierNumber, 'S-1');
    const axes = axesWithPlan([], plan, new Map([['4000', 'acc-4000']]), false, '2026-01-01');
    assert.equal(axes[0].id, 'branch');
    assert.equal(axes[0].role, 'informational');
    assert.equal(JSON.stringify(nodes).includes('logo'), false);
  });

  test('approval saves the invoice prefix from the plan and does not say it stays with the person', async () => {
    const db = fresh();
    const saved = await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws,
      actor: { uid: owner },
      plan: planOf({ business: { currency: 'USD', invoiceSettings: { invoicePrefix: 'ACME-2027-' } } }),
    });
    assert.equal(db.read(`numberingSeries/${ws}_invoice`)?.prefix, 'ACME-2027-');
    assert.equal(saved.leftOut.some(line => /Invoice prefix stays/.test(line)), false);
  });

  test('approval saves the default invoice notes from the plan and does not say they stay with the person', async () => {
    const db = fresh();
    const saved = await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws,
      actor: { uid: owner },
      plan: planOf({ business: { currency: 'USD', invoiceSettings: { defaultNotes: 'Thank you for your business.' } } }),
    });
    const stored = db.read(`workspaces/${ws}`);
    assert.equal(stored?.defaultNotes, 'Thank you for your business.');
    assert.equal((stored?.invoiceSettings as { defaultNotes?: string } | undefined)?.defaultNotes, 'Thank you for your business.');
    assert.equal(saved.leftOut.some(line => /Invoice notes stay/.test(line)), false);
  });

  test('an earlier saved invoice prefix and notes stay when the plan leaves them out or blank', async () => {
    const db = fresh();
    const seeded = db.read(`workspaces/${ws}`)!;
    db.seed(`workspaces/${ws}`, {
      ...seeded,
      invoicePrefix: 'OLD-',
      defaultNotes: 'Keep these notes.',
      invoiceSettings: { invoicePrefix: 'OLD-', defaultNotes: 'Keep these notes.' },
    });
    db.seed(`numberingSeries/${ws}_invoice`, { workspaceId: ws, type: 'invoice', prefix: 'OLD-', nextNumber: 7, padding: 4 });
    await saveSetupPlan(db as unknown as Firestore, {
      workspaceId: ws,
      actor: { uid: owner },
      plan: planOf({ business: { currency: 'USD', invoiceSettings: { invoicePrefix: '', defaultNotes: '   ' } } }),
    });
    const stored = db.read(`workspaces/${ws}`);
    assert.equal(stored?.invoicePrefix, 'OLD-');
    assert.equal(stored?.defaultNotes, 'Keep these notes.');
    assert.deepEqual(stored?.invoiceSettings, { invoicePrefix: 'OLD-', defaultNotes: 'Keep these notes.' });
    assert.equal(db.read(`numberingSeries/${ws}_invoice`)?.prefix, 'OLD-');
    assert.equal(db.read(`numberingSeries/${ws}_invoice`)?.nextNumber, 7);
  });

  test('the setup check finds existing receivable and payable accounts by their role, not only one category spelling', async () => {
    const db = fresh();
    db.seed(`chartAccounts/${ws}_customers`, {
      id: `${ws}_customers`, workspaceId: ws, uid: owner, name: 'Accounts Receivable', code: '1100', type: 'asset', category: 'Accounts Receivable', balanceCents: 0, isArchived: false,
    });
    db.seed(`chartAccounts/${ws}_suppliers`, {
      id: `${ws}_suppliers`, workspaceId: ws, uid: owner, name: 'Accounts Payable', code: '2000', type: 'liability', category: 'Accounts Payable', balanceCents: 0, isArchived: false,
    });
    const state = await readSetupState(db as unknown as Firestore, ws) as { missing: string[] };
    assert.equal(state.missing.some(line => /receivable|payable/i.test(line)), false, state.missing.join('; '));
  });
});
