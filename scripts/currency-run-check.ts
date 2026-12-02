/**
 * The yen/KWD test run's gate (owner, 22 Nov: "find it, so the bugs show themselves").
 *
 * CI runs the whole unit suite again with `LF_TEST_CURRENCY=JPY` (no decimals) and `=KWD` (three), next
 * to the normal USD run (`npm run test:currency`; `scripts/currency-reporter.mjs` writes one JSON line per test).
 * The legacy allowance list, `src/tests/currency-known-failures.json`, is now empty (30 Nov 2026), and
 * currency-run-check.test.ts keeps it empty. This reads that report and:
 *
 *   - fails on a failure that is NOT on the list (a new currency bug, or a new test that assumes USD);
 *   - fails when a listed test now PASSES: take it off the list, so the list only shrinks;
 *   - skipped / cancelled tests count as neither. Listed tests that did not run (another shard) are ignored;
 *   - a whole file or suite that failed by itself (`whole`: the process died, a hook threw) always fails, under
 *     its own heading, and is never put on the list: its other tests did not run.
 *
 * Without LF_TEST_CURRENCY (or with USD) the list is empty: any failure fails, as in the normal run.
 *
 *   npx tsx scripts/currency-run-check.ts run.jsonl            check (CI)
 *     --runner-exit=<code>   the test runner's exit code (npm run test:currency passes it): 0, or 1 with a failing
 *                            test in the report; anything else (a crash, out of memory) fails, whatever the report says
 *   npx tsx scripts/currency-run-check.ts run.jsonl --update   after a fix: drop the listed tests that ran
 *                                                            and passed; add failures only with --add-new
 *
 * A folder fix: run its tests in yen and in KWD with
 *   `--test-reporter=./scripts/currency-reporter.mjs --test-reporter-destination=x.jsonl`,
 * then `--update` (once per currency), and commit the shorter list.
 */
import fs from 'fs';

export interface KnownFailure { currency: string; file: string; test: string; category: string }
/** `whole`: a file or suite that failed by itself, not one test (see the reporter). */
export interface Result { file: string; test: string; status: 'pass' | 'fail' | 'skip' | 'cancelled'; message?: string; whole?: boolean }

export const LIST = 'src/tests/currency-known-failures.json';

/** The report `scripts/currency-reporter.mjs` writes: one JSON line per leaf test. */
export function parseReport(text: string): Result[] {
  return text.split('\n').filter(l => l.trim().startsWith('{')).map(l => JSON.parse(l) as Result);
}

const keyOf = (r: { file: string; test: string }) => `${r.file} :: ${r.test}`;

export function check(results: Result[], known: KnownFailure[], currency: string) {
  const listed = new Set(known.filter(k => k.currency === currency).map(keyOf));
  const failures = results.filter(r => r.status === 'fail' && !r.whole);
  const unexpected = failures.filter(r => !listed.has(keyOf(r)));
  const nowPassing = results.filter(r => r.status === 'pass' && listed.has(keyOf(r)));
  const broken = results.filter(r => r.status === 'fail' && r.whole);
  return { failures, unexpected, nowPassing, broken };
}

/**
 * The test runner's own exit code, against its report: what is wrong, or null. Exit code 1 is what any run
 * with a failing test (known ones included) ends with; anything else means the runner itself stopped.
 */
export function runnerProblem(exitCode: number | undefined, results: Result[]): string | null {
  if (exitCode === undefined || exitCode === 0) return null;
  if (exitCode === 1) return results.some(r => r.status === 'fail') ? null : 'the test runner failed (exit code 1), but no failing test is in the report';
  return `the test runner itself stopped (exit code ${exitCode}${exitCode > 128 ? `, signal ${exitCode - 128}: out of memory is 134 or 137` : ''})`;
}

export function update(results: Result[], known: KnownFailure[], currency: string, addNew: boolean): KnownFailure[] {
  const ran = new Set(results.filter(r => r.status === 'pass' || r.status === 'fail').map(keyOf));
  const failing = new Map(results.filter(r => r.status === 'fail' && !r.whole).map(r => [keyOf(r), r]));
  const kept = known.filter(k => k.currency !== currency || !ran.has(keyOf(k)) || failing.has(keyOf(k)));
  if (addNew) {
    const have = new Set(kept.filter(k => k.currency === currency).map(keyOf));
    for (const [key, r] of failing) if (!have.has(key)) kept.push({ currency, file: r.file, test: r.test, category: 'triage' });
  }
  return kept.sort((a, b) => a.currency.localeCompare(b.currency) || a.file.localeCompare(b.file) || a.test.localeCompare(b.test));
}

