/** BUG-25 (#1671): an app or an import may write "Branch" for the label "branch"; the books keep one spelling, the one every report looks up. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalEntryDimensions, lineLabel } from '../lib/canonicalLineDimensions';

test('labels are kept under their own id, whatever letters they came in', () => {
  const entry = { lines: [
    { accountId: 'a', amountCents: 100, dimensions: { Branch: 'North', PROJECT: 'Roof' } },
    { accountId: 'b', amountCents: -60, dimensions: { branch: 'South', Branch: 'North' } },
    { accountId: 'c', amountCents: -40, class: 'Ops', dimensions: { Class: 'Other' }, splitAllocations: [{ weight: 1, dimensions: { Branch: 'East' } }, { weight: 1, dimensions: { branch: 'West' } }] },
  ] };
  const [first, second, third] = canonicalEntryDimensions(entry).lines as unknown as Array<Record<string, unknown> & { dimensions: Record<string, string> }>;
  assert.deepEqual(first.dimensions, { branch: 'North', project: 'Roof' });
  assert.deepEqual(second.dimensions, { branch: 'South' }, 'the one written as the label is wins');
  assert.deepEqual([third.dimensions, 'class' in third], [{ class: 'Other' }, false]);
  assert.deepEqual(third.splitAllocations, [{ weight: 1, dimensions: { branch: 'East' } }, { weight: 1, dimensions: { branch: 'West' } }]);
  assert.equal(lineLabel(first, 'branch'), 'North');
  assert.deepEqual(entry.lines[0].dimensions, { Branch: 'North', PROJECT: 'Roof' }, 'the caller\'s own entry is left alone');
});

test('an entry with nothing to change is the same entry', () => {
  const entry = { lines: [{ accountId: 'a', amountCents: 1, dimensions: { branch: 'North' }, splitAllocations: [{ weight: 1, dimensions: { project: 'Roof' } }] }] };
  assert.equal(canonicalEntryDimensions(entry), entry);
});
