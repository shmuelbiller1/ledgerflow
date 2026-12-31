import test from 'node:test';
import assert from 'node:assert/strict';
import { MULTI_ENTITY_BLUEPRINTS, getMultiEntityBlueprint, multiEntityBlueprintInputs } from '../lib/multiEntityBlueprints';
import { dimensionAxesInput, dimensionNodeInput } from '../server/commands/dimensions';

test('industry multi-entity blueprints produce valid dimension command inputs without inventing tax facts', () => {
  assert.deepEqual(MULTI_ENTITY_BLUEPRINTS.map(item => item.id), ['real_estate_group', 'multi_brand_commerce', 'regional_distributor']);
  for (const blueprint of MULTI_ENTITY_BLUEPRINTS) {
    const inputs = multiEntityBlueprintInputs(blueprint);
    assert.equal(dimensionAxesInput.safeParse({ dimensions: inputs.dimensions }).success, true, blueprint.id);
    for (const node of inputs.nodes) assert.equal(dimensionNodeInput.safeParse(node).success, true, `${blueprint.id}:${node.node.id}`);
    assert.equal(inputs.dimensions.filter(axis => axis.isWorld).length, 1);
    assert.ok(inputs.dimensions.some(axis => axis.id === 'world' && axis.role === 'self-balancing'));
    assert.ok(blueprint.setupNotes.some(note => /tax/i.test(note)), 'the preset requires real tax identity to be supplied');
    assert.ok(!('taxProfiles' in blueprint), 'tax registration values are not fabricated');
  }
});

test('unknown multi-entity blueprint IDs do not silently choose a default', () => {
  assert.equal(getMultiEntityBlueprint('unknown'), undefined);
});