if (process.argv[1] && /currency-run-check\.ts$/.test(process.argv[1])) {
  const reportPath = process.argv.slice(2).find(a => !a.startsWith('--')) || 'currency-run.jsonl';
  const currency = (process.env.LF_TEST_CURRENCY || 'USD').toUpperCase();
  if (!fs.existsSync(reportPath)) {
    console.error(`No test report at ${reportPath}: the test run did not start or crashed before writing it.`);
    process.exit(1);
  }
  const results = parseReport(fs.readFileSync(reportPath, 'utf8'));
  const known: KnownFailure[] = fs.existsSync(LIST) ? JSON.parse(fs.readFileSync(LIST, 'utf8')) : [];
  if (process.argv.includes('--update')) {
    const next = update(results, known, currency, process.argv.includes('--add-new'));
    fs.writeFileSync(LIST, `${JSON.stringify(next, null, 1)}\n`);
    const before = known.filter(k => k.currency === currency).length;
    const after = next.filter(k => k.currency === currency).length;
    console.log(`${LIST}: ${currency} ${before} → ${after} known failures.`);
    process.exit(0);
  }
  const exitArg = process.argv.find(a => a.startsWith('--runner-exit='));
  const runnerExit = exitArg ? Number(exitArg.slice('--runner-exit='.length)) : undefined;
  const problem = runnerProblem(runnerExit !== undefined && Number.isInteger(runnerExit) ? runnerExit : undefined, results);
  if (problem) {
    console.error(`✖ ${problem}. The report (${results.length} results) cannot be trusted; see the test output above.`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Test runner on ${currency} books::${problem}`);
    process.exit(1);
  }
  if (results.length === 0) {
    console.error(`${reportPath} has no test results.`);
    process.exit(1);
  }
  const { failures, unexpected, nowPassing, broken } = check(results, known, currency);
  const ran = results.filter(r => !r.whole && (r.status === 'pass' || r.status === 'fail')).length;
  console.log(`\n${currency} books: ${ran} tests ran, ${failures.length} failed (${failures.length - unexpected.length} known), ${nowPassing.length} known failures now pass.`);
  if (unexpected.length) {
    console.log(`\n✖ ${unexpected.length} NEW failure(s) on ${currency} books. Never format or convert money without its currency`
      + ' (AGENTS.md, "Money and currency"). If the test is about USD on purpose, give it USD books itself.');
    for (const r of unexpected) console.log(`  ${r.file} :: ${r.test}${r.message ? `\n      ${r.message}` : ''}`);
  }
  if (nowPassing.length) {
    console.log(`\n✖ ${nowPassing.length} known failure(s) now pass on ${currency} books. Take them off the list:`
      + `\n  LF_TEST_CURRENCY=${currency} npx tsx scripts/currency-run-check.ts ${reportPath} --update`);
    for (const r of nowPassing) console.log(`  ${r.file} :: ${r.test}`);
  }
  if (broken.length) {
    console.log(`\n✖ ${broken.length} test file(s) or suite(s) failed as a whole on ${currency} books: the process stopped`
      + ' (out of memory, a crash) or a hook threw, so some of their tests did not run. Not necessarily about currency;'
      + ' run the file alone to see why.');
    for (const r of broken) console.log(`  ${r.file} :: ${r.test}${r.message ? `\n      ${r.message}` : ''}`);
  }
  if (process.env.GITHUB_ACTIONS) {
    // annotations: readable on the PR (and through the API) without opening the job log
    const esc = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    for (const r of unexpected) console.log(`::error file=${r.file},title=New failure on ${currency} books::${esc(`${r.test}${r.message ? ` — ${r.message}` : ''}`)}`);
    for (const r of nowPassing) console.log(`::error file=${r.file},title=Passes now on ${currency} books: take it off the known list::${esc(r.test)}`);
    for (const r of broken) console.log(`::error file=${r.file},title=Failed as a whole on ${currency} books (some tests did not run)::${esc(`${r.test}${r.message ? ` — ${r.message}` : ''}`)}`);
  }
  if (unexpected.length || nowPassing.length || broken.length) process.exit(1);
  console.log('✔ no new currency failures, and the known list is current.');
}
