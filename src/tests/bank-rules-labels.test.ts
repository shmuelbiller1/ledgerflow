/**
 * A rule's project / class / location (the Rules screen's "Set class" and friends) now reaches a bank line's
 * suggestion as a label, as its node id when one matches; before, the bank rules passed only tags and
 * `targetDimensions`, so a bank line ignored those three fields.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestFromRules } from '../areas/banking/domain/bankRules';
import { loadBankRuleInputs } from '../areas/banking/server/bankRuleService';
import type { Firestore } from '../server/db/firestore';
import type { AutoRule, DimensionNode } from '../types';

const nodes = [
  { id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' },
  { id: 'L1', dimensionId: 'location', description: 'Haifa', status: 'active', aliases: ['HFA'] },
] as DimensionNode[];
const rule = (id: string, priority: number, action: AutoRule['action']): AutoRule =>
  ({ id, name: id, isActive: true, priority, condition: { descriptionContains: 'depot' }, action } as AutoRule);
const line = { description: 'OFFICE DEPOT #12', amountCents: -25000, date: '2026-05-01' };

test('class, location and project become labels, as node ids when a node matches', () => {
  const s = suggestFromRules([rule('R1', 1, { targetClass: ' retail ', targetLocation: 'HFA', targetProject: 'Website' })], line, { nodes });
  assert.deepEqual(s?.dimensions, { class: 'C1', location: 'L1', project: 'Website' });
});

test('without nodes the name is kept as typed', () => {
  assert.deepEqual(suggestFromRules([rule('R1', 1, { targetClass: 'Retail' })], line)?.dimensions, { class: 'Retail' });
});

test('the first rule wins, and an explicit targetDimensions value beats the field', () => {
  const s = suggestFromRules([
    rule('R1', 1, { targetDimensions: { class: 'C9' }, targetLocation: 'Haifa' }),
    rule('R2', 2, { targetClass: 'Retail', targetLocation: 'Tel Aviv' }),
  ], line, { nodes });
  assert.deepEqual(s?.dimensions, { class: 'C9', location: 'L1' });
});

// a fake database: rows by collection, each with its row id; the workspace record by id
function fakeDb(rows: Record<string, Array<{ id: string; data: Record<string, unknown> }>>, workspace?: Record<string, unknown>) {
  const snap = (list: Array<{ id: string; data: Record<string, unknown> }>) => ({ empty: list.length === 0, docs: list.map(r => ({ id: r.id, data: () => r.data })) });
  return {
    collection: (name: string) => ({
      where: () => ({ get: async () => snap(rows[name] || []) }),
      doc: () => ({ get: async () => ({ data: () => workspace }) }),
    }),
  } as unknown as Firestore;
}
const ruleRow = { id: 'R1', data: { workspaceId: 'ws1', name: 'R1', isActive: true, priority: 1, condition: { descriptionContains: 'depot' }, action: { targetClass: 'Retail' } } };

test('the server loader gives each node its own id, not the row id, so the suggestion holds C1', async () => {
  const db = fakeDb({ autoRules: [ruleRow], dimensionNodes: [{ id: 'ws1_class_C1', data: { workspaceId: 'ws1', id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' } }] });
  const { rules, context } = await loadBankRuleInputs(db, null, 'ws1');
  assert.deepEqual(context.nodes?.map(n => n.id), ['C1']);
  assert.deepEqual(suggestFromRules(rules, line, context)?.dimensions, { class: 'C1' });
});

test('with no node rows the loader falls back to the labels on the workspace record', async () => {
  const db = fakeDb({ autoRules: [ruleRow] }, { dimensionNodes: [{ id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' }] });
  const { rules, context } = await loadBankRuleInputs(db, null, 'ws1');
  assert.deepEqual(suggestFromRules(rules, line, context)?.dimensions, { class: 'C1' });
});
