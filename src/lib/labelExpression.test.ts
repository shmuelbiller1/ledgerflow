/**
 * RCC-1: the label filter every report shares (labelExpression.ts). Worked figures with deliberately different
 * amounts per property, project and department, so a filter that reads the wrong label (or none) cannot pass.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import {
  formatLabelExpression, LabelExpressionError, matchingParts, parseLabelExpression, resolveLabelExpression,
  scopeCashEntriesToExpression, scopeTransactionsToExpression, singleLabelExpression, SINGLE_LABEL_SUPPORT, type LabelExpression,
} from './labelExpression';

const dimensions = [{ id: 'property', name: 'Property' }, { id: 'project', name: 'Project' }, { id: 'department', name: 'Department' }, { id: 'tag', name: 'Tag' }];
const nodes: DimensionNode[] = [
  { id: 'NORTH', dimensionId: 'property', description: 'North region' },
  { id: 'P1', dimensionId: 'property', description: 'House 1', parentId: 'NORTH', aliases: ['1 Ocean Ave'] },
  { id: 'P2', dimensionId: 'property', description: 'House 2', parentId: 'NORTH' },
  { id: 'P3', dimensionId: 'property', description: 'House 3' },
  { id: 'OLD', dimensionId: 'property', description: 'Sold house', status: 'archived' },
  { id: 'ROOF', dimensionId: 'project', description: 'Roof job' },
  { id: 'PAINT', dimensionId: 'project', description: 'Paint job' },
  { id: 'SALES', dimensionId: 'department', description: 'Sales' },
  { id: 'OPS', dimensionId: 'department', description: 'Operations' },
];
const catalog = { dimensions, nodes };
const resolve = (text: string) => resolveLabelExpression(parseLabelExpression(text), catalog);

const line = (accountId: string, amountCents: number, dims: Record<string, string> = {}, extra: Partial<TransactionLine> = {}): TransactionLine =>
  ({ accountId, amountCents, ...(Object.keys(dims).length ? { dimensions: dims } : {}), ...extra });
const tx = (id: string, lines: TransactionLine[]): Transaction => ({ id, uid: 'u', workspaceId: 'w', date: '2026-03-01', description: id, lines } as Transaction);

// Income (credit) by property / project / department: every combination a different amount.
const ledger: Transaction[] = [
  tx('t1', [line('bank', 10_000), line('sales', -10_000, { property: 'P1', project: 'ROOF', department: 'SALES' })]),
  tx('t2', [line('bank', 30_000), line('sales', -30_000, { property: 'P2', project: 'ROOF', department: 'OPS' })]),
  tx('t3', [line('bank', 70_000), line('sales', -70_000, { property: 'P3', project: 'PAINT', department: 'SALES' })]),
  // a split line: 25 % P1 / 75 % P2 of 2,000.00
  tx('t4', [line('bank', 200_000), line('sales', -200_000, { project: 'PAINT' }, { splitAllocations: [{ dimensions: { property: 'P1' }, weight: 0.25 }, { dimensions: { property: 'P2' }, weight: 0.75 }] })]),
  // no label at all
  tx('t5', [line('bank', 1_100), line('sales', -1_100)]),
  // a legacy field and an alias: "1 Ocean Ave" is P1
  tx('t6', [line('bank', 500), line('sales', -500, {}, { project: 'ROOF', dimensions: { property: '1 Ocean Ave' } })]),
];
const salesOf = (txs: Transaction[]) => -txs.flatMap(t => t.lines).filter(l => l.accountId === 'sales').reduce((s, l) => s + l.amountCents, 0);
const salesWhere = (text: string) => salesOf(scopeTransactionsToExpression(ledger, resolve(text)));
const ALL = salesOf(ledger);

test('parse and format round-trip, with escapes, exclusions, unions and *', () => {
  const text = 'property=P1|P2;project!=ROOF;department=SALES*';
  const expr = parseLabelExpression(text);
  assert.equal(formatLabelExpression(expr), text);
  assert.deepEqual(expr.clauses[1], { dimensionId: 'project', values: ['ROOF'], exclude: true });
  assert.equal(expr.clauses[2].beneath, true);
  const escaped = parseLabelExpression('tag=a\\;b|c\\|d|e\\=f');
  assert.deepEqual(escaped.clauses[0].values, ['a;b', 'c|d', 'e=f']);
  assert.equal(formatLabelExpression(escaped), 'tag=a\\;b|c\\|d|e\\=f');
  assert.deepEqual(singleLabelExpression({ dimensionId: 'property', value: 'P1' }), { clauses: [{ dimensionId: 'property', values: ['P1'] }] });
  assert.equal(singleLabelExpression({ dimensionId: 'property', value: '' }), null);
});

test('malformed filters are refused, never read as no filter', () => {
  for (const bad of ['', '   ', 'property', '=P1', 'property=', 'property=P1|', 'property=P1||P2', 'property=NORTH*|P3', ';;', 'x'.repeat(2001)]) {
    assert.throws(() => parseLabelExpression(bad), (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_SYNTAX', bad);
  }
  const many = Array.from({ length: 9 }, (_, i) => `l${i}=v`).join(';');
  assert.throws(() => parseLabelExpression(many), /At most 8/);
});

test('unknown labels and values, two include clauses on one label and unexpandable * are refused', () => {
  const code = (text: string) => { try { resolve(text); return 'ok'; } catch (e) { return e instanceof LabelExpressionError ? e.code : String(e); } };
  assert.equal(code('room=1'), 'LABEL_UNKNOWN');
  assert.equal(code('property=P9'), 'LABEL_UNKNOWN', 'a label with values defined only takes those values');
  assert.equal(code('property=P1;property=P2'), 'LABEL_AMBIGUOUS', 'a line carries one property: "both" can match nothing');
  assert.equal(code('tag=anything*'), 'LABEL_UNSUPPORTED', 'a free-text value has no values beneath it to expand');
  assert.equal(resolve('property=P3*').clauses[0].expandedCount, 0, 'a defined value with nothing beneath is itself');
  assert.equal(code('tag=anything'), 'ok', 'a free-text label takes what is written');
  assert.equal(code('Property=house 1'), 'ok', 'label by name, value by description, any case');
  assert.equal(code('property=P1;property!=P2'), 'ok', 'an include and an exclude on one label is fine');
  // a report that honours one label only refuses the rest instead of reading part of it
  assert.throws(() => resolveLabelExpression(parseLabelExpression('property=P1;project=ROOF'), catalog, SINGLE_LABEL_SUPPORT), /more than one label/);
  assert.throws(() => resolveLabelExpression(parseLabelExpression('property=P1|P2'), catalog, SINGLE_LABEL_SUPPORT), /several values/);
  assert.throws(() => resolveLabelExpression(parseLabelExpression('property!=P1'), catalog, SINGLE_LABEL_SUPPORT), /exclusion/);
});

test('each single value gives its own total; split lines are shared by weight; aliases count', () => {
  assert.equal(salesWhere('property=P1'), 10_000 + 50_000 + 500);
  assert.equal(salesWhere('property=P2'), 30_000 + 150_000);
  assert.equal(salesWhere('property=P3'), 70_000);
  assert.equal(salesWhere('project=ROOF'), 10_000 + 30_000 + 500);
  assert.equal(salesWhere('department=SALES'), 10_000 + 70_000);
});

test('intersections, unions, exclusions and hierarchies', () => {
  assert.equal(salesWhere('property=P1;project=ROOF'), 10_000 + 500, 'House 1 on the Roof job');
  assert.equal(salesWhere('property=P1|P2'), 10_000 + 50_000 + 500 + 30_000 + 150_000, 'House 1 or House 2');
  assert.equal(salesWhere('property=NORTH*'), salesWhere('property=P1|P2'), 'North and everything beneath it');
  assert.equal(salesWhere('project=ROOF;department!=OPS'), 10_000 + 500);
  assert.equal(salesWhere('property=P1|P2;project=PAINT'), 50_000 + 150_000);
  const north = resolve('property=NORTH*');
  assert.equal(north.clauses[0].expandedCount, 2);
  assert.match(north.description, /Property is North region \(with the 2 values beneath\)/);
});

test('complementary filters add back to the whole, line by line and part by part', () => {
  for (const [label, value] of [['property', 'P1'], ['property', 'P2'], ['project', 'ROOF'], ['department', 'SALES']]) {
    const inside = salesWhere(`${label}=${value}`);
    const outside = salesWhere(`${label}!=${value}`);
    assert.equal(inside + outside, ALL, `${label}=${value} + ${label}!=${value}`);
  }
  // values of one label plus "none of them" is the whole too (unlabelled lines fall in "not")
  assert.equal(salesWhere('property=P1') + salesWhere('property=P2') + salesWhere('property=P3') + salesWhere('property!=P1|P2|P3'), ALL);
});

test('the scoped entries keep only matching lines: the filtered figures are never the whole entry', () => {
  const scoped = scopeTransactionsToExpression(ledger, resolve('property=P2'));
  assert.deepEqual(scoped.map(t => t.id), ['t2', 't4']);
  assert.ok(scoped.every(t => t.lines.every(l => l.accountId === 'sales')), 'the unlabelled bank lines are not P2');
  const split = matchingParts(ledger[3].lines[1], ledger[3], resolve('property=P2'));
  assert.deepEqual(split.map(p => p.amountCents), [-150_000]);
});

test('cash variant: the entry\'s labelled lines say whose the unlabelled bank line is; when they disagree the cash is marked unexplained', () => {
  const bank = (t: Transaction[]) => t.flatMap(x => x.lines).filter(l => l.accountId === 'bank').reduce((s, l) => s + l.amountCents, 0);
  const isBank = (l: TransactionLine) => l.accountId === 'bank';
  const unexplained = (t: Transaction[]) => t.flatMap(x => x.lines).filter(l => l.accountId === 'bank' && (l as { __labelUnexplainedCash?: boolean }).__labelUnexplainedCash).reduce((s, l) => s + l.amountCents, 0);
  // t1 and t6 are P1 only: their bank lines follow. t4 splits one sale over P1 and P2 with one unlabelled bank line:
  // nothing in the books says how much of that cash is P1's, so the matching lines are kept and the bank line is marked unexplained (never refused)
  const scopedLedger = scopeCashEntriesToExpression(ledger, resolve('property=P1'), isBank);
  assert.equal(salesOf(scopedLedger), 10_000 + 50_000 + 500, 'the matching P1 lines stay');
  assert.equal(unexplained(scopedLedger), 200_000, 't4\'s unlabelled bank line is marked as unexplained cash');
  const withoutT4 = ledger.filter(t => t.id !== 't4');
  assert.equal(bank(scopeCashEntriesToExpression(withoutT4, resolve('property=P1'), isBank)), 10_000 + 500);
  assert.equal(scopeCashEntriesToExpression(ledger, null).length, ledger.length);

  // Codex on #1349: an exclusion filter must not bring back the excluded lines (or their cash). A receipt of 10,000
  // split 6,000 SALES / 4,000 OPS on one unlabelled bank line is never given to one side: each keeps its own lines
  // and the unlabelled bank line is marked unexplained cash.
  const mixed = tx('m1', [line('bank', 10_000), line('sales', -6_000, { department: 'SALES' }), line('sales', -4_000, { department: 'OPS' })]);
  for (const text of ['department!=SALES', 'department=SALES', 'department=OPS']) {
    const scoped = scopeCashEntriesToExpression([mixed], resolve(text), isBank);
    assert.equal(scoped.length, 1, text);
    assert.equal(unexplained(scoped), 10_000, `${text}: the unlabelled cash is marked unexplained`);
    assert.ok(scoped[0].lines.some(l => l.accountId === 'sales'), `${text}: matching lines stay`);
  }
  // a SALES-only receipt's unlabelled bank line is SALES cash: in SALES, not in "not SALES"; the two add to the whole
  const sales = [tx('s1', [line('bank', 6_000), line('sales', -6_000, { department: 'SALES' })]), tx('s2', [line('bank', 1_100), line('sales', -1_100)])];
  assert.equal(bank(scopeCashEntriesToExpression(sales, resolve('department=SALES'), isBank)), 6_000);
  assert.equal(bank(scopeCashEntriesToExpression(sales, resolve('department!=SALES'), isBank)), 1_100, 'only the unlabelled entry');
  // labelled on both sides but the cash lines carry the labels themselves: each side keeps its own cash, no refusal
  const ownCash = tx('o1', [line('bank', 6_000, { department: 'SALES' }), line('bank', 4_000, { department: 'OPS' }), line('sales', -6_000, { department: 'SALES' }), line('sales', -4_000, { department: 'OPS' })]);
  assert.equal(bank(scopeCashEntriesToExpression([ownCash], resolve('department!=SALES'), isBank)), 4_000);
  // an unlabelled line that is not cash (a tax line, say) does not make the cash unattributable
  const taxLine = tx('x1', [line('bank', 6_000, { department: 'SALES' }), line('bank', 4_000, { department: 'OPS' }), line('sales', -6_000, { department: 'SALES' }), line('sales', -3_000, { department: 'OPS' }), line('vat', -1_000)]);
  assert.equal(bank(scopeCashEntriesToExpression([taxLine], resolve('department=OPS'), isBank)), 4_000);
});

test('Codex on #1349: "Unassigned" (the breakdown\'s column for lines without a value) selects exactly those lines', () => {
  // only t5 has no property; the label has defined values, and "Unassigned" is not refused as unknown
  assert.equal(salesWhere('property=Unassigned'), 1_100);
  assert.equal(salesWhere('property!=Unassigned'), ALL - 1_100, 'the lines that have a property');
  assert.equal(salesWhere('property=P1|Unassigned'), 10_000 + 50_000 + 500 + 1_100, 'P1 (t1, a quarter of t4, t6) or none');
  // a free-text label (no values defined): no line carries a tag, so every line is "Unassigned"
  assert.equal(salesWhere('tag=Unassigned'), ALL);
  assert.match(resolve('property=Unassigned').description, /Unassigned \(no Property\)/);
  assert.throws(() => resolve('property=Unassigned*'), (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_UNSUPPORTED');
  // the complement still adds back to the whole
  assert.equal(salesWhere('property=P1|P2|P3') + salesWhere('property=Unassigned'), ALL);
});

test('the P&L screen’s one-label scoping (reportLabelScope.ts) keeps exactly the lines the server’s rule keeps', async () => {
  // ProfitAndLossView still scopes its fallback figures, columns and drill-down lists with scopeTransactionsToLabel;
  // pinned equal to the server's scopeTransactionsToExpression for every one-label case, so the two cannot drift
  const { scopeTransactionsToLabel } = await import('./reportLabelScope');
  const { LABEL_UNASSIGNED } = await import('./labelExpression');
  const entry = (id: string, lines: TransactionLine[], dims: Record<string, string> = {}) =>
    ({ id, date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', dimensions: dims, lines }) as unknown as Transaction;
  const books = [
    entry('line', [{ accountId: 'sales', amountCents: -10_000, dimensions: { property: 'P1' } }, { accountId: 'cash', amountCents: 10_000 }]),
    entry('entry', [{ accountId: 'sales', amountCents: -2_000 }, { accountId: 'cash', amountCents: 2_000 }], { property: 'P1' }),
    entry('override', [{ accountId: 'sales', amountCents: -300, dimensions: { property: 'P2' } }, { accountId: 'cash', amountCents: 300 }], { property: 'P1' }),
    entry('split', [{ accountId: 'repairs', amountCents: 1_001, splitAllocations: [{ weight: 60, dimensions: { property: 'P1' } }, { weight: 40, dimensions: { property: 'P3' } }] } as TransactionLine, { accountId: 'cash', amountCents: -1_001 }]),
    entry('alias', [{ accountId: 'sales', amountCents: -50, dimensions: { property: '1 ocean ave' } }, { accountId: 'cash', amountCents: 50 }]),
    entry('name', [{ accountId: 'sales', amountCents: -70, dimensions: { property: 'House 2' } }, { accountId: 'cash', amountCents: 70 }]),
    entry('child', [{ accountId: 'sales', amountCents: -400, dimensions: { property: 'P2' } }, { accountId: 'cash', amountCents: 400 }]),
    entry('none', [{ accountId: 'fees', amountCents: 30 }, { accountId: 'cash', amountCents: -30 }]),
  ];
  const shape = (rows: Transaction[]) => rows.map(t => `${t.id}:${(t.lines || []).map(l => `${l.accountId}${l.amountCents}`).join(',')}`);
  for (const value of ['P1', 'House 1', '1 Ocean Ave', 'P2', 'P3', 'NORTH', LABEL_UNASSIGNED]) {
    const filter = { dimensionId: 'property', value };
    const server = scopeTransactionsToExpression(books, resolveLabelExpression(singleLabelExpression(filter)!, { dimensions, nodes }));
    assert.deepEqual(shape(scopeTransactionsToLabel(books, filter, nodes, 'USD')), shape(server), value);
  }
  // and the figures differ per value, so an equality of empty lists proves nothing
  assert.deepEqual(shape(scopeTransactionsToLabel(books, { dimensionId: 'property', value: 'P1' }, nodes, 'USD')), ['line:sales-10000', 'entry:sales-2000,cash2000', 'override:cash300', 'split:repairs601', 'alias:sales-50']);
});

test('owner review on #1349: a name or value ending in a backslash keeps its operator, its exclusion and its * (round trip)', () => {
  // `\\` is a literal backslash, so `Dept\\!=Sales` is the label `Dept\` excluded; the parser used to look at one
  // character before `!`, take it for `\!`, and read an include of the label `Dept\!`. The `*` check had the same flaw.
  const cases: LabelExpression['clauses'] = [
    { dimensionId: 'Dept\\', values: ['Sales'], exclude: true },
    { dimensionId: 'Dept\\', values: ['Sales'] },
    { dimensionId: 'Dept\\\\', values: ['Sales'], exclude: true },
    { dimensionId: 'Dept!', values: ['Sales'] },
    { dimensionId: 'Dept!', values: ['Sales'], exclude: true },
    { dimensionId: 'Dept\\!', values: ['Sales', 'Ops\\'], exclude: true },
    { dimensionId: 'region', values: ['North\\'], beneath: true },
    { dimensionId: 'region', values: ['North\\\\', 'South\\'], beneath: true },
    { dimensionId: 'region', values: ['North\\', 'South\\'] },
    { dimensionId: 'region', values: ['Star*'] },
    { dimensionId: 'region', values: ['Star*'], beneath: true },
  ];
  for (const clause of cases) {
    const text = formatLabelExpression({ clauses: [clause] });
    assert.deepEqual(parseLabelExpression(text).clauses[0], clause, text);
  }
  assert.deepEqual(parseLabelExpression('Dept\\\\!=Sales').clauses[0], { dimensionId: 'Dept\\', values: ['Sales'], exclude: true });
  assert.deepEqual(parseLabelExpression('Dept\\!=Sales').clauses[0], { dimensionId: 'Dept!', values: ['Sales'] }, 'an escaped ! is part of the name');
});

for (const currency of ['USD', 'JPY'] as const) {
  test(`owner review on #1349: the exclusion on a label whose name ends in a backslash excludes (${currency})`, () => {
    // a label displayed as `Dept\` (id `dept`): Sales 6,000 and Operations 4,000; excluding Sales leaves Operations' 4,000.
    // A second label is displayed as `Dept\!`, and the Sales entry carries it too: the old parser read the exclusion as
    // `Dept\!=SALES`, an include of that label, and answered 6,000.
    const books = { dimensions: [{ id: 'dept', name: 'Dept\\' }, { id: 'other', name: 'Dept\\!' }], nodes: [] as DimensionNode[] };
    const entries = [
      { ...tx('s', [line('bank', 6_000), line('sales', -6_000, { dept: 'SALES', other: 'SALES' })]), currency },
      { ...tx('o', [line('bank', 4_000), line('sales', -4_000, { dept: 'OPS' })]), currency },
    ] as Transaction[];
    const income = (text: string) => -scopeTransactionsToExpression(entries, resolveLabelExpression(parseLabelExpression(text), books))
      .flatMap(t => t.lines || []).filter(l => l.accountId === 'sales').reduce((sum, l) => sum + l.amountCents, 0);
    const text = formatLabelExpression({ clauses: [{ dimensionId: 'Dept\\', values: ['SALES'], exclude: true }] });
    assert.equal(text, 'Dept\\\\!=SALES');
    assert.equal(income(text), 4_000, 'Operations only');
    assert.equal(income('Dept\\\\=SALES'), 6_000);
    assert.equal(income(text) + income('Dept\\\\=SALES'), 10_000, 'a filter and its exclusion add back to the whole');
  });
}
