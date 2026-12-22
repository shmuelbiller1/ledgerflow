/**
 * F-32 — compare the browser suite's runs and name the tests that differ.
 *
 *   npm run test:flaky                 # runs the e2e suite three times, then compares
 *   npm run test:flaky -- --runs 5
 *   npm run test:flaky -- --compare a.json b.json c.json   # compare reports already made
 *   npm run test:flaky -- --compare-dir dir --runs 3 --shards 5   # shard reports of the nightly jobs
 *
 * Exit code: 0 when nothing is flaky or broken, 1 otherwise, so a nightly job fails and a
 * person looks. A failure is never re-run until it passes: every run is kept and compared.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareRuns, flakyReportText, fromPlaywrightJson, runsFromShards, type RunResult } from '../src/lib/flakyReport';

const args = process.argv.slice(2);
const value = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const compareIndex = args.indexOf('--compare');
const explicit = compareIndex >= 0 ? args.slice(compareIndex + 1) : [];

const readReport = (file: string): RunResult[] => fromPlaywrightJson(JSON.parse(fs.readFileSync(file, 'utf8')));

let runs: RunResult[][] = [];
const shardDir = value('--compare-dir');
if (shardDir) {
  const files = fs.readdirSync(shardDir).filter(name => name.endsWith('.json'))
    .map(name => ({ name, report: JSON.parse(fs.readFileSync(path.join(shardDir, name), 'utf8')) as unknown }));
  runs = runsFromShards(files, Number(value('--runs') || 3), Number(value('--shards') || 5));
} else if (explicit.length > 0) {
  runs = explicit.map(readReport);
} else {
  const count = Number(value('--runs') || 3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-flaky-'));
  for (let run = 1; run <= count; run += 1) {
    const file = path.join(dir, `run-${run}.json`);
    console.log(`Run ${run} of ${count} → ${file}`);
    try {
      // Run the installed Playwright binary from node_modules: `npx` may fetch and run a different
      // package version, which is both an unexpected download and a different reporter.
      const playwrightBin = path.join(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'playwright.cmd' : 'playwright');
      execFileSync(playwrightBin, ['test', '--project=chromium', '--reporter=json'], {
        stdio: ['ignore', 'ignore', 'inherit'],
        env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: file },
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      // A red run is expected to exit non-zero; the report file is what matters.
    }
    if (!fs.existsSync(file)) {
      console.error(`Run ${run} wrote no report (${file}); stopping rather than guessing.`);
      process.exit(1);
    }
    runs.push(readReport(file));
  }
}

const report = compareRuns(runs);
process.stdout.write(flakyReportText(report));
process.exit(report.clean ? 0 : 1);
