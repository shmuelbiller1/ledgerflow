/**
 * D-36: the weekly Stryker job for the tax and rules groups (.github/workflows/mutation.yml, `stryker-tax-d36`)
 * runs exactly the groups of scripts/tax-mutation-groups.mjs, every group keeps the 90 gate, no file is mutated
 * twice (here or in the two older tax runs), and every file and suite a group names exists.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error -- a plain .mjs module shared with the Stryker config, no types
import { taxMutationGroups } from '../../scripts/tax-mutation-groups.mjs';
// @ts-expect-error -- a plain .mjs Stryker config, no types
import tax from '../../stryker.tax.config.mjs';
// @ts-expect-error -- a plain .mjs Stryker config, no types
import taxRules from '../../stryker.tax-rules.config.mjs';

interface Group { break: number; mutate: string[]; tests: string[] }
const groups = taxMutationGroups as Record<string, Group>;

test('D-36: the weekly matrix runs every group, and only those', () => {
  const workflow = readFileSync('.github/workflows/mutation.yml', 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  stryker-tax-d36:\n'));
  assert.ok(job.length > 1, 'the stryker-tax-d36 job is in mutation.yml');
  const matrix = /\n {8}group: \[([^\]]*)\]\n/.exec(job);
  assert.deepEqual(matrix?.[1].split(',').map(name => name.trim()), Object.keys(groups));
  assert.match(job, /\n {6}LF_TAX_MUTATION_SET: \$\{\{ matrix\.group \}\}\n/);
  assert.match(job, /\n {6}- run: npm run test:mutation:tax-d36\n/);
  assert.match(job, /\n {4}timeout-minutes: 60\n/);
  const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts['test:mutation:tax-d36'], 'stryker run stryker.tax-d36.config.mjs');
});

test('D-36: every group keeps the 90 gate and names files and suites that exist, each file once', () => {
  const seen = new Map<string, string>();
  for (const file of [...(tax as { mutate: string[] }).mutate, ...(taxRules as { mutate: string[] }).mutate]) seen.set(file, 'an older tax run');
  for (const [name, group] of Object.entries(groups)) {
    assert.ok(group.break >= 90, `${name} break ${group.break}`);
    assert.ok(group.mutate.length > 0 && group.tests.length > 0, name);
    for (const file of group.mutate) {
      assert.ok(/^src\/(lib\/(tax|rules)|areas\/tax\/domain\/tax)\//.test(file), `${name}: ${file} is outside the tax and rules folders`);
      assert.ok(existsSync(file), `${name}: ${file} does not exist`);
      assert.equal(seen.get(file), undefined, `${file} is mutated by ${seen.get(file)} and by ${name}`);
      seen.set(file, name);
    }
    for (const suite of group.tests) assert.ok(existsSync(suite), `${name}: ${suite} does not exist`);
    assert.equal(new Set(group.tests).size, group.tests.length, `${name} lists a suite twice`);
  }
  assert.equal(seen.size, 12 + 82);
});

test('D-36: the table prints cover every file of the five table groups, and each of those groups runs them', () => {
  const tables = ['rules-packs', 'us-a', 'us-b', 'il-tax', 'intl'];
  const printed = [...readFileSync('src/tests/tax-table-prints.test.ts', 'utf8').matchAll(/^ {2}'(src\/(?:lib|areas\/tax\/domain\/tax)\/[^']+\.ts)': \w+,$/gm)].map(m => m[1]);
  assert.deepEqual([...printed].sort(), tables.flatMap(name => groups[name].mutate).sort());
  for (const name of tables) assert.ok(groups[name].tests.includes('src/tests/tax-table-prints.test.ts'), `${name} runs the table prints`);
});
