import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// AUD-06: every unit test file under src/ is one that `npm test` and `npm run test:cov` run.
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const toRegex = (glob: string) => new RegExp('^' + escapeRegex(glob).replace(/\\\*/g, '[^/]*') + '$');

test('every src/**/*.test.ts(x) file is matched by the npm test globs', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  for (const script of ['test', 'test:cov']) {
    const globs = pkg.scripts[script].split(/\s+/).filter(p => p.startsWith('src/') && p.includes('.test.'));
    const patterns = globs.map(toRegex);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.test\.tsx?$/.test(e.name)) files.push(full);
      }
    };
    walk('src');
    const missed = files.filter(f => !patterns.some(p => p.test(f)));
    assert.deepEqual(missed, [], `${script} does not run these test files; widen its globs`);
  }
});

// CI-HANG (5 Dec): a test that never settles once left a unit shard silent until the job's 30-minute cancel, with no
// name. A per-test timeout ends it within minutes and names the test, and the live hang reporter flushes a `::error`
// workflow command while a test is still stuck even if the shard is later SIGKILLed by the CI job timeout.
test('the unit test scripts end a test that never settles, naming it', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  for (const script of ['test', 'test:shard', 'test:shard:cov', 'test:currency']) {
    const timeout = /--test-timeout=(\d+)/.exec(pkg.scripts[script])?.[1];
    assert.ok(timeout, `${script} has no --test-timeout`);
    assert.ok(Number(timeout) <= 10 * 60_000, `${script}: a timeout of ${timeout} ms is too close to the CI job's own 30-minute cancel`);
  }
  for (const script of ['test:shard', 'test:shard:cov', 'test:currency']) {
    assert.match(
      pkg.scripts[script],
      /--test-reporter=\.\/scripts\/unit-hang-reporter\.mjs\s+--test-reporter-destination=stderr/,
      `${script} must wire ./scripts/unit-hang-reporter.mjs to stderr so silent hangs emit a live CI annotation`,
    );
    assert.match(
      pkg.scripts[script],
      /--test-reporter=spec\s+--test-reporter-destination=stdout/,
      `${script} must preserve spec output on stdout alongside custom reporters`,
    );
  }
});
