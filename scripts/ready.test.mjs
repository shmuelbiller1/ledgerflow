import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { guardTests, refreshes, WHAT_TO_DO, whatToDo } from './ready.mjs';
import readyReporter from './ready-reporter.mjs';

const tests = ['src/tests', 'src/lib'].flatMap(dir => readdirSync(dir).map(name => join(dir, name))).filter(file => /\.test\.tsx?$/.test(file));
const read = file => readFileSync(file, 'utf8');

test('the checks that turned most runs red are among the ones it runs', () => {
  const chosen = guardTests(tests, read);
  for (const name of ['authz-inventory', 'quality-ratchet', 'currency-patterns', 'commands-baseline', 'bug-patterns', 'commands', 'pq3-hs256-callers', 'migration-checksums', 'migration-versions-unique',
    'route-policy-coverage', 'i18n-table', 'brand-name', 'security-sweep', 'aud05-job-registry', 'flo-quality-versions', 'a231-utc-dates', 'frontend-control-inventory', 'sandbox-sql-baseline', 'schema-drift']) {
    assert.ok(chosen.includes(`src/tests/${name}.test.ts`), name);
  }
  assert.ok(chosen.length < 200, `${chosen.length} files: it has to stay a matter of minutes`);
});

test('every advice belongs to a check that exists', () => {
  const files = [...tests, 'scripts/ci-doc-tests.test.mjs'];
  for (const [pattern, advice] of WHAT_TO_DO) assert.ok(files.some(file => pattern.test(file) && whatToDo(file) === advice), String(pattern));
  assert.equal(whatToDo('src/tests/credits.test.ts'), '');
});

test('every command an advice names exists', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const [, advice] of WHAT_TO_DO) for (const [, name] of advice.matchAll(/npm run ([\w:-]+)/g)) assert.ok(scripts[name], name);
});

test('it refreshes only what the change touches', () => {
  assert.deepEqual(refreshes(['e2e/a.spec.ts']), []);
  assert.deepEqual(refreshes(['supabase/migrations/1.sql']).map(([what]) => what), ['the migration fingerprints']);
  assert.equal(refreshes(['src/server/commands/payments.ts']).length, 2);
});

test('the reporter names each failed test once and counts the rest', async () => {
  const failed = (name, failureType) => ({ type: 'test:fail', data: { name, file: join(process.cwd(), 'src/tests/a.test.ts'), details: { error: Object.assign(new Error('outer'), { failureType, cause: new Error(`${name} said`) }) } } });
  async function* events() {
    yield { type: 'test:pass', data: { name: 'fine', details: {} } };
    yield { type: 'test:pass', data: { name: 'left out', skip: true, details: {} } };
    yield failed('wrong', 'testCodeFailure');
    yield failed('its suite', 'subtestsFailed');
  }
  const rows = [];
  for await (const line of readyReporter(events())) rows.push(JSON.parse(line));
  assert.deepEqual(rows, [{ file: 'src/tests/a.test.ts', name: 'wrong', message: 'wrong said' }, { passed: 1, failed: 1, skipped: 1 }]);
});
