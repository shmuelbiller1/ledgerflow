import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { durationsInReports, filePattern, filesInReport, planShards, TIMINGS_PATH } from './e2e-shard-plan.mjs';

const report = {
  suites: [
    { title: 'a.spec.ts', file: 'a.spec.ts', specs: [
      { file: 'a.spec.ts', tests: [{ projectName: 'chromium', results: [{ duration: 1000 }, { duration: 500 }] }] },
      { file: 'a.spec.ts', tests: [{ projectName: 'firefox', results: [{ duration: 99999 }] }] },
    ] },
    { title: 'dir', file: 'dir/b.spec.ts', suites: [
      { title: 'inner', specs: [{ file: 'dir/b.spec.ts', tests: [{ projectName: 'chromium', results: [{ duration: 4000 }] }] }] },
    ] },
    { title: 'engines.spec.ts', file: 'engines.spec.ts', specs: [
      { file: 'engines.spec.ts', tests: [{ projectName: 'webkit', results: [{ duration: 7 }] }] },
    ] },
  ],
};

test('reads the chromium files and their measured work (retries included) from a Playwright report', () => {
  assert.deepEqual(filesInReport(report), ['e2e/a.spec.ts', 'e2e/dir/b.spec.ts']);
  assert.deepEqual(durationsInReports([report, report]), { 'e2e/a.spec.ts': 3000, 'e2e/dir/b.spec.ts': 8000 });
});

test('every file goes to exactly one shard, the work is even, and the plan is the same every time', () => {
  const timings = { 'e2e/big.spec.ts': 900, 'e2e/m1.spec.ts': 500, 'e2e/m2.spec.ts': 400, 'e2e/s1.spec.ts': 300, 'e2e/s2.spec.ts': 200, 'e2e/s3.spec.ts': 100 };
  const files = Object.keys(timings).reverse();
  const plan = planShards(files, timings, 3);
  assert.deepEqual(plan.flatMap(s => s.files).sort(), Object.keys(timings).sort());
  assert.deepEqual(plan.map(s => s.work), [900, 800, 700]);
  assert.deepEqual(planShards([...files].reverse(), timings, 3), plan, 'input order does not matter');
  // what equal counts would have done: two files each, 900+500 against 200+100
  assert.ok(Math.max(...plan.map(s => s.work)) - Math.min(...plan.map(s => s.work)) <= 200);
});

test('a new spec with no measurement weighs the median, and a shard count below 1 is refused', () => {
  const timings = { 'e2e/a.spec.ts': 100, 'e2e/b.spec.ts': 300, 'e2e/c.spec.ts': 500 };
  const plan = planShards(['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/c.spec.ts', 'e2e/new.spec.ts'], timings, 2);
  assert.ok(plan.some(s => s.files.includes('e2e/new.spec.ts')));
  assert.equal(plan.reduce((sum, s) => sum + s.work, 0), 100 + 300 + 500 + 300);
  assert.throws(() => planShards(['e2e/a.spec.ts'], timings, 0), /positive whole number/);
});

test('each pattern matches its own file and no other, whatever the names share', () => {
  const files = ['e2e/layout.spec.ts', 'e2e/phone-layout.spec.ts', 'e2e/layout.spec.tsx', 'e2e/a/layout.spec.ts', 'e2e/layoutXspec.ts', 'e2e/x(1)+.spec.ts'];
  const abs = files.map(f => `/home/runner/work/ledgerflow/ledgerflow/${f}`);
  for (const file of files) {
    const re = new RegExp(filePattern(file));
    assert.deepEqual(abs.filter(a => re.test(a)), [`/home/runner/work/ledgerflow/ledgerflow/${file}`], file);
  }
});

test('the committed timings are spec files with positive whole milliseconds', () => {
  const timings = JSON.parse(readFileSync(TIMINGS_PATH, 'utf8'));
  const entries = Object.entries(timings);
  assert.ok(entries.length > 100, `only ${entries.length} timed spec files`);
  for (const [file, ms] of entries) {
    assert.match(file, /^e2e\/(?:[^/]+\/)*[^/]+\.spec\.tsx?$/);
    assert.ok(Number.isInteger(ms) && ms > 0, `${file}: ${ms}`);
  }
});

test('the browser shards in CI use this plan, from the files Playwright itself lists', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('  e2e_shards:'), ci.indexOf('  e2e_targeted:'));
  assert.match(job, /playwright test --list --project=chromium --reporter=json/);
  assert.match(job, /node scripts\/e2e-shard-plan\.mjs --list [^\n]* --shard "\$SHARD" --of 5/);
  assert.doesNotMatch(job, /--shard=\$\{\{ matrix\.shard \}\}\/5/, 'the count-based split is gone');
  assert.match(job, /shard: \[1, 2, 3, 4, 5\]/);
});
