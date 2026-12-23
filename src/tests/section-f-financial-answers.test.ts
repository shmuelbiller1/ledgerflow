/**
 * Section F financial answers + #1470 G01/G06/G08:
 * budget $600 / actual $720 / variance -$120, split dimension shares, unassigned costs,
 * credits, and a read-only group explanation that reconciles to authorized reports and source lines.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBudgetActual, legacyBudgetReport } from '../server/reports/budgetActual';
import { explainBudgetActual } from '../server/reports/budgetActualExplain';
import { groupExplanation } from '../server/reports/groupReport';
import { resolveReadableGroup } from '../server/services/workspaceGroupService';
import type { ChartAccount, Transaction } from '../types';

type Row = Record<string, unknown>;
function fakeDb(collections: Record<string, Row[]>) {
  const query = (name: string, filters: Array<[string, string, unknown]> = []) => ({
    where(field: string, op: string, value: unknown) { return query(name, [...filters, [field, op, value]]); },
    async get() {
      const rows = (collections[name] || []).filter(row => filters.every(([field, op, value]) => {
        const actual = row[field];
        if (op === '==') return actual === value;
        if (op === 'array-contains') return Array.isArray(actual) && actual.includes(value);
        if (op === '<=') return String(actual || '') <= String(value);
        if (op === '>=') return String(actual || '') >= String(value);
        return true;
      }));
      return { docs: rows.map(row => ({ id: row.id, data: () => row })) };
    },
  });
  const col = (name: string) => ({
    ...query(name),
    doc(id: string) {
      return { async get() { const row = (collections[name] || []).find(r => r.id === id); return { exists: Boolean(row), id, data: () => row }; } };
    },
  });
  return { collection: col };
}

const accounts: ChartAccount[] = [
  { id: 'utilities', workspaceId: 'ws1', name: 'Utilities', code: '6100', type: 'expense', category: 'Operating' } as ChartAccount,
  { id: 'cash', workspaceId: 'ws1', name: 'Cash', code: '1000', type: 'asset', category: 'Cash' } as ChartAccount,
];

const sharedInvoice: Transaction = {
  id: 'tx_util_1', workspaceId: 'ws1', date: '2026-12-04', description: 'Shared utility invoice', status: 'posted', currency: 'USD',
  lines: [{ accountId: 'utilities', amountCents: 40000, description: 'Electric and water', splitAllocations: [
    { dimensions: { project: 'Project A' }, weight: 1 }, { dimensions: { project: 'Project B' }, weight: 1 },
  ] }],
} as unknown as Transaction;
const creditLine: Transaction = {
  id: 'tx_credit', workspaceId: 'ws1', date: '2026-12-05', description: 'Utility credit', status: 'posted', currency: 'USD',
  lines: [{ accountId: 'utilities', amountCents: -7000, description: 'Credit note' }],
} as unknown as Transaction;
const missingLabel: Transaction = {
  id: 'tx_missing', workspaceId: 'ws1', date: '2026-12-06', description: 'Unlabelled utility', status: 'posted', currency: 'USD',
  lines: [{ accountId: 'utilities', amountCents: 39000 }],
} as unknown as Transaction;

test('Section F financial answers: budget $600, actual $720, variance -$120 come from one shared reader', () => {
  // Shared invoice splits 36000 / 36000 across two project values; the unlabelled 39000 less a 7000 credit is explicit.
  const input = {
    budgets: [{ id: 'bud', workspaceId: 'ws1', targetId: 'utilities', amountCents: 60000, month: '2026-12' } as never],
    accounts, transactions: [sharedInvoice, creditLine, missingLabel],
    month: '2026-12', bookCurrency: 'USD',
  };
  const report = computeBudgetActual(input);
  assert.equal(report.totalBudget, 60000);
  assert.equal(report.totalActual, 72000);
  assert.equal(report.totalVariance, -12000);
  assert.equal(legacyBudgetReport(report)[0].variance, -12000);
  assert.equal(report.basis, 'accrual');
  assert.equal(report.currency, 'USD');
  assert.equal(creditLine.lines[0].amountCents < 0, true);
  assert.equal(report.rows[0].lines.some(line => line.transactionId === 'tx_credit'), true, 'a credit lowers the actual, as on the Budget vs Actual screen');
  assert.deepEqual(report.rows[0].lines.map(line => [line.transactionId, line.lineIndex, line.amountCents]), [
    ['tx_util_1', 0, 40000], ['tx_credit', 0, -7000], ['tx_missing', 0, 39000],
  ]);
});

test('Section F financial answers: dimension shares reconcile to the account total, unassigned stays explicit, no dimension budget is invented', () => {
  const explanation = explainBudgetActual({
    budgets: [{ id: 'bud', workspaceId: 'ws1', targetId: 'utilities', amountCents: 60000, month: '2026-12' } as never],
    accounts, transactions: [sharedInvoice, creditLine, missingLabel], month: '2026-12', bookCurrency: 'USD',
    dimension: { dimensionId: 'project', value: 'Project A' },
  });
  assert.equal(explanation.totalActual, 72000);
  assert.equal(explanation.totalCents, 72000);
  const row = explanation.rows[0];
  assert.equal(row.budget, 60000, 'budget stays at account level');
  assert.deepEqual(row.dimensions?.map(share => [share.value, share.actualCents]), [['Project A', 20000], ['Project B', 20000], ['Unassigned', 32000]]);
  assert.equal(row.unassignedCents, 32000);
  assert.equal((row.dimensions || []).reduce((sum, share) => sum + share.actualCents, 0), row.actual, 'dimension parts add to actual');
  assert.equal(explanation.dimensionScope?.actualCents, 20000);
  assert.equal(explanation.dimensionScope?.value, 'Project A');
  assert.match(explanation.dimensionScope?.note || '', /budget is for the account, not for this dimension value/i);
  for (const line of explanation.lines) {
    const source = [sharedInvoice, creditLine, missingLabel].find(tx => tx.id === line.transactionId);
    assert.ok(source, 'every source line points at a real transaction');
    assert.equal(typeof line.lineIndex, 'number');
    assert.equal(line.document?.type, 'transaction');
  }
});

test('Section F financial answers: November $650 to December $720 is a different question and is never shown as the variance', () => {
  const november = computeBudgetActual({
    budgets: [{ id: 'bud', targetId: 'utilities', amountCents: 60000, month: '2026-11' } as never], accounts,
    transactions: [{ id: 'tx_nov', workspaceId: 'ws1', date: '2026-11-04', description: 'November utility', status: 'posted', currency: 'USD', lines: [{ accountId: 'utilities', amountCents: 65000 }] } as unknown as Transaction],
    month: '2026-11', bookCurrency: 'USD',
  });
  const december = computeBudgetActual({
    budgets: [{ id: 'bud', targetId: 'utilities', amountCents: 60000, month: '2026-12' } as never], accounts,
    transactions: [sharedInvoice, creditLine, missingLabel], month: '2026-12', bookCurrency: 'USD',
  });
  assert.equal(november.totalActual, 65000);
  assert.equal(december.totalActual, 72000);
  assert.equal(december.totalVariance, december.totalBudget - december.totalActual, 'variance is against budget, not last month');
  assert.notEqual(december.totalVariance, december.totalActual - november.totalActual);
});

test('Section G03: income and refunds without a budget are counted in their own direction and never added together', () => {
  const entry = (id: string, accountId: string, amountCents: number) => ({
    id, workspaceId: 'ws1', date: '2026-12-10', description: id, status: 'posted', currency: 'USD',
    lines: [{ accountId, amountCents, dimensions: { project: 'Project A' } }, { accountId: 'bank', amountCents: -amountCents }],
  }) as never;
  const explain = (transactions: never[]) => explainBudgetActual({
    budgets: [], month: '2026-12', bookCurrency: 'USD', transactions, dimension: { dimensionId: 'project' },
    accounts: [
      { id: 'sales', name: 'Sales', type: 'income' }, { id: 'rent', name: 'Rent', type: 'expense' },
      { id: 'tools', name: 'Tools', type: 'expense' }, { id: 'bank', name: 'Bank', type: 'asset' },
    ] as never,
  }).missingBudgets;
  const missing = explain([
    entry('sale', 'sales', -90000), entry('sale refund', 'sales', 10000),
    entry('rent', 'rent', 50000), entry('rent refund', 'rent', -50000), entry('tools', 'tools', 7000),
  ]);
  assert.deepEqual(missing.accounts.map(row => [row.accountName, row.type, row.actualCents]), [
    ['Rent', 'expense', 0], ['Sales', 'income', 80000], ['Tools', 'expense', 7000],
  ]);
  assert.match(missing.accounts[0].note, /cancel out to zero/);
  assert.equal(missing.incomeCents, 80000);
  assert.equal(missing.costCents, 7000);
  assert.deepEqual(missing.accounts[1].dimensions?.map(share => [share.value, share.actualCents]), [['Project A', 80000]], 'label shares add to the net');
  assert.match(missing.note, /no saved budget/);
  assert.match(explain([]).note, /Every account/);
});

function groupFixture() {
  const viewer = 'person_a';
  const group = { id: 'grp1', ownerUid: viewer, name: 'Two companies', workspaceIds: ['hold', 'sub', 'hidden'], sharedWith: [] as string[] };
  const collections: Record<string, Row[]> = {
    workspaceGroups: [group],
    workspaces: [
      { id: 'hold', name: 'Holding', currency: 'USD', members: [viewer] },
      { id: 'sub', name: 'Daughter', currency: 'USD', members: [viewer] },
      { id: 'hidden', name: 'Private Company', currency: 'USD', members: ['person_b'] },
    ],
    chartAccounts: [
      ...[['hold', 'Holding'], ['sub', 'Daughter'], ['hidden', 'Private Company']].flatMap(([ws]) => [
        { id: `${ws}_cash`, workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1000' },
        { id: `${ws}_capital`, workspaceId: ws, name: 'Capital', type: 'equity', category: 'Equity', code: '3000' },
        { id: `${ws}_sales`, workspaceId: ws, name: 'Sales', type: 'income', category: 'Revenue', code: '4000' },
        { id: `${ws}_rent`, workspaceId: ws, name: 'Rent', type: 'expense', category: 'Operating', code: '5000' },
      ]),
    ],
    transactions: [
      { id: 'hold_cap', workspaceId: 'hold', date: '2026-01-02', description: 'Capital', status: 'posted', currency: 'USD', lines: [
        { accountId: 'hold_cash', amountCents: 100000 }, { accountId: 'hold_capital', amountCents: -100000 },
      ] },
      { id: 'hold_sale', workspaceId: 'hold', date: '2026-03-01', description: 'Sale', status: 'posted', currency: 'USD', lines: [
        { accountId: 'hold_cash', amountCents: 100000 }, { accountId: 'hold_sales', amountCents: -100000 },
      ] },
      { id: 'hold_rent', workspaceId: 'hold', date: '2026-03-02', description: 'Rent', status: 'posted', currency: 'USD', lines: [
        { accountId: 'hold_rent', amountCents: 20000 }, { accountId: 'hold_cash', amountCents: -20000 },
      ] },
      { id: 'sub_sale', workspaceId: 'sub', date: '2026-03-03', description: 'Sale', status: 'posted', currency: 'USD', lines: [
        { accountId: 'sub_cash', amountCents: 30000 }, { accountId: 'sub_sales', amountCents: -30000 },
      ] },
      { id: 'sub_rent', workspaceId: 'sub', date: '2026-03-04', description: 'Rent', status: 'posted', currency: 'USD', lines: [
        { accountId: 'sub_rent', amountCents: 5000 }, { accountId: 'sub_cash', amountCents: -5000 },
      ] },
      { id: 'hidden_sale', workspaceId: 'hidden', date: '2026-03-05', description: 'Secret sale', status: 'posted', currency: 'USD', lines: [
        { accountId: 'hidden_cash', amountCents: 999000 }, { accountId: 'hidden_sales', amountCents: -999000 },
      ] },
    ],
  };
  return { db: fakeDb(collections), collections, group, viewer };
}

test('Section F G08: a read-only group explanation reconciles to the group report and every source line', async () => {
  const { db, viewer } = groupFixture();
  const explanation = await groupExplanation(db as never, { uid: viewer, groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' });
  assert.equal(explanation.completeCoverage, false);
  assert.equal(explanation.missingMembers, 1, 'the inaccessible company is counted, never named');
  assert.equal(explanation.conclusionWithheld, true, 'partial coverage never gets a complete-group conclusion');
  assert.equal(JSON.stringify(explanation).includes('Private Company'), false);
  assert.equal(JSON.stringify(explanation).includes('999000'), false, 'no hidden amount leaks');
  assert.match(explanation.note || '', /complete-group conclusion is withheld/i);
  assert.equal(explanation.sourceReport.independentOfBulkManifests, true);

  // Give access to the third company: now the explanation covers the whole group and reconciles.
  const full = groupFixture();
  (full.collections.workspaces[2] as Row).members = [full.viewer];
  const all = await groupExplanation(fakeDb(full.collections) as never, { uid: full.viewer, groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' });
  assert.equal(all.completeCoverage, true);
  assert.equal(all.missingMembers, 0);
  assert.equal(all.conclusionWithheld, false);
  assert.equal(all.members.length, 3);
  assert.equal(all.reconciliation.reconciled, true);
  for (const check of all.reconciliation.checks) assert.equal(check.differenceCents, 0, `${check.name} ties`);
  const reported = all.reconciliation.reported!;
  const held = all.members.find(member => member.workspaceId === 'hold')!;
  const sub = all.members.find(member => member.workspaceId === 'sub')!;
  assert.equal(held.figures.income, 100000);
  assert.equal(held.figures.expense, 20000);
  assert.equal(held.figures.netIncome, 80000);
  assert.equal(sub.figures.income, 30000);
  assert.equal(sub.figures.expense, 5000);
  assert.equal(sub.figures.netIncome, 25000);
  assert.equal(reported.income, 1129000);
  assert.equal(reported.expense, 25000);
  for (const member of all.members) {
    assert.equal(member.source.reconciled, true, `${member.name} source lines tie to its report`);
    assert.ok(member.source.lines.length > 0);
    for (const line of member.source.lines) {
      const tx = all.sourceReport.groupSummary.members.find(row => row.workspaceId === member.workspaceId);
      assert.ok(tx, 'source lines belong to an authorized member');
      assert.equal(typeof line.transactionId, 'string');
      assert.equal(typeof line.lineIndex, 'number');
      assert.ok(line.accountId.length > 0);
    }
  }
});

test('Section F G08: source lines keep the exact line position when one entry has two lines on the same account', async () => {
  const { db, collections, viewer } = groupFixture();
  (collections.transactions as Row[]).push({
    id: 'hold_two_rent', workspaceId: 'hold', date: '2026-03-05', description: 'Two rent lines', status: 'posted', currency: 'USD',
    lines: [
      { accountId: 'hold_rent', amountCents: 100 },
      { accountId: 'hold_cash', amountCents: -100 },
      { accountId: 'hold_rent', amountCents: 200 },
      { accountId: 'hold_cash', amountCents: -200 },
    ],
  });
  const explanation = await groupExplanation(db as never, { uid: viewer, groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' });
  const lines = explanation.members.find(member => member.workspaceId === 'hold')!.source.lines.filter(line => line.transactionId === 'hold_two_rent');
  assert.deepEqual(lines.map(line => [line.lineIndex, line.amountCents]), [[0, 100], [2, 200]]);
});

test('Section F G06: group access is refused after membership is revoked, and partial members stay invisible', async () => {
  const { db, collections, group } = groupFixture();
  (group as Row).sharedWith = [];
  const denied = await resolveReadableGroup(db as never, 'person_b', 'grp1');
  assert.equal(denied, null, 'a group no longer shared with the person answers like a missing group');
  await assert.rejects(
    () => groupExplanation(db as never, { uid: 'person_b', groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' }),
    (error: { status?: number }) => error.status === 404,
  );
  (group as Row).sharedWith = ['person_b'];
  const readable = await resolveReadableGroup(fakeDb(collections) as never, 'person_b', 'grp1');
  assert.ok(readable);
  assert.deepEqual(readable?.shown, ['hidden'], 'a shared viewer sees only the member they can open');
});

test('Section F G08: an internal sale is eliminated so gross profit and net income still tie to source lines', async () => {
  const { collections, viewer, group } = groupFixture();
  (collections.workspaces[2] as Row).members = [viewer];
  (collections.transactions as Row[]).push(
    { id: 'hold_ic', workspaceId: 'hold', date: '2026-03-06', description: 'Management fee to daughter', status: 'posted', currency: 'USD', totalAmountCents: 15000,
      metadata: { isIntercompany: true, targetWorkspaceId: 'sub', targetTxId: 'sub_ic' }, lines: [
        { accountId: 'hold_cash', amountCents: 15000 }, { accountId: 'hold_sales', amountCents: -15000 },
      ] },
    { id: 'sub_ic', workspaceId: 'sub', date: '2026-03-06', description: 'Management fee from parent', status: 'posted', currency: 'USD', totalAmountCents: 15000,
      metadata: { isIntercompany: true, sourceWorkspaceId: 'hold', sourceTxId: 'hold_ic' }, lines: [
        { accountId: 'sub_rent', amountCents: 15000 }, { accountId: 'sub_cash', amountCents: -15000 },
      ] },
  );
  void group;
  const all = await groupExplanation(fakeDb(collections) as never, { uid: viewer, groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' });
  assert.equal(all.reconciliation.reconciled, true);
  for (const check of all.reconciliation.checks) assert.equal(check.differenceCents, 0, `${check.name} ties after elimination`);
  assert.equal(all.members.find(member => member.workspaceId === 'hold')!.figures.income, 115000);
  assert.equal(all.members.find(member => member.workspaceId === 'sub')!.figures.expense, 20000);
  assert.equal(all.reconciliation.reported!.income, 1129000, 'the parent fee is not group income');
  assert.equal(all.reconciliation.reported!.expense, 25000, 'the child fee is not group expense');
});

test('Section F G08: an acquisition mid-period cuts member profit and source lines from the next day', async () => {
  const { collections, viewer, group } = groupFixture();
  (collections.workspaces[2] as Row).members = [viewer];
  (group as Row).parentId = 'hold';
  (group as Row).investments = { sub: 'hold_cash' };
  (group as Row).ownership = { sub: 100 };
  (group as Row).acquired = { sub: '2026-03-15' };
  const all = await groupExplanation(fakeDb(collections) as never, { uid: viewer, groupId: 'grp1', startDate: '2026-01-01', endDate: '2026-12-31' });
  const sub = all.members.find(member => member.workspaceId === 'sub')!;
  assert.equal(sub.figures.income, 0, 'income before acquisition is not group income');
  assert.equal(sub.figures.expense, 0, 'expense before acquisition is not group expense');
  assert.equal(sub.source.lines.some(line => line.transactionId === 'sub_sale'), false);
  assert.equal(all.reconciliation.reconciled, true);
});

const shop: ChartAccount[] = [
  { id: 'sales', name: 'Sales', code: '4000', type: 'income', category: 'Revenue' }, { id: 'rent', name: 'Rent', code: '6200', type: 'expense', category: 'Operating' },
  { id: 'cash', name: 'Cash', code: '1000', type: 'asset', category: 'Cash' },
] as ChartAccount[];
const move = (id: string, date: string, accountId: string, amountCents: number) => ({
  id, workspaceId: 'ws1', date, description: id, status: 'posted', currency: 'USD', lines: [{ accountId, amountCents }, { accountId: 'cash', amountCents: -amountCents }],
}) as unknown as Transaction;
const saved = (id: string, targetId: string, period: string, amountCents: number, over = {}) =>
  ({ id, uid: 'u', targetId, targetType: 'account', period, amountCents, createdAt: '2026-01-05T00:00:00.000Z', ...over }) as never;
const march = (budgets: never[], transactions: Transaction[], month = '2026-03') => computeBudgetActual({ budgets, accounts: shop, transactions, month, bookCurrency: 'USD' });

test('ANY-12: income shows what was billed less refunds, and is never added to the costs', () => {
  const report = march([saved('a', 'sales', 'monthly', 900_000), saved('b', 'rent', 'monthly', 100_000)],
    [move('billed', '2026-03-04', 'sales', -878_333), move('refund', '2026-03-09', 'sales', 8_333), move('rent', '2026-03-01', 'rent', 110_000)]);
  assert.deepEqual(report.rows.map(row => [row.kind, row.budget, row.actual, row.variance]), [['income', 900_000, 870_000, 30_000], ['cost', 100_000, 110_000, -10_000]]);
  assert.deepEqual(report.income, { budget: 900_000, actual: 870_000, variance: 30_000 });
  assert.deepEqual([report.totalBudget, report.totalActual, report.totalVariance], [100_000, 110_000, -10_000]);
});

test('ANY-12: a quarterly or yearly budget is compared by its part for the month, and the parts add up to it', () => {
  const part = (period: string, cents: number, month: string) => march([saved('a', 'rent', period, cents)], [], month).totalBudget;
  assert.equal(part('yearly', 120_000, '2026-03'), 10_000);
  assert.equal(part('quarterly', 100_000, '2026-02'), 33_333);
  assert.equal(part('quarterly', 100_000, '2026-03'), 33_334, 'the odd cent is in the last month');
  assert.equal(part('2026-Q1', 100_000, '2026-01') + part('2026-Q1', 100_000, '2026-02') + part('2026-Q1', 100_000, '2026-03'), 100_000);
  assert.equal(part('2026-Q1', 100_000, '2026-04'), 0);
});

test('ANY-12: a budget that is not for this month, or is for one label, is no row; its spending is listed as without a budget', () => {
  const spent = [move('rent', '2026-03-01', 'rent', 110_000)];
  for (const budget of [saved('a', 'rent', 'monthly', 100_000, { createdAt: '2026-06-01T00:00:00.000Z' }), saved('a', 'rent', '2025', 100_000),
    saved('a', 'rent', 'monthly', 100_000, { metadata: { label: { dimensionId: 'branch', value: 'North' } } })]) {
    const explained = explainBudgetActual({ budgets: [budget], accounts: shop, transactions: spent, month: '2026-03', bookCurrency: 'USD' });
    assert.deepEqual(explained.rows, []);
    assert.equal(explained.missingBudgets.costCents, 110_000);
  }
  const nothing = march([saved('a', 'rent', 'monthly', 0)], spent);
  assert.deepEqual([nothing.rows.length, nothing.totalVariance], [1, -110_000], 'a budget of nothing is still a budget');
});

test('ANY-12: two budgets on one account count its spending once in the total', () => {
  const report = march([saved('a', 'rent', 'monthly', 60_000), saved('b', 'Rent', 'monthly', 40_000)], [move('rent', '2026-03-01', 'rent', 110_000)]);
  assert.deepEqual([report.totalBudget, report.totalActual, report.totalVariance], [100_000, 110_000, -10_000]);
});

test('ANY-12: the explanation holds each entry once, and a label value\'s income apart from its costs', () => {
  const north = (tx: Transaction) => ({ ...tx, lines: tx.lines.map(line => ({ ...line, dimensions: { branch: 'North' } })) }) as Transaction;
  const explained = explainBudgetActual({
    budgets: [saved('a', 'rent', 'monthly', 60_000), saved('b', 'rent', 'monthly', 40_000), saved('c', 'sales', 'monthly', 90_000)], accounts: shop,
    transactions: [north(move('rent', '2026-03-01', 'rent', 50_000)), north(move('billed', '2026-03-04', 'sales', -100_000))],
    month: '2026-03', bookCurrency: 'USD', dimension: { dimensionId: 'branch', value: 'North' },
  });
  assert.equal(explained.rows.length, 3);
  assert.deepEqual(explained.lines.map(line => line.amountCents).sort((a, b) => a - b), [50_000, 100_000], 'two budgets on Rent do not show its entry twice');
  assert.deepEqual([explained.totalCents, explained.dimensionScope?.actualCents, explained.dimensionScope?.incomeCents], [50_000, 50_000, 100_000]);
});

test('ANY-12: a budget whose account is gone, or shares its name with another, is compared with nothing', () => {
  const twins = [...shop, { id: 't1', name: 'Travel', code: '6300', type: 'expense', category: 'Operating' }, { id: 't2', name: 'Travel', code: '6310', type: 'expense', category: 'Operating' }] as ChartAccount[];
  const of = (target: string) => computeBudgetActual({ budgets: [saved('a', target, 'monthly', 30_000)], accounts: twins, transactions: [move('trip', '2026-03-01', 't1', 7_000)], month: '2026-03', bookCurrency: 'USD' });
  assert.deepEqual([of('Travel').rows.length, of('Old account').totalBudget], [0, 0]);
  assert.deepEqual([of('t1').totalActual, of('6300').totalActual], [7_000, 7_000]);
});

test('ANY-12: a yearly budget that does not say when it began still adds up over the year', () => {
  const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
  const total = months.reduce((sum, month) => sum + march([saved('a', 'rent', 'yearly', 10_000, { createdAt: undefined })], [], month).totalBudget, 0);
  assert.equal(total, 10_000);
});
