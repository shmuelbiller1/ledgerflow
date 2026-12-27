import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { followedByTheGraph, guardTests, isTestFile, looser, naming, refreshes, WHAT_TO_DO, whatToDo, withoutUnmerged } from './ready.mjs';
import readyReporter from './ready-reporter.mjs';
import { allUnitTestFiles } from './source-sets.mjs';

const tests = [...allUnitTestFiles(), ...readdirSync('scripts').map(name => join('scripts', name))].filter(isTestFile);
const read = file => readFileSync(file, 'utf8');

test('the checks that turned most runs red are among the ones it runs', () => {
  const chosen = guardTests(tests, read);
  for (const name of ['authz-inventory', 'quality-ratchet', 'currency-patterns', 'commands-baseline', 'bug-patterns', 'commands', 'pq3-hs256-callers', 'migration-checksums', 'migration-versions-unique',
    'route-policy-coverage', 'i18n-table', 'brand-name', 'security-sweep', 'aud05-job-registry', 'flo-quality-versions', 'a231-utc-dates', 'frontend-control-inventory', 'sandbox-sql-baseline', 'schema-drift']) {
    assert.ok(chosen.includes(`src/tests/${name}.test.ts`), name);
  }
  assert.ok(chosen.includes('scripts/ci-doc-tests.test.mjs') && !chosen.includes('scripts/kev-check.test.mjs'));
  assert.ok(chosen.length < 200, `${chosen.length} files: it has to stay a matter of minutes`);
});

test('every advice belongs to a check that exists', () => {
  for (const [pattern, advice] of WHAT_TO_DO) assert.ok(tests.some(file => pattern.test(file) && whatToDo(file) === advice), String(pattern));
  assert.equal(whatToDo('src/tests/credits.test.ts'), '');
  assert.match(whatToDo('src/tests/route-policy-coverage.test.ts', ['src/tests/route-policy-coverage.test.ts']), /comment at the top/);
  // named like another check, and about something else
  for (const file of ['item-bundles', 'group-translation-minor-units', 'migration-trial-balance-proof']) assert.equal(whatToDo(`src/tests/${file}.test.ts`), '', file);
});

test('every command an advice names exists', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const [, advice] of WHAT_TO_DO) for (const [, name] of advice.matchAll(/npm run ([\w:-]+)/g)) assert.ok(scripts[name], name);
});

test('it refreshes only what the change touches', () => {
  assert.deepEqual(refreshes(['e2e/a.spec.ts']), []);
  assert.ok(refreshes(['src/schemas.ts']).some(([what]) => /command files/.test(what)));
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
    yield { type: 'test:pass', data: { name: 'a suite with no database', skip: true, details: { type: 'suite' } } };
  }
  const rows = [];
  for await (const line of readyReporter(events())) rows.push(JSON.parse(line));
  assert.deepEqual(rows, [{ file: 'src/tests/a.test.ts', name: 'wrong', message: 'wrong said' }, { passed: 1, failed: 1, skipped: 2 }]);
});

test('a migration that is not on main may change again; one that is keeps its fingerprint', () => {
  const manifest = { note: 'n', order: ['1.sql', '2.sql'], migrations: { '1.sql': 'a', '2.sql': 'b' } };
  assert.deepEqual(withoutUnmerged(manifest, ['1.sql']), { note: 'n', order: ['1.sql'], migrations: { '1.sql': 'a' } });
});

test('a baseline that allows more, or lost a number, is looser than main', () => {
  assert.deepEqual(looser({ any: 3, big: 2, gone: 1 }, { any: 2, big: 4 }), ['big', 'gone']);
});

test('tests are found by the name of a file that is gone', () => {
  assert.deepEqual(naming(['src/tests/fixtures/13-accounts.csv'], ['a', 'b'], file => (file === 'a' ? "read('13-accounts.csv')" : '')), ['a']);
  assert.deepEqual(naming([], ['a'], () => ''), []);
});

test('a changed package or compiler setting reaches every test, not only the ones that name the file', () => {
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'src/lib/a.ts', 'server.ts']) assert.ok(followedByTheGraph(file), file);
  for (const file of ['docs/package.json', 'quality-baseline.json', 'supabase/migrations/1.sql']) assert.ok(!followedByTheGraph(file), file);
});

test('the check does not wait for itself: a file it loads later reads this one', async () => {
  const { spawnSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync('scripts/ci-affected-tests.mjs', 'utf8'), /from '\.\/ready\.mjs'/, 'once nothing reads it back, this test can go');
  // loading both the way main() does, from a file that is itself the one started
  const start = readFileSync('scripts/ready.mjs', 'utf8').split('\n').findLast(line => line.startsWith('if (process.argv[1]'));
  assert.doesNotMatch(start ?? '', /\bawait main\(\)/);
  assert.equal(spawnSync('node', ['--check', 'scripts/ready.mjs']).status, 0);
});
