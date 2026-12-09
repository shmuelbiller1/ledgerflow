import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { z } from 'zod';
import ids from '../../scripts/command-fragment-ids.json';
import { renderCommandArtifacts, validateStableIds } from '../../scripts/generate-commands';
import { commandRegistry } from '../server/commands/defaultRegistry';

const base = commandRegistry.list()[0];
function command(name: `${string}.${string}`, input: z.ZodType) {
  return { ...base, name, input, describe: {
    sentence: `Unique description for ${name}.`,
    example: { uniqueExample: name },
    refusals: [{ code: 'INVALID_INPUT', when: `Unique condition for ${name}`, next: `Unique recovery for ${name}` }],
  } };
}
const render = (commands: ReturnType<typeof command>[]) => renderCommandArtifacts({ registry: { list: () => commands } });
const schemaFile = (name: string) => `src/lib/commandSchemas.generated/${name.replace('.', '_')}.ts`;

/** Evaluate the generated modules themselves, including their generated shared references. */
function expandedSchema(artifacts: Record<string, string>, name: string): unknown {
  function load(source: string, parts?: unknown): Record<string, unknown> {
    const module = { exports: {} };
    runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, {
      module, exports: module.exports,
      require: (path: string) => {
        assert.equal(path, './shared');
        return { COMMAND_SCHEMA_PARTS: parts };
      },
    });
    return module.exports;
  }
  const shared = load(artifacts['src/lib/commandSchemas.generated/shared.ts']);
  return JSON.parse(JSON.stringify(load(artifacts[schemaFile(name)], shared.COMMAND_SCHEMA_PARTS).COMMAND_INPUT_SCHEMA));
}

function assertSchema(artifacts: Record<string, string>, definition: ReturnType<typeof command>) {
  assert.deepEqual(expandedSchema(artifacts, definition.name), z.toJSONSchema(definition.input, { io: 'input', unrepresentable: 'any' }));
}

test('compatibility IDs reject duplicates, invalid hashes, invalid names and unsafe numeric aliases', () => {
  validateStableIds(ids);
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  assert.throws(() => validateStableIds({ fragments: { [a]: 0, [b]: 0 }, commands: {} }), /Duplicate fragments/);
  assert.throws(() => validateStableIds({ fragments: {}, commands: { 'probe.first': 0, 'probe.second': 0 } }), /Duplicate commands/);
  assert.throws(() => validateStableIds({ fragments: { invalid: 0 }, commands: {} }), /Invalid fragments/);
  assert.throws(() => validateStableIds({ fragments: {}, commands: { invalid: 0 } }), /Invalid commands/);
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
    assert.throws(() => validateStableIds({ fragments: { [a]: value }, commands: {} }), /Invalid fragments/);
  }
});

test('different fragment contents with the same hash fail closed before any artifacts are returned', () => {
  assert.throws(() => renderCommandArtifacts({ hashFragment: () => '0'.repeat(64) }), /hash collision/);
  assert.throws(() => renderCommandArtifacts({ hashFragment: () => 'not-a-digest' }), /Invalid schema fragment digest/);
});

test('legacy shared fragments remain shared when command removal leaves only one use', () => {
  const first = command('singleowner.first', z.object({ first: z.string() }));
  const second = command('secondowner.second', z.object({ second: z.string() }));
  const both = render([first, second]);
  const alone = render([first]);
  const digest = createHash('sha256').update('{"type":"string"}').digest('hex');
  const id = (ids.fragments as Record<string, number>)[digest];
  assert.notEqual(id, undefined, 'the independently chosen leaf has a compatibility ID');
  assert.ok(alone[schemaFile(first.name)].includes(`COMMAND_SCHEMA_PARTS.part${id}`));
  assert.equal(alone[schemaFile(first.name)], both[schemaFile(first.name)]);
  assert.equal(alone['src/lib/commandManifests.generated/singleowner.ts'], both['src/lib/commandManifests.generated/singleowner.ts']);
  assert.equal(alone[schemaFile(second.name)], undefined);
  assert.equal(alone['src/lib/commandManifests.generated/secondowner.ts'], undefined);
  assertSchema(alone, first);
});

test('new unique-to-shared promotion and removal preserve schema meaning and unrelated artifacts', () => {
  const input = z.object({ novelPromotionProbe: z.string().min(137).max(911) }).strict();
  const first = command('promotionfirst.probe', input);
  const second = command('promotionsecond.probe', input);
  const unrelated = command('untouched.probe', z.object({ separateProbe: z.number().min(283) }));
  const unique = render([first, unrelated]);
  const shared = render([first, second, unrelated]);
  assert.notEqual(unique[schemaFile(first.name)], shared[schemaFile(first.name)], 'only the direct user gains a shared reference');
  for (const definition of [first, second, unrelated]) assertSchema(shared, definition);
  for (const definition of [first, unrelated]) assertSchema(unique, definition);
  assert.equal(shared[schemaFile(unrelated.name)], unique[schemaFile(unrelated.name)]);
  assert.equal(shared['src/lib/commandManifests.generated/untouched.ts'], unique['src/lib/commandManifests.generated/untouched.ts']);
  assert.deepEqual(render([unrelated, first]), unique, 'removal and reversed insertion order exactly reconstruct unique output');
});

test('independent command additions regenerate deterministically when combined in either order', () => {
  // Model two independent branch snapshots without checking out or creating another Git branch.
  const common = command('common.probe', z.object({ baselineProbe: z.boolean() }));
  const input = z.object({ concurrentProbe: z.string().min(317).max(997) }).strict();
  const branchA = command('agentfirst.added', input);
  const branchB = command('agentsecond.added', input);
  const a = render([common, branchA]);
  const b = render([branchB, common]);
  const combined = render([common, branchA, branchB]);
  assert.deepEqual(render([branchB, common, branchA]), combined);
  assert.deepEqual(render([common, branchA, branchB]), combined, 'repeated generation is identical');
  assert.deepEqual(expandedSchema(a, branchA.name), expandedSchema(combined, branchA.name));
  assert.deepEqual(expandedSchema(b, branchB.name), expandedSchema(combined, branchB.name));
  assert.equal(combined[schemaFile(common.name)], a[schemaFile(common.name)]);
  assert.equal(combined[schemaFile(common.name)], b[schemaFile(common.name)]);
  for (const definition of [common, branchA, branchB]) assertSchema(combined, definition);
});

test('fresh processes produce identical artifacts across locale and timezone settings', () => {
  const script = "import {createHash} from 'node:crypto'; import {renderCommandArtifacts} from './scripts/generate-commands.ts'; process.stdout.write(createHash('sha256').update(JSON.stringify(renderCommandArtifacts())).digest('hex'));";
  const hash = (TZ: string, LANG: string) => execFileSync(process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    { cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test', TZ, LANG, LC_ALL: LANG }, encoding: 'utf8', timeout: 30_000 }).trim();
  const first = hash('Pacific/Auckland', 'C');
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(hash('America/Los_Angeles', 'he_IL.UTF-8'), first);
});
