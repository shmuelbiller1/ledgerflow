/**
 * Hand-run helper: print a multi-entity blueprint and its command-ready dimension/node inputs.
 * Usage: npx tsx scripts/multi-entity-blueprints.ts [blueprint-id]
 */
import { MULTI_ENTITY_BLUEPRINTS, getMultiEntityBlueprint, multiEntityBlueprintInputs } from '../src/lib/multiEntityBlueprints';

const requested = process.argv[2];
const selected = requested ? getMultiEntityBlueprint(requested) : undefined;
if (requested && !selected) {
  console.error(`Unknown blueprint: ${requested}. Choose one of: ${MULTI_ENTITY_BLUEPRINTS.map(item => item.id).join(', ')}`);
  process.exitCode = 1;
} else {
  const blueprints = selected ? [selected] : MULTI_ENTITY_BLUEPRINTS;
  console.log(JSON.stringify(blueprints.map(blueprint => ({ blueprint, inputs: multiEntityBlueprintInputs(blueprint) })), null, 2));
}
