/** Owner, 7 Dec: a workspace keeps as many labels (dimension axes) as its books need; there is no count cap. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dimensionAxesInput } from '../server/commands/dimensions';

test('more than the old 50 labels are accepted in one save', () => {
  const dimensions = Array.from({ length: 120 }, (_, i) => ({ id: `axis_${i}`, name: `Label ${i}` }));
  assert.equal(dimensionAxesInput.parse({ dimensions }).dimensions.length, 120);
});

test('a save still needs at least one label, and each label is still checked', () => {
  assert.throws(() => dimensionAxesInput.parse({ dimensions: [] }));
  assert.throws(() => dimensionAxesInput.parse({ dimensions: [{ id: 'a', name: 'x'.repeat(121) }] }));
});
