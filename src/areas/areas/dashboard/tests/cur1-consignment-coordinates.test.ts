import test from 'node:test';
import assert from 'node:assert/strict';
import { CUR1_CASES, cur1Entry } from './helpers/cur1Fixtures';

test('CUR-1d: consignment coordinates use source payable weights, not converted amounts', async () => {
  const { consignmentSettlementCoordinates, allocateConsignmentSettlementLines } = await import('../lib/consignmentSettlement');
  for (const c of CUR1_CASES) {
    const entry = cur1Entry(c);
    entry.lines[1] = { ...entry.lines[1], splitAllocations: entry.lines[0].splitAllocations, baseAmountCents: -c.whole };
    const coordinates = consignmentSettlementCoordinates([entry], [entry.id], 'cash');
    assert.deepEqual(coordinates.map(row => row.weight), [1, 1], 'source two units stay equally weighted regardless of home currency');
    const allocated = allocateConsignmentSettlementLines([{ amountCents: 9 }, { amountCents: -9 }], coordinates);
    assert.deepEqual(allocated.map(l => l.amountCents), [5, 4, -5, -4]);
    assert.equal(allocated.reduce((s, l) => s + l.amountCents, 0), 0);
  }
});
