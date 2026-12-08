/**
 * ARCH-2 step 2: readers take a line's label from its dimensions map first (lineLabel), so a new row that
 * carries the label only in the map is read the same as an old row that carries only the legacy field.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { lineLabel } from '../lib/canonicalLineDimensions';
import { evaluateRuleCondition } from '../lib/rulesEngine';
import type { AutoRule, Transaction, TransactionLine } from '../types';

const tx = (line: TransactionLine): Transaction => ({
  id: 't', uid: 'u', workspaceId: 'ws', date: '2026-12-01', description: 'Hardware store', totalAmountCents: 500,
  currency: 'USD', status: 'completed', type: 'actual', lines: [line, { accountId: 'cash', amountCents: -500 }],
});

describe('ARCH-2 step 2: readers use the map', () => {
  test('lineLabel: map first, else the legacy field, never a placeholder', () => {
    assert.equal(lineLabel({ dimensions: { project: 'New' }, project: 'Old' }, 'project'), 'New');
    assert.equal(lineLabel({ project: 'Old' }, 'project'), 'Old');
    assert.equal(lineLabel({ project: 'Unassigned' }, 'project'), undefined);
    assert.equal(lineLabel({ dimensions: { fund: 'Grant' } }, 'fund'), 'Grant');
    assert.equal(lineLabel({}, 'department'), undefined);
  });

  test('a rule matching a project matches a map-only row exactly as a legacy row', () => {
    const rule = { id: 'r', name: 'House 1', condition: { project: 'house 1' } } as unknown as AutoRule;
    const legacyRow = tx({ accountId: 'exp', amountCents: 500, project: 'House 1' });
    const mapRow = tx({ accountId: 'exp', amountCents: 500, dimensions: { project: 'House 1' } });
    assert.equal(evaluateRuleCondition(rule, legacyRow), true);
    assert.equal(evaluateRuleCondition(rule, mapRow), true, 'before ARCH-2 step 2 the map-only row was missed');
  });
});
