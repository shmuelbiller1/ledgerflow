/**
 * The yen/KWD run's gate (scripts/currency-run-check.ts): a new failure blocks, a listed failure that
 * now passes must come off the list, and the list only shrinks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseReport, check, update, runnerProblem, LIST, type KnownFailure } from '../../scripts/currency-run-check';

const line = (file: string, testName: string, status: string) => JSON.stringify({ file, test: testName, status });
const report = [
  line('src/tests/a.test.tsx', 'screen > shows $5.00', 'fail'),
  line('src/tests/a.test.tsx', 'screen > saves', 'pass'),
  line('src/tests/b.test.ts', 'totals', 'fail'),
  line('src/tests/b.test.ts', 'later', 'cancelled'),
  line('src/tests/c.test.ts', 'fixed now', 'pass'),
  line('src/tests/c.test.ts', 'not yet', 'skip'),
  'not json: ignored',
].join('\n');
const known: KnownFailure[] = [
  { currency: 'JPY', file: 'src/tests/a.test.tsx', test: 'screen > shows $5.00', category: 'test:expects-usd-text' },
  { currency: 'JPY', file: 'src/tests/c.test.ts', test: 'fixed now', category: 'bug' },
  { currency: 'JPY', file: 'src/tests/d.test.ts', test: 'in another shard', category: 'bug' },
  { currency: 'KWD', file: 'src/tests/b.test.ts', test: 'totals', category: 'bug' },
];

test('reads the reporter\'s lines', () => {
  const results = parseReport(report);
  assert.equal(results.length, 6);
  assert.deepEqual(results.map(r => r.status), ['fail', 'pass', 'fail', 'cancelled', 'pass', 'skip']);
});

test('a failure not on the list is new; a listed one that passes must come off; other shards and other currencies are ignored', () => {
  const { failures, unexpected, nowPassing } = check(parseReport(report), known, 'JPY');
  assert.equal(failures.length, 2);
  assert.deepEqual(unexpected.map(r => r.test), ['totals']); // listed for KWD only
  assert.deepEqual(nowPassing.map(r => r.test), ['fixed now']);
  assert.deepEqual(check(parseReport(report), known, 'KWD').unexpected.map(r => r.test), ['screen > shows $5.00']);
  // the normal USD run has no list: every failure counts
  assert.equal(check(parseReport(report), known, 'USD').unexpected.length, 2);
});

test('--update drops what ran and passed, keeps what did not run, and adds new failures only when asked', () => {
  const next = update(parseReport(report), known, 'JPY', false);
  assert.deepEqual(next.filter(k => k.currency === 'JPY').map(k => k.test), ['screen > shows $5.00', 'in another shard']);
  assert.equal(next.filter(k => k.currency === 'KWD').length, 1);
  const withNew = update(parseReport(report), known, 'JPY', true);
  assert.ok(withNew.some(k => k.currency === 'JPY' && k.test === 'totals' && k.category === 'triage'));
});

test('a file or suite that failed as a whole always blocks, apart from the tests, and never goes on the list', () => {
  const whole = `${report}\n${JSON.stringify({ file: 'src/tests/e.test.tsx', test: 'src/tests/e.test.tsx', status: 'fail', whole: true, message: 'test failed' })}`;
  const { failures, unexpected, broken } = check(parseReport(whole), known, 'JPY');
  assert.equal(failures.length, 2, 'not counted as a test');
  assert.deepEqual(unexpected.map(r => r.test), ['totals']);
  assert.deepEqual(broken.map(r => r.file), ['src/tests/e.test.tsx']);
  const listedToo: KnownFailure[] = [...known, { currency: 'JPY', file: 'src/tests/e.test.tsx', test: 'src/tests/e.test.tsx', category: 'bug' }];
  assert.equal(check(parseReport(whole), listedToo, 'JPY').broken.length, 1, 'listing it does not excuse it');
  assert.ok(!update(parseReport(whole), known, 'JPY', true).some(k => k.file === 'src/tests/e.test.tsx'));
});

test('the reporter reports a file whose process died, and a suite whose hook threw, as failed as a whole', { timeout: 60_000 }, async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'currency-reporter-'));
  try {
    fs.writeFileSync(path.join(dir, 'killed.test.mjs'), "import test from 'node:test';\ntest('first', () => {});\ntest('dies', () => { process.kill(process.pid, 'SIGKILL'); });\ntest('never runs', () => {});\n");
    fs.writeFileSync(path.join(dir, 'exits.test.mjs'), "import test from 'node:test';\ntest('fails', () => { throw new Error('known'); });\n");
    fs.writeFileSync(path.join(dir, 'aborts.test.mjs'), "import test from 'node:test';\ntest('fails', () => { throw new Error('known'); });\ntest('dies', () => { process.abort(); });\n");
    fs.writeFileSync(path.join(dir, 'hook.test.mjs'), "import test, { describe, before } from 'node:test';\ndescribe('hooked', () => { before(() => { throw new Error('hook broke'); }); test('inside', () => {}); });\ndescribe('plain', () => { test('fails', () => { throw new Error('no'); }); test('passes', () => {}); });\n");
    const out = path.join(dir, 'report.jsonl');
    try {
      execFileSync(process.execPath, ['--test', `--test-reporter=${path.resolve('scripts/currency-reporter.mjs')}`, `--test-reporter-destination=${out}`, 'killed.test.mjs', 'hook.test.mjs', 'exits.test.mjs', 'aborts.test.mjs'], { cwd: dir, stdio: 'ignore', env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } }); // a run of its own, not a part of this one
    } catch { /* the run fails, as it should */ }
    const results = parseReport(fs.readFileSync(out, 'utf8'));
    const whole = results.filter(r => r.whole).map(r => `${r.test} | ${r.message}`);
    assert.equal(whole.length, 3, JSON.stringify(results));
    assert.ok(whole.includes('aborts.test.mjs (the file itself) | test failed'), 'a crash after a failing test still counts');
    assert.deepEqual(results.filter(r => r.file === 'exits.test.mjs').map(r => `${r.test}=${r.status}`), ['fails=fail'], 'exit code 1 after a failing test is that failure');
    assert.ok(whole.includes('killed.test.mjs (the file itself) | test failed'), 'the killed file');
    assert.ok(whole.includes('hooked (the suite itself) | hook broke'), 'the suite whose hook threw');
    assert.deepEqual(results.filter(r => !r.whole && r.file.endsWith('hook.test.mjs')).map(r => `${r.test}=${r.status}`), ['hooked > inside=cancelled', 'plain > fails=fail', 'plain > passes=pass'], 'a suite that only has failing tests is not failed as a whole');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('exit code 1 after the file\'s failing tests (one defined in a helper too) is those failures; with none, or by a signal, it counts', async () => {
  // what node sends when --test-force-exit loses the end of a file's stream: every test, then "test failed"
  // for the file with exit code 1 (seen in CI on loans-view and locally on save-failures-books)
  const cwd = process.cwd();
  const leaf = (file: string, name: string, ok: boolean) => [
    { type: 'test:start', data: { nesting: 0, name, file: `${cwd}/${file}` } },
    { type: ok ? 'test:pass' : 'test:fail', data: { nesting: 0, name, file: `${cwd}/${file}`, details: { type: 'test', ...(ok ? {} : { error: { failureType: 'testCodeFailure', message: 'known' } }) } } },
  ];
  const fileFailed = (file: string, exitCode: number | null, signal: string | null) => [
    { type: 'test:fail', data: { nesting: 0, name: file, file: `${cwd}/${file}`, details: { type: 'test', error: { failureType: 'testCodeFailure', message: 'test failed', exitCode, signal } } } },
  ];
  const events = [
    ...leaf('src/tests/own.test.tsx', 'a', true), ...leaf('src/tests/own.test.tsx', 'b', false), ...fileFailed('src/tests/own.test.tsx', 1, null),
    ...leaf('src/tests/shared.test.tsx', 'module loads', true), ...leaf('src/tests/helpers/harness.ts', 'shared case', false), ...fileFailed('src/tests/shared.test.tsx', 1, null),
    ...leaf('src/tests/passing.test.tsx', 'a', true), ...fileFailed('src/tests/passing.test.tsx', 1, null),
    ...leaf('src/tests/oom.test.tsx', 'a', false), ...fileFailed('src/tests/oom.test.tsx', null, 'SIGKILL'),
    ...leaf('src/tests/crash.test.tsx', 'a', false), ...fileFailed('src/tests/crash.test.tsx', 7, null),
  ];
  const { default: reporter } = await import('../../scripts/currency-reporter.mjs');
  let out = '';
  for await (const chunk of reporter(events)) out += chunk;
  const whole = parseReport(out).filter(r => r.whole).map(r => r.file);
  assert.deepEqual(whole, ['src/tests/passing.test.tsx', 'src/tests/oom.test.tsx', 'src/tests/crash.test.tsx']);
  assert.equal(parseReport(out).filter(r => !r.whole).length, 7, 'every test still reported');
});

