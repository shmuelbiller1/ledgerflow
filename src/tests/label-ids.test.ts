/** BUG-25 (#1671): a label written with other capitals gets the label's own id where a request comes in. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { withLabelIds, withPartialLabels } from '../lib/labelIds';
import { guardPlainRecordSave } from '../server/commands/plainRecordGuards';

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

test('one label named by its path is put right too, and counts where the record is checked', () => {
  assert.deepEqual(withLabelIds({ partialUpdate: { 'dimensions.Branch': 'North', notes: 'x' } }, books), { partialUpdate: { 'dimensions.branch': 'North', notes: 'x' } });
  assert.deepEqual(withLabelIds({ 'dimensions.branch': 'South', 'dimensions.Branch': 'North' }, books), { 'dimensions.branch': 'South' });
  const stored = { id: 'a', dimensions: { branch: 'South', project: 'Roof' } };
  assert.deepEqual(withPartialLabels(stored, { 'dimensions.branch': 'North' }), { id: 'a', dimensions: { branch: 'North', project: 'Roof' } });
  assert.deepEqual(stored.dimensions, { branch: 'South', project: 'Roof' });
});

test('a whole form saved again over an old record is no change of its labels; another value still is', () => {
  const asset = { status: 'active', dimensions: { Branch: 'North' } };
  guardPlainRecordSave('assets', asset, { ...asset, dimensions: { branch: 'North' } }, books);
  guardPlainRecordSave('assets', asset, { ...asset, note: 'only this' }, books);
  assert.throws(() => guardPlainRecordSave('assets', asset, { ...asset, dimensions: { branch: 'South' } }, books), /dimensions/);
  const order = { status: 'accepted', items: [{ id: 'i', dimensions: { Branch: 'North' } }] };
  guardPlainRecordSave('estimates', order, { ...order, items: [{ id: 'i', dimensions: { branch: 'North' } }] }, books);
});
