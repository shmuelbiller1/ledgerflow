/**
 * The yen/KWD test run's gate (owner, 22 Nov: "find it, so the bugs show themselves").
 *
 * CI runs the whole unit suite again with `LF_TEST_CURRENCY=JPY` (no decimals) and `=KWD` (three), next
 * to the normal USD run (`npm run test:currency`; `scripts/currency-reporter.mjs` writes one JSON line per test). Some tests fail there today; they are
 * listed in `src/tests/currency-known-failures.json`. This reads that report and:
 *
 *   - fails on a failure that is NOT on the list (a new currency bug, or a new test that assumes USD);
 *   - fails when a listed test now PASSES: take it off the list, so the list only shrinks;
 *   - skipped / cancelled tests count as neither. Listed tests that did not run (another shard) are ignored.
 *
 * Without LF_TEST_CURRENCY (or with USD) the list is empty: any failure fails, as in the normal run.
 *
 *   npx tsx scripts/currency-run-check.ts run.jsonl            check (CI)
 *   npx tsx scripts/currency-run-check.ts run.jsonl --update   after a fix: drop the listed tests that ran
 *                                                            and passed; add failures only with --add-new
 *
 * A folder fix: run its tests in yen and in KWD with
 *   `--test-reporter=./scripts/currency-reporter.mjs --test-reporter-destination=x.jsonl`,
 * then `--update` (once per currency), and commit the shorter list.
 */
import fs from 'fs';

export interface KnownFailure { currency: string; file: string; test: string; category: string }
export interface Result { file: string; test: string; status: 'pass' | 'fail' | 'skip' | 'cancelled'; message?: string }

export const LIST = 'src/tests/currency-known-failures.json';

/** The report `scripts/currency-reporter.mjs` writes: one JSON line per leaf test. */
export function parseReport(text: string): Result[] {
  return text.split('\n').filter(l => l.trim().startsWith('{')).map(l => JSON.parse(l) as Result);
}

const keyOf = (r: { file: string; test: string }) => `${r.file} :: ${r.test}`;

export function check(results: Result[], known: KnownFailure[], currency: string) {
  const listed = new Set(known.filter(k => k.currency === currency).map(keyOf));
  const failures = results.filter(r => r.status === 'fail');
  const unexpected = failures.filter(r => !listed.has(keyOf(r)));
  const nowPassing = results.filter(r => r.status === 'pass' && listed.has(keyOf(r)));
  return { failures, unexpected, nowPassing };
}

export function update(results: Result[], known: KnownFailure[], currency: string, addNew: boolean): KnownFailure[] {
  const ran = new Set(results.filter(r => r.status === 'pass' || r.status === 'fail').map(keyOf));
  const failing = new Map(results.filter(r => r.status === 'fail').map(r => [keyOf(r), r]));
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
  if (results.length === 0) {
    console.error(`${reportPath} has no test results.`);
    process.exit(1);
  }
  const { failures, unexpected, nowPassing } = check(results, known, currency);
  const ran = results.filter(r => r.status === 'pass' || r.status === 'fail').length;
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
  if (unexpected.length || nowPassing.length) process.exit(1);
  console.log('✔ no new currency failures, and the known list is current.');
}
