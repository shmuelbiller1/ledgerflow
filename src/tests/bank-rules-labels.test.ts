/**
 * A rule's project / class / location (the Rules screen's "Set class" and friends) now reaches a bank line's
 * suggestion as a label, as its node id when one matches; before, the bank rules passed only tags and
 * `targetDimensions`, so a bank line ignored those three fields.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestFromRules } from '../lib/bankRules';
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
