/** BUG-25 (#1671): a label written with other capitals gets the label's own id where a request comes in. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { withLabelIds } from '../lib/labelIds';

const books = { dimensions: [{ id: 'branch' }, { id: 'project' }, { id: 'Region' }] };

test('every map of labels in a request, however deep, and nothing else', () => {
  const sent = {
    name: 'Branch', targetDimensions: { BRANCH: 'North' }, metadata: { dimensions: { Branch: 'as sent' } }, opened: { dimensions: { Branch: 'as shown' } },
    bill: { splits: [{ dimensions: { Branch: 'North', ' PROJECT ': 'Roof' } }] },
    transaction: { lines: [{ Branch: 1, dimensions: { branch: 'South', Branch: 'North' }, splitAllocations: [{ weight: 1, dimensions: { Branch: 'East' } }] }] },
    dimensions: [{ id: 'Branch' }],
  };
  const before = structuredClone(sent);
  assert.deepEqual(withLabelIds(sent, books), {
    ...sent, targetDimensions: { branch: 'North' },
    bill: { splits: [{ dimensions: { branch: 'North', project: 'Roof' } }] },
    transaction: { lines: [{ Branch: 1, dimensions: { branch: 'South' }, splitAllocations: [{ weight: 1, dimensions: { branch: 'East' } }] }] },
  });
  assert.deepEqual(sent, before, 'the request itself is left alone');
});

test('a label the books really have with capitals stays, one written right stays, an empty one does not hide a full one', () => {
  const right = { lines: [{ dimensions: { Region: 'R1', branch: 'North' } }] };
  assert.equal(withLabelIds(right, books), right, 'nothing to change: the same object');
  assert.deepEqual(withLabelIds({ dimensions: { branch: '', Branch: 'North' } }, books), { dimensions: { branch: 'North' } });
  assert.deepEqual(withLabelIds({ dimensions: { REGION: 'R1' } }, null), { dimensions: { region: 'R1' } });
});

test('twenty thousand entries take no time', () => {
  const lines = Array.from({ length: 4 }, () => ({ accountId: 'a', amountCents: 1, dimensions: { Branch: 'North', project: 'Roof' } }));
  const started = performance.now();
  withLabelIds({ transactions: Array.from({ length: 20_000 }, () => ({ lines })) }, books);
  assert.ok(performance.now() - started < 2_000);
});