test('the runner\'s exit code: 0, or 1 with a failing test in the report; anything else fails (Codex #1086)', () => {
  const results = parseReport(report);
  assert.equal(runnerProblem(undefined, results), null, 'not given (a local run)');
  assert.equal(runnerProblem(0, results), null);
  assert.equal(runnerProblem(1, results), null, 'known failures end with 1');
  assert.match(runnerProblem(1, results.filter(r => r.status !== 'fail')) ?? '', /no failing test is in the report/);
  assert.match(runnerProblem(1, []) ?? '', /no failing test/);
  assert.match(runnerProblem(137, results) ?? '', /stopped \(exit code 137, signal 9: out of memory/);
  assert.match(runnerProblem(2, results) ?? '', /stopped \(exit code 2\)/);
});

test('npm run test:currency hands the runner\'s exit code to the checker, which then decides', () => {
  const script = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts['test:currency'] as string;
  assert.match(script, /; tsx scripts\/currency-run-check\.ts \S+ --runner-exit=\$\?$/);
});

test('the committed list is well formed: yen or KWD only, each test once, a category for each', () => {
  const list = JSON.parse(fs.readFileSync(LIST, 'utf8')) as KnownFailure[];
  const keys = list.map(k => `${k.currency}|${k.file}|${k.test}`);
  assert.equal(new Set(keys).size, keys.length, 'a test is listed twice');
  for (const k of list) {
    assert.ok(k.currency === 'JPY' || k.currency === 'KWD', `${k.currency}: only the yen and KWD runs have known failures`);
    assert.ok(k.file && k.test && k.category, `incomplete entry: ${JSON.stringify(k)}`);
  }
});

test('yen and dinar failure debt cannot be reintroduced into the committed allowance list', () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(LIST, 'utf8')), [],
    'Fix the currency failure or explicitly label a genuinely USD fixture; never restore an allowance.');
});
