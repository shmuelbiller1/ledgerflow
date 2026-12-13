/**
 * RCC-1: the label filter every report shares (labelExpression.ts). Worked figures with deliberately different
 * amounts per property, project and department, so a filter that reads the wrong label (or none) cannot pass.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import {
  formatLabelExpression, LabelExpressionError, matchingParts, parseLabelExpression, resolveLabelExpression,
  scopeCashEntriesToExpression, scopeTransactionsToExpression, singleLabelExpression, SINGLE_LABEL_SUPPORT,
  type ResolvedLabelExpression,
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

test('cash variant keeps the unlabelled bank line of an entry labelled on one value only', () => {
  const p1: ResolvedLabelExpression = resolve('property=P1');
  const cash = scopeCashEntriesToExpression(ledger, p1);
  const bank = (t: Transaction[]) => t.flatMap(x => x.lines).filter(l => l.accountId === 'bank').reduce((s, l) => s + l.amountCents, 0);
  // t1 and t6 are P1 only: their bank lines follow; t4 is split over P1 and P2, so its bank line is not dragged in
  assert.equal(bank(cash), 10_000 + 500);
  assert.equal(scopeCashEntriesToExpression(ledger, null).length, ledger.length);
});
