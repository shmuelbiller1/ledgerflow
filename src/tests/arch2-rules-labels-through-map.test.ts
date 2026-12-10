/**
 * ARCH-2: a rule's class / location / project action is compared by name and set through the line's map. Before, it
 * set only the old field, so the ledger door (canonicalLineDimensions) put the map's value back and the rule changed
 * nothing; and it compared against the old field, which holds the node id since step 1, so a line already labelled
 * looked different on every run. A class- or location-only rule also reported no change, so a dry run never listed it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRuleAction, dryRunRules } from '../lib/rulesEngine';
import { canonicalLineDimensions } from '../lib/canonicalLineDimensions';
import { lineLabelText, setLineDimension } from '../lib/dimensionUtils';
import type { AutoRule, DimensionNode, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const nodes: DimensionNode[] = [
  { id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' } as DimensionNode,
  { id: 'C2', dimensionId: 'class', description: 'Wholesale', status: 'active' } as DimensionNode,
  { id: 'L1', dimensionId: 'location', description: 'Haifa', status: 'active' } as DimensionNode,
];
const accounts = [makeChartAccount({ id: 'soft', workspaceId: 'w', name: 'Software', type: 'expense' }), makeChartAccount({ id: 'bank', workspaceId: 'w', name: 'Checking', type: 'asset', category: 'Cash' })];
const context = { workspaceId: 'w', accounts, currency: 'ILS', nodes };
const stored = (line: TransactionLine) => canonicalLineDimensions(setLineDimension(line, 'class', 'Retail', nodes));
const tx = makeTransaction({ id: 't1', workspaceId: 'w', date: '2026-05-01', description: 'GitHub invoice', totalAmountCents: 2500, status: 'completed',
  lines: [stored({ id: 'a', accountId: 'soft', amountCents: 2500 }), stored({ id: 'b', accountId: 'bank', amountCents: -2500 })] });
const rule = (action: AutoRule['action']): AutoRule => ({ id: 'r1', name: 'GitHub', isActive: true, priority: 1, condition: { descriptionContains: 'GitHub' }, action } as AutoRule);

test('a class rule moves a labelled line to the new class, and the door keeps it', () => {
  const { modifiedTx, changes } = applyRuleAction(rule({ targetClass: 'Wholesale' }), tx, context);
  const saved = modifiedTx.lines.map(canonicalLineDimensions);
  assert.deepEqual(saved.map(l => [l.dimensions?.class, lineLabelText(l, 'class', nodes)]), [['C2', 'Wholesale'], ['C2', 'Wholesale']]);
  assert.deepEqual(changes, ['Set class to "Wholesale"']);
});

test('a line already in the class is left alone: no change, nothing rewritten', () => {
  const { modifiedTx, changes } = applyRuleAction(rule({ targetClass: 'Retail' }), tx, context);
  assert.deepEqual(changes, []);
  assert.deepEqual(modifiedTx.lines, tx.lines);
  // by id too
  assert.deepEqual(applyRuleAction(rule({ targetClass: 'C1' }), tx, context).changes, []);
  // and in another case or with spaces: the node lookup finds C1, so nothing changes
  for (const targetClass of ['retail', ' RETAIL ']) {
    const again = applyRuleAction(rule({ targetClass }), tx, context);
    assert.deepEqual(again.changes, [], targetClass);
    assert.deepEqual(again.modifiedTx.lines, tx.lines, targetClass);
  }
});

test('location and project go through the map; a name that is no node is kept as typed', () => {
  const { modifiedTx, changes } = applyRuleAction(rule({ targetLocation: 'Haifa', targetProject: 'Website' }), tx, context);
  const saved = modifiedTx.lines.map(canonicalLineDimensions);
  assert.deepEqual(saved.map(l => [l.dimensions?.location, l.dimensions?.project, lineLabelText(l, 'class', nodes)]), [['L1', 'Website', 'Retail'], ['L1', 'Website', 'Retail']]);
  assert.deepEqual(changes, ['Set project to "Website"', 'Set location to "Haifa"']);
});

test('a dry run lists a class-only rule once, and a second run over its result finds nothing to do', () => {
  const first = dryRunRules([rule({ targetClass: 'Wholesale' })], [tx], context);
  assert.equal(first.summary.totalMatched, 1);
  const after = { ...tx, lines: tx.lines.map(l => canonicalLineDimensions(applyRuleAction(rule({ targetClass: 'Wholesale' }), tx, context).modifiedTx.lines.find(m => m.id === l.id)!)) };
  assert.equal(dryRunRules([rule({ targetClass: 'Wholesale' })], [after], context).summary.totalMatched, 0);
});
