#!/usr/bin/env node
/**
 * Browser shards balanced by measured time (owner, 9 Dec: "do it all as the best").
 *
 * `--shard=N/5` splits the browser suite into five groups with the same NUMBER of tests, but the tests are
 * not the same length: on 9 Dec (run 48359703815) the five shards held 36.8, 26.7, 23.7, 28.9 and 18.6
 * minutes of test work, so shard 1 took 10.5 minutes while shard 5 took 5.1, and the run waited for the
 * slowest. This script gives each shard a list of spec files instead, chosen so that the measured work is
 * as even as possible (longest file first, onto the shard with the least work so far).
 *
 * - The files to split are exactly the ones Playwright itself lists for the chromium project
 *   (`playwright test --list --project=chromium --reporter=json`), so a spec cannot be left out: every listed
 *   file goes to exactly one shard.
 * - Each file's weight is its measured time from `e2e/shard-timings.json` (milliseconds of test work, all
 *   tests and retries). A file with no measurement (a new spec) weighs the median, so it lands somewhere
 *   sensible; refresh the timings now and then with `--update-timings` (below).
 * - The answer is one anchored path pattern per line (`e2e/a\.spec\.ts$`): Playwright reads its file
 *   arguments as regular expressions, and a bare `e2e/a.spec.ts` would also pick `e2e/a.spec.tsx` or a
 *   longer name ending the same way.
 *
 *   node scripts/e2e-shard-plan.mjs --list list.json --shard 2 --of 5         # patterns for shard 2
 *   node scripts/e2e-shard-plan.mjs --update-timings results-1.json results-2.json ...   # rewrite the timings
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const TIMINGS_PATH = 'e2e/shard-timings.json';
const byCodeUnit = (a, b) => (a < b ? -1 : Number(a > b));

/** Spec files (repo-relative, `e2e/...`) in a Playwright JSON report or `--list` output, chromium project only. */
export function filesInReport(report, testDir = 'e2e') {
  const files = new Set();
  const walk = (suite, file) => {
    const here = suite.file || file;
    for (const child of suite.suites || []) walk(child, here);
    for (const spec of suite.specs || []) {
      if ((spec.tests || []).some(t => !t.projectName || t.projectName === 'chromium')) files.add(`${testDir}/${spec.file || here}`);
    }
  };
  for (const suite of report.suites || []) walk(suite, suite.file);
  return [...files].sort(byCodeUnit);
}

/** Milliseconds of chromium test work per spec file in one or more Playwright JSON reports (retries included). */
export function durationsInReports(reports, testDir = 'e2e') {
  const out = {};
  for (const report of reports) {
    const walk = (suite, file) => {
      const here = suite.file || file;
      for (const child of suite.suites || []) walk(child, here);
      for (const spec of suite.specs || []) for (const t of spec.tests || []) {
        if (t.projectName && t.projectName !== 'chromium') continue;
        const key = `${testDir}/${spec.file || here}`;
        out[key] = (out[key] || 0) + (t.results || []).reduce((sum, r) => sum + (r.duration || 0), 0);
      }
    };
    for (const suite of report.suites || []) walk(suite, suite.file);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v)]).sort(([a], [b]) => byCodeUnit(a, b)));
}

const median = values => {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Split `files` into `count` groups of nearly equal measured work. Deterministic: ties break by name, so
 * every shard of the same run computes the same plan on its own.
 */
export function planShards(files, timings, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`shard count must be a positive whole number, not ${count}`);
  const unique = [...new Set(files)].sort(byCodeUnit);
  const known = unique.map(f => timings[f]).filter(v => Number.isFinite(v) && v > 0);
  const fallback = median(known.length ? known : Object.values(timings).filter(v => Number.isFinite(v) && v > 0));
  const weight = f => (Number.isFinite(timings[f]) && timings[f] > 0 ? timings[f] : fallback);
  const order = unique.map(f => [f, weight(f)]).sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]));
  const shards = Array.from({ length: count }, () => ({ files: [], work: 0 }));
  for (const [file, w] of order) {
    let target = shards[0];
    for (const s of shards) if (s.work < target.work) target = s;
    target.files.push(file);
    target.work += w;
  }
  for (const s of shards) s.files.sort(byCodeUnit);
  return shards;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An anchored pattern Playwright matches against the file's full path: this file and no other. */
export const filePattern = file => `${file.split('/').map(escape).join('[\\\\/]')}$`;

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--update-timings') {
    const reports = argv.slice(1).map(p => JSON.parse(readFileSync(p, 'utf8')));
    if (!reports.length) throw new Error('name one or more Playwright JSON reports');
    const timings = durationsInReports(reports);
    writeFileSync(TIMINGS_PATH, JSON.stringify(timings, null, 1) + '\n');
    console.error(`${Object.keys(timings).length} spec files written to ${TIMINGS_PATH}`);
  } else {
    const list = arg(argv, '--list');
    const shard = Number(arg(argv, '--shard'));
    const of = Number(arg(argv, '--of'));
    if (!list || !Number.isInteger(shard) || shard < 1 || shard > of) throw new Error('usage: --list list.json --shard N --of M');
    const files = filesInReport(JSON.parse(readFileSync(list, 'utf8')));
    if (!files.length) throw new Error(`${list} lists no chromium spec files`);
    const timings = JSON.parse(readFileSync(TIMINGS_PATH, 'utf8'));
    const shards = planShards(files, timings, of);
    shards.forEach((s, i) => console.error(`shard ${i + 1}/${of}: ${s.files.length} files, ${(s.work / 60000).toFixed(1)} min of measured work`));
    const mine = shards[shard - 1].files;
    if (!mine.length) throw new Error(`shard ${shard}/${of} got no files: fewer spec files than shards`);
    process.stdout.write(mine.map(filePattern).join('\n') + '\n');
  }
}
