/**
 * FLO-Q Phase 6: the regression suite's files.
 *
 *   npm run eval:regression                 # check every approved case has a suite file that round-trips
 *   npm run eval:regression -- --write      # regenerate the files from seededRegressionCases()
 *   npm run eval:regression -- --gate a.ts,src/b.ts   # exit 1 when these edits require the suite
 *
 * The cases themselves live in src/lib/floQuality/regression.ts (so the app, the tests and this script
 * share one definition). This file only reads and writes them. A case carries fictional data only:
 * `assertFictionalCase` runs before a file can be written.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFictionalCase, parseCaseYaml, regressionRequiredFor, renderCaseYaml, seededRegressionCases,
} from '../../../src/lib/floQuality/regression';

const DIR = path.join('scripts', 'eval', 'regression');

function write(): void {
  fs.mkdirSync(DIR, { recursive: true });
  const cases = seededRegressionCases();
  for (const case_ of cases) {
    assertFictionalCase(case_);
    fs.writeFileSync(path.join(DIR, `${case_.id}.yaml`), renderCaseYaml(case_));
  }
  console.log(`wrote ${cases.length} approved cases to ${DIR}/`);
}

function check(): void {
  const cases = seededRegressionCases();
  const missing: string[] = [];
  for (const case_ of cases) {
    const file = path.join(DIR, `${case_.id}.yaml`);
    if (!fs.existsSync(file)) { missing.push(`${file} (missing)`); continue; }
    const parsed = parseCaseYaml(fs.readFileSync(file, 'utf8'));
    if (parsed.status !== 'approved') missing.push(`${file} (not approved)`);
    if (JSON.stringify(parsed.expected) !== JSON.stringify(case_.expected)) missing.push(`${file} (expected values drifted)`);
    if (parsed.question !== case_.question) missing.push(`${file} (question drifted)`);
    // The fixture is part of what the case means: an expectation of "64 days" over a fixture whose `today`
    // moved no longer describes it. Compare every seeded field, not only the two above.
    if (JSON.stringify(parsed.fixture) !== JSON.stringify(case_.fixture)) missing.push(`${file} (fixture drifted)`);
    if (parsed.title !== case_.title) missing.push(`${file} (title drifted)`);
    if (parsed.severity !== case_.severity) missing.push(`${file} (severity drifted)`);
    if ((parsed.signal ?? null) !== (case_.signal ?? null)) missing.push(`${file} (signal drifted)`);
    if (JSON.stringify(parsed.createdFrom) !== JSON.stringify(case_.createdFrom)) missing.push(`${file} (origin drifted)`);
  }
  if (missing.length) {
    console.error('Flo regression suite is out of date:\n' + missing.map(line => `  - ${line}`).join('\n'));
    console.error('Run `npm run eval:regression:write` and review the diff.');
    process.exitCode = 1;
    return;
  }
  console.log(`${cases.length} approved cases, their suite files match.`);
}

function gate(files: readonly string[]): void {
  const decision = regressionRequiredFor(files);
  if (!decision.required) { console.log('No prompt, model, routing, tool, report, verifier or proposal change: suite not required.'); return; }
  console.log(`Regression suite required: ${decision.reasons.join(', ')}. Run it before opening the change.`);
  process.exitCode = 1;
}

const args = process.argv.slice(2);
const changedArgument = (): string[] => {
  // Both forms the usage line offers: `--gate a.ts,src/b.ts` and `--gate --changed=a.ts,src/b.ts`.
  const inline = args.find(arg => arg.startsWith('--changed='))?.slice('--changed='.length);
  if (inline) return inline.split(',').filter(Boolean);
  const at = args.indexOf('--gate');
  const following = at >= 0 ? args.slice(at + 1).filter(arg => !arg.startsWith('--')) : [];
  return following.flatMap(arg => arg.split(',')).filter(Boolean);
};
if (args.includes('--write')) write();
else if (args.includes('--gate')) {
  const files = changedArgument();
  // An empty list is not a pass: it means the caller passed no files, not that no change needs the suite.
  if (!files.length) {
    console.error('Pass the changed files after --gate, e.g. `npm run eval:regression -- --gate src/lib/floQuality/metrics.ts`.');
    process.exitCode = 2;
  } else gate(files);
} else check();
