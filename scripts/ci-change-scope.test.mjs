import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  classifyChangedPaths, applyTier, isDocsOnlyChangedPaths, planJobs, formatPlan, isBrowserSpecPath, isDocumentationPath, BUNDLE_INVARIANT_TESTS,
} from './ci-change-scope.mjs';

const M = path => ({ status:'M', path });
const D = path => ({ status:'D', path });
const A = path => ({ status:'A', path });
// [files, browser_mode, docs_only, targeted_specs, build_mode]
const cases = [
  [[M('README.md')], 'skip', true, [], 'skip'],
  [[M('docs/guide.md'), M('docs/flow.svg')], 'skip', true, [], 'skip'],
  [[M('audit/notes.md')], 'skip', true, [], 'skip'],
  // Generated documentation artifacts are documentation: both trees are excluded from the
  // deployment (.vercelignore `/docs/`, `/audit/`), so they cannot reach a bundle or a browser.
  [[M('docs/CODE_ATLAS.jsonl')], 'skip', true, [], 'skip'],
  [[M('docs/eval/rule-pack-snapshots/2026-11-15.json')], 'skip', true, [], 'skip'],
  [[M('docs/verification/images/d85/before-dashboard-1280-light.png')], 'skip', true, [], 'skip'],
  [[M('audit/COMPLETE_FILE_INVENTORY.csv')], 'skip', true, [], 'skip'],
  // Code-like files inside the documentation trees are linted, so they still run every code job.
  [[M('docs/archive/audit/agent7-probes/y35-fuzz.ts')], 'full', false, [], 'full'],
  [[M('audit/agent11/probes/j2-qbo-wizard-csv.ts')], 'full', false, [], 'full'],
  [[M('src/tests/posting.test.ts')], 'skip', false, [], 'skip'],
  // The three tests that assert on dist/ only make those assertions in the build job.
  [[M('src/tests/stage6-footprint-optimization.test.ts')], 'skip', false, [], 'full'],
  [[M('src/tests/pwa-bundle-optimization.test.ts')], 'skip', false, [], 'full'],
  [[M('src/tests/server-bundle-boundary.test.ts')], 'skip', false, [], 'full'],
  [[M('src/tests/report.test.tsx'), M('docs/guide.md')], 'skip', false, [], 'skip'],
  [[M('src/lib/compute.test.ts')], 'skip', false, [], 'skip'],
  [[M('src/server/utils/access.test.ts')], 'skip', false, [], 'skip'],
  [[M('e2e/reports.spec.ts')], 'targeted', false, ['e2e/reports.spec.ts'], 'skip'],
  [[A('e2e/new.spec.ts'), M('e2e/ledger.spec.ts')], 'targeted', false, ['e2e/new.spec.ts','e2e/ledger.spec.ts'], 'skip'],
  // A spec in a subdirectory is still a spec (the pattern must keep the directory separator).
  [[M('e2e/journeys/w10-backup-restore.spec.ts')], 'targeted', false, ['e2e/journeys/w10-backup-restore.spec.ts'], 'skip'],
  [[A('e2e/journeys/w14-access.spec.ts'), M('e2e/journeys/w1-gold.spec.ts')], 'targeted', false,
    ['e2e/journeys/w14-access.spec.ts','e2e/journeys/w1-gold.spec.ts'], 'skip'],
  [[M('e2e/support/nested/helper.ts')], 'full', false, [], 'full'],
  [[D('e2e/old.spec.ts')], 'skip', false, [], 'skip'],
  [[D('e2e/old.spec.ts'), M('e2e/new.spec.ts')], 'targeted', false, ['e2e/new.spec.ts'], 'skip'],
  // A screenshot baseline is verified by the browser suite, not by the bundle build.
  [[M('e2e/__screenshots__/dashboard-1280-light-chromium-linux.png')], 'full', false, [], 'skip'],
  [[D('src/old.ts'), A('docs/old.md')], 'full', false, [], 'full'],
  [[D('e2e/old.spec.ts'), A('docs/old.md')], 'skip', false, [], 'skip'],
  [[M('src/App.tsx')], 'full', false, [], 'full'],
  [[M('src/App.tsx'), M('docs/guide.md')], 'full', false, [], 'full'],
  [[D('src/lib/postingCheck.ts')], 'full', false, [], 'full'],
  [[M('src/server/routes/invoiceRoutes.ts')], 'full', false, [], 'full'],
  [[M('docs/test-fixture.ts')], 'full', false, [], 'full'],
  [[M('e2e/setup.ts')], 'full', false, [], 'full'],
  [[M('e2e/reports.spec.ts'), M('playwright.config.ts')], 'full', false, [], 'full'],
  [[M('e2e/reports.spec.ts'), M('src/lib/reportMath.ts')], 'full', false, [], 'full'],
  [[M('.github/workflows/ci.yml')], 'full', false, [], 'full'],
  [[M('scripts/ci-change-scope.mjs')], 'full', false, [], 'full'],
  [[M('package-lock.json')], 'full', false, [], 'full'],
  [[A('supabase/migrations/123.sql')], 'full', false, [], 'full'],
  [[{status:'R100',path:'docs/hidden.md'}], 'full', false, [], 'full'],
  [[], 'full', false, [], 'full'],
];
for (const [files, mode, docs, specs, build] of cases) {
  test('classifies ' + (files.map(f=>f.path).join(', ') || 'no paths'), () => {
    const result = classifyChangedPaths(files);
    const { docs_only, browser_mode, targeted_specs, build_mode, tier } = result;
    assert.deepEqual({ docs_only, browser_mode, targeted_specs, build_mode }, { docs_only: docs, browser_mode: mode, targeted_specs: specs, build_mode: build });
    assert.equal(tier, 'full', 'without CI_TIER every change runs the full tier');
    assert.equal(isDocsOnlyChangedPaths(files), docs);
  });
}
test('CLI parses NUL-delimited Git change-status records', () => {
  const cli = new URL('./ci-change-scope.mjs', import.meta.url);
  for (const [files, mode, docs, specs, build] of cases) {
    const input = files.map(f => f.status + '\0' + f.path + '\0').join('');
    const run = spawnSync(process.execPath, [cli.pathname], { input, encoding:'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, 'docs_only=' + docs + '\n' +
      'browser_mode=' + mode + '\n' + 'targeted_specs=' + JSON.stringify(specs) + '\n' +
      'build_mode=' + build + '\n' + 'tier=full\n');
  }
});

test('old generated command folders are closed after the move to src/generated', () => {
  const cli = new URL('./ci-change-scope.mjs', import.meta.url);
  const oldPath = 'src/lib/commandSchemas.generated/createCustomer.ts';
  const newPath = 'src/generated/commands/schemas/createCustomer.ts';
  const rejected = spawnSync(process.execPath, [cli.pathname], { input: `A\0${oldPath}\0`, encoding: 'utf8' });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Old folders are closed/);
  assert.match(rejected.stderr, /src\/lib\/commandSchemas\.generated\/createCustomer\.ts/);
  const accepted = spawnSync(process.execPath, [cli.pathname], { input: `A\0${newPath}\0`, encoding: 'utf8' });
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('the classifier imports nothing, because the changes job does not install dependencies', () => {
  // `changes` is the only job with no `npm ci` before it: it decides what the other jobs are, so it
  // cannot depend on anything they install. A single `import ts from 'typescript'` here fails every
  // pull request in the repository with ERR_MODULE_NOT_FOUND.
  const source = readFileSync(new URL('./ci-change-scope.mjs', import.meta.url), 'utf8');
  const specifiers = [...source.matchAll(/^import\s[^\n]*?from\s+'([^']+)'/gm)].map(match => match[1]);
  assert.ok(specifiers.length > 0, 'found the imports');
  for (const specifier of specifiers) {
    assert.match(specifier, /^node:/, `${specifier} is not a Node built-in`);
  }
});

test('the documented job plan is the job list of the workflow', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const jobs = new Set([...workflow.matchAll(/^ {2}([a-z0-9_]+):$/gm)].map(match => match[1]));
  for (const step of planJobs(classifyChangedPaths([M('src/App.tsx')]))) {
    for (const job of step.jobs) assert.ok(jobs.has(job), `plan names ${job}, which is not a job in ci.yml`);
  }
});

test('the plan answers "what runs for this change" without reading the YAML', () => {
  const runs = files => new Set(planJobs(classifyChangedPaths(files))
    .filter(step => step.runs).flatMap(step => step.jobs));
  const docs = runs([M('docs/PLAN.md')]);
  assert.deepEqual([...docs].sort(), ['changes', 'docs_checks', 'e2e', 'flo_gate']);
  const unitOnly = runs([M('src/tests/posting.test.ts')]);
  assert.deepEqual([...unitOnly].sort(), ['changes', 'currencies', 'e2e', 'flo_gate', 'unit', 'unit_gate', 'validate']);
  const specOnly = runs([M('e2e/reports.spec.ts')]);
  assert.deepEqual([...specOnly].sort(), ['changes', 'currencies', 'e2e', 'e2e_targeted', 'flo_gate', 'unit', 'unit_gate', 'validate']);
  const source = runs([M('src/App.tsx')]);
  for (const job of ['build', 'e2e_shards', 'unit', 'currencies', 'validate']) assert.ok(source.has(job), job);
  const text = formatPlan(classifyChangedPaths([M('src/App.tsx')]));
  assert.match(text, /^RUN {2}build: /m);
  assert.match(text, /^skip docs_checks: /m);
});

test('a spec-only change keeps the unit suite, because a unit test reads every spec', () => {
  // src/tests/browser-wait-guard.test.ts walks e2e/*.spec.ts, so "only specs changed" is not a
  // reason to skip the unit suite. Only the production build is skipped.
  const runs = new Set(planJobs(classifyChangedPaths([M('e2e/reports.spec.ts')]))
    .filter(step => step.runs).flatMap(step => step.jobs));
  assert.ok(runs.has('unit'), 'the unit suite must run for a spec change');
  assert.ok(!runs.has('build'), 'a spec is not a bundle input');
});

test('a nested spec is a spec, and a non-spec path under e2e/ classifies in linear time', () => {
  assert.equal(isBrowserSpecPath('e2e/journeys/w10-backup-restore.spec.ts'), true);
  assert.equal(isBrowserSpecPath('e2e/a/b/c/d.spec.tsx'), true);
  assert.equal(isBrowserSpecPath('e2e/journey-a11y-baseline.json'), false);

  // The regression this pins: `(?:[^/]+)*[^/]+` backtracks exponentially. On the branch that
  // introduced it, `e2e/journey-a11y-baseline.json` took 1.8 s and a 28-character name 61 s, inside
  // the `changes` job every other job waits on (CodeQL, Sonar S5852, Codex and Gitar all reported it).
  const pathological = 'e2e/' + 'a'.repeat(64) + '.json';
  const started = process.hrtime.bigint();
  assert.equal(isBrowserSpecPath(pathological), false);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 250, `a 64-character non-spec path took ${elapsedMs.toFixed(1)} ms to reject`);
});

test('only the three test:bundle tests make a unit-test change run the build', () => {
  assert.deepEqual([...BUNDLE_INVARIANT_TESTS].sort(), [
    'src/tests/pwa-bundle-optimization.test.ts',
    'src/tests/server-bundle-boundary.test.ts',
    'src/tests/stage6-footprint-optimization.test.ts',
  ]);
  assert.equal(classifyChangedPaths([M('src/tests/document-totals.test.tsx')]).build_mode, 'skip');
  for (const file of BUNDLE_INVARIANT_TESTS) {
    assert.equal(classifyChangedPaths([M(file)]).build_mode, 'full', file);
    assert.equal(classifyChangedPaths([M('docs/PLAN.md'), M(file)]).build_mode, 'full', file);
  }
});

// 3 Dec: a push to main that changes only documentation starts no CI, CodeQL or API fuzzing run
// (they held runners the open pull requests waited for, and cancelled the code merge's main run);
// docs-main.yml runs the tests that read a doc for it. The filters must name exactly the files the
// classifier calls documentation, or a code push could slip past CI.
const pushFilter = (file, key) => {
  const text = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8');
  const push = text.match(/^on:\n  push:\n([\s\S]*?)^  [a-z_]+:/m)?.[1] ?? '';
  const list = push.match(new RegExp(`^    ${key}:\\n((?:      - '[^']+'\\n)+)`, 'm'))?.[1] ?? '';
  return [...list.matchAll(/- '([^']+)'/g)].map(m => m[1]);
};
// GitHub's filter globs as used here: `**` matches across folders, anything else is literal.
const globMatches = (glob, path) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*')}$`).test(path);

test('docs-only pushes to main skip CI, CodeQL and API fuzzing, and run the doc tests instead', () => {
  const ignored = pushFilter('ci.yml', 'paths-ignore');
  assert.ok(ignored.length > 10, 'ci.yml push has a paths-ignore list');
  assert.deepEqual(pushFilter('codeql.yml', 'paths-ignore'), ignored);
  assert.deepEqual(pushFilter('api-fuzz.yml', 'paths-ignore'), ignored);
  assert.deepEqual(pushFilter('docs-main.yml', 'paths'), ignored);
  // the secret scan still runs on every push to main, docs included
  assert.deepEqual(pushFilter('security-sbom.yml', 'paths-ignore'), []);
  const samples = [
    'README.md', 'docs/FOR_YOU.md', 'src/notes/x.md', 'docs/security/authz-inventory.json', 'docs/eval/a/b.csv',
    'audit/x.log', 'docs/img/a.png', 'audit/probe.mjs', 'docs/tools/fix.ts', 'docs/run.sh', 'src/App.tsx',
    'package.json', '.github/workflows/ci.yml', 'supabase/migrations/x.sql', 'e2e/a.spec.ts', 'docsx/a.json',
    'src/docs/a.json', 'audit/sub/report.pdf', 'docs/a.yaml', 'scripts/a.mjs',
  ];
  for (const path of samples) {
    assert.equal(ignored.some(g => globMatches(g, path)), isDocumentationPath(path), path);
  }
});

test('a draft pull request runs the draft tier: no yen or full browser runs', () => {
  const runs = (files, tier) => new Set(planJobs(applyTier(classifyChangedPaths(files), tier))
    .filter(step => step.runs).flatMap(step => step.jobs));
  const source = runs([M('src/App.tsx')], 'draft');
  for (const job of ['validate', 'unit', 'unit_gate', 'build', 'e2e']) assert.ok(source.has(job), job);
  for (const job of ['currencies', 'e2e_shards', 'e2e_targeted', 'security_cross_engine']) assert.ok(!source.has(job), job);
  // a draft that changes code and a spec still runs that spec
  const withSpec = applyTier(classifyChangedPaths([M('src/App.tsx'), M('e2e/reports.spec.ts'), D('e2e/old.spec.ts')]), 'draft');
  assert.equal(withSpec.tier, 'draft');
  assert.equal(withSpec.browser_mode, 'targeted');
  assert.deepEqual(withSpec.targeted_specs, ['e2e/reports.spec.ts']);
  assert.ok(runs([M('src/App.tsx'), M('e2e/cross-engine-security.spec.ts')], 'draft').has('security_cross_engine'));
  // docs stay docs, and the build decision does not change
  assert.deepEqual([...runs([M('docs/PLAN.md')], 'draft')].sort(), ['changes', 'docs_checks', 'e2e', 'flo_gate']);
  assert.equal(applyTier(classifyChangedPaths([M('src/App.tsx')]), 'draft').build_mode, 'full');
  // anything but "draft" or "merge" is the full tier, and an unreadable diff stays full
  assert.equal(applyTier(classifyChangedPaths([M('src/App.tsx')]), 'nonsense').browser_mode, 'full');
  assert.equal(applyTier(classifyChangedPaths([M('src/App.tsx')]), 'quick').tier, 'full', 'a push quick tier is not a draft');
  assert.ok(runs([M('src/App.tsx')], undefined).has('currencies'));
});

test('a push to main keeps the full unit suite and coverage gate: draft conditions use tier=draft only', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = name => ci.split(new RegExp(`^  ${name}:$`, 'm'))[1].split(/^ {2}[a-z_]+:$/m)[0];
  const push = ci.slice(ci.indexOf('if [ "$EVENT" = push ]; then'), ci.indexOf('if [ "$EVENT" != pull_request ]; then'));
  assert.ok(push.includes(String.raw`tier=quick`), 'a push to main still sets tier=quick');
  // no draft-only condition checks quick: the push shares that word with no draft job
  assert.doesNotMatch(ci, /outputs\.tier\s*[!=]=\s*'quick'/);
  assert.doesNotMatch(ci, /\[\s*"\$TIER"\s*=\s*quick\s*\]/);
  const unit = job('unit');
  assert.match(unit, /name: Unit tests \$\{\{ needs\.changes\.outputs\.tier == 'draft'/);
  assert.match(unit, /\[ "\$TIER" = draft \] && \[ "\$DRAFT_UNIT_SELECTION" = some \]/);
  const gate = job('unit_gate');
  assert.match(gate, /elif \[ "\$TIER" = draft \]; then/);
  assert.match(gate, /name: Accounting & Security Test Suites \$\{\{ needs\.changes\.outputs\.tier == 'draft' && '\(draft, changed area only\)' \|\| '\(coverage gate\)' \}\}/);
  assert.match(gate, /tier != 'draft' && needs\.reuse\.outputs\.reuse_run == ''/);
  assert.match(gate, /npm run coverage:gate/);
  const gateStep = gate.slice(gate.indexOf('Coverage gate (all parts merged)'), gate.indexOf('Coverage per folder (summary)'));
  assert.match(gateStep, /needs\.changes\.outputs\.tier != 'draft'/);
  // the push plan (tier=quick, no browsers): full unit suite and gate, no time zones, currencies or browsers
  const plan = new Set(planJobs({ ...classifyChangedPaths([M('src/App.tsx')]), tier: 'quick', browser_mode: 'skip' })
    .filter(step => step.runs).flatMap(step => step.jobs));
  for (const name of ['validate', 'unit', 'unit_gate', 'build']) assert.ok(plan.has(name), name);
  for (const name of ['currencies', 'e2e_shards', 'e2e_targeted', 'security_cross_engine']) assert.ok(!plan.has(name), name);
});

test('a push that only merged main keeps everything but the five browser shards', () => {
  const runs = (files, tier) => new Set(planJobs(applyTier(classifyChangedPaths(files), tier))
    .filter(step => step.runs).flatMap(step => step.jobs));
  const merged = runs([M('src/App.tsx')], 'merge');
  for (const job of ['validate', 'unit', 'unit_gate', 'build', 'currencies', 'e2e']) assert.ok(merged.has(job), job);
  for (const job of ['e2e_shards', 'e2e_targeted', 'security_cross_engine']) assert.ok(!merged.has(job), job);
  const withSpec = applyTier(classifyChangedPaths([M('src/App.tsx'), M('e2e/reports.spec.ts')]), 'merge');
  assert.equal(withSpec.tier, 'full');
  assert.equal(withSpec.browser_mode, 'targeted');
  assert.deepEqual(withSpec.targeted_specs, ['e2e/reports.spec.ts']);
  // a docs-only or spec-only change is decided as before
  assert.deepEqual(applyTier(classifyChangedPaths([M('docs/PLAN.md')]), 'merge').docs_only, true);
});

test('the workflow names a merge of main only when it is safe, and falls back to the full tier', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const step = workflow.slice(workflow.indexOf('      - id: mergeonly'), workflow.indexOf('      - id: diff'));
  assert.match(step, /if: \$\{\{ github\.event_name == 'pull_request' && github\.event\.action == 'synchronize' && !github\.event\.pull_request\.draft \}\}/);
  assert.match(step, /continue-on-error: true/);
  // a two-parent merge whose first parent is the previous head and whose other parent is in main
  assert.match(step, /\[ "\$P1" != "\$BEFORE" \]/);
  assert.match(step, /git rev-parse --verify -q "\$HEAD\^3"/);
  assert.match(step, /git merge-base --is-ancestor "\$P2" "\$BASE"/);
  // that touched only files main changed
  assert.match(step, /\[ -z "\$EXTRA" \] \|\| \{/);
  // and whose previous head passed all five browser shards in its newest finished run
  assert.match(step, /head_sha=\$BEFORE&event=pull_request&status=completed/);
  assert.match(step, /\[ "\$SHARDS" = 5 \] \|\|/);
  // the only way to the merge tier is the last line
  assert.equal((step.match(/tier=merge/g) || []).length, 1);
  assert.match(workflow, /^  changes:\n(?:.*\n)*? {4}permissions:\n {6}contents: read\n {6}actions: read$/m);
});

test('the CLI refuses a new source file in an old folder', () => {
  const cli = new URL('./ci-change-scope.mjs', import.meta.url);
  const run = spawnSync(process.execPath, [cli.pathname], { input: 'A\0src/lib/new.ts\0', encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Old folders are closed/);
});

test('the CLI reads CI_TIER for the draft tier', () => {
  const cli = new URL('./ci-change-scope.mjs', import.meta.url);
  const run = spawnSync(process.execPath, [cli.pathname], { input: 'M\0src/App.tsx\0M\0e2e/a.spec.ts\0', encoding: 'utf8', env: { ...process.env, CI_TIER: 'draft' } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'docs_only=false\nbrowser_mode=targeted\ntargeted_specs=["e2e/a.spec.ts"]\nbuild_mode=full\ntier=draft\n');
});

test('the workflow wires the tier: drafts are draft tier, and marking ready starts the full run', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /pull_request:\n(?:\s+#.*\n)*\s+types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(workflow, /CI_TIER: \$\{\{ github\.event\.pull_request\.draft && 'draft' \|\| \(steps\.mergeonly\.outputs\.tier == 'merge' && 'merge'\) \|\| 'full' \}\}/);
  for (const job of ['currencies']) {
    const block = workflow.split(new RegExp(`^  ${job}:$`, 'm'))[1].split(/^ {2}[a-z_]+:$/m)[0];
    assert.match(block, /needs\.changes\.outputs\.tier == 'full'/, `${job} waits for the full tier`);
  }
});

test('marking a draft ready does not repeat what passed on the same commit', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = name => workflow.split(new RegExp(`^  ${name}:$`, 'm'))[1].split(/^ {2}[a-z_]+:$/m)[0];
  const reuse = job('reuse');
  // only on ready_for_review: a push is a new commit
  assert.match(reuse, /if: \$\{\{ github\.event_name == 'pull_request' && github\.event\.action == 'ready_for_review' && needs\.changes\.outputs\.docs_only != 'true' \}\}/);
  // the draft's run of this exact head commit is not cancelled by marking ready (a group of its own)...
  assert.match(workflow, /group: ci-.*\$\{\{ github\.event\.pull_request\.draft && '-draft' \|\| '' \}\}/);
  // ...so this job waits for it, then takes the jobs that passed in it even if something else there failed
  assert.match(reuse, /head_sha=\$HEAD&event=pull_request&per_page=10/);
  assert.doesNotMatch(reuse, /status=success/);
  assert.match(reuse, /select\(\.id != \$SELF\)/);
  assert.match(reuse, /\[ "\$STATUS" = completed \] && break/);
  assert.match(reuse, /\[ "\$PASSED" = 5 \] && \{ \[ "\$BUILD" = success \]/);
  assert.match(reuse, /reuse_validate_build_run=\$RUN/);
  assert.match(reuse, /continue-on-error: true/);
  assert.match(reuse, /permissions:\n {6}actions: read/);
  // what it stands in for; the runs the draft skipped do not wait for it
  for (const name of ['validate', 'unit', 'build']) {
    assert.match(job(name), /^    needs: \[changes, reuse\]$/m, name);
    assert.match(job(name), /^    if: .*needs\.reuse\.outputs\.reuse_run == ''/m, name);
  }
  // A quick-tier draft can still save validate and build; the ready unit shards always run in full.
  for (const name of ['validate', 'build']) assert.match(job(name), /needs\.reuse\.outputs\.reuse_validate_build_run == ''/, name);
  assert.doesNotMatch(job('unit'), /reuse_validate_build_run/);
  for (const name of ['currencies', 'e2e_shards', 'security_cross_engine']) {
    assert.doesNotMatch(job(name), /reuse/, name);
    assert.match(job(name), /^    needs: changes$/m, name);
  }
  assert.match(job('unit_gate'), /if \[ -n "\$REUSE_RUN" \]; then/);
  assert.doesNotMatch(workflow, /needs\.changes\.outputs\.reuse_run/);
});

test('a push to main runs the quick set; the full tier runs nightly and by hand, and a nightly failure opens an issue', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  // the push branch comes before the "everything" branch for schedule and workflow_dispatch
  const push = ci.indexOf(`if [ "$EVENT" = push ]; then`);
  const other = ci.indexOf(`if [ "$EVENT" != pull_request ]; then`);
  assert.ok(push > 0 && other > push, 'the push case is decided first');
  assert.ok(ci.includes(String.raw`printf 'docs_only=false\nbrowser_mode=skip\ntargeted_specs=[]\nbuild_mode=full\ntier=quick\n'`), 'push: quick, no browsers, build runs');
  assert.ok(ci.slice(other).includes(String.raw`printf 'docs_only=false\nbrowser_mode=full\ntargeted_specs=[]\nbuild_mode=full\ntier=full\n'`), 'nightly and by hand: everything');
  assert.match(ci, /\n  schedule:\n(?:\s+#.*\n)*\s+- cron: '17 2 \* \* \*'/);
  // a push to main must not cancel the nightly (or by-hand) full run
  assert.match(ci, /group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\$\{\{ \(github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'\) && '-full' \|\| '' \}\}/);
  const report = ci.slice(ci.indexOf('\n  nightly_report:'));
  assert.match(report, /if: \$\{\{ always\(\) && github\.event_name == 'schedule' && /);
  assert.match(report, /permissions:\n\s+issues: write\n/);
  for (const job of ['validate', 'unit', 'build', 'e2e_shards', 'e2e', 'security_cross_engine']) {
    assert.match(report, new RegExp(`needs: \\[[^\\]]*\\b${job}\\b`), `the report waits for ${job}`);
  }
  // the only job that may write anything other than the build's provenance record
  const writers = [...ci.matchAll(/^\s+(issues|contents|pull-requests|packages|actions): write$/gm)].map(m => m[1]);
  assert.deepEqual(writers, ['issues']);
});

test("the robot's refresh of OPEN.md runs what a pull request with the same files runs; anything else in it, or no answer, runs everything", () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const step = ci.slice(ci.indexOf('\n      - id: diff\n'));
  const script = step.slice(step.indexOf('run: |\n') + 7, step.indexOf('\n      # Which unit tests')).replace(/^ {10}/gm, '');
  const robot = 'refs/heads/automation/open-registry-refresh';
  const root = mkdtempSync(path.join(tmpdir(), 'registry-ci-'));
  const git = (...args) => {
    const done = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
  };
  try {
    mkdirSync(path.join(root, 'scripts'));
    copyFileSync('scripts/ci-change-scope.mjs', path.join(root, 'scripts/ci-change-scope.mjs'));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'start');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const decides = (files, { event = 'workflow_dispatch', ref = robot, main = true } = {}) => {
      git('reset', '-q', '--hard', 'refs/heads/main');
      git('checkout', '-q', '--detach');
      for (const file of files) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), 'changed\n');
      }
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', 'change');
      const output = path.join(root, '.git', 'output');
      writeFileSync(output, '');
      const env = { PATH: process.env.PATH, EVENT: event, GITHUB_REF: ref, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '/dev/null', RUNNER_TEMP: path.join(root, '.git'), CI_TIER: 'full' };
      if (!main) git('update-ref', '-d', 'refs/remotes/origin/main');
      const done = spawnSync('bash', ['-eo', 'pipefail', '-c', script], { cwd: root, env, encoding: 'utf8' });
      assert.equal(done.status, 0, done.stderr);
      return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
    };
    const all = ({ docs_only, browser_mode, build_mode, tier }) => [docs_only, browser_mode, build_mode, tier];
    const everything = ['false', 'full', 'full', 'full'];
    const list = ['docs/OPEN.md', 'docs/open-registry-github.json'];
    assert.deepEqual(all(decides(list)), ['true', 'skip', 'skip', 'full']);
    assert.deepEqual(all(decides([...list, 'src/kernel/app.ts'])), everything, 'code in that branch');
    assert.deepEqual(all(decides([])), everything, 'nothing to compare');
    assert.deepEqual(all(decides(list, { ref: 'refs/heads/main' })), everything, 'main by hand');
    assert.deepEqual(all(decides(list, { event: 'schedule' })), everything, 'nightly');
    assert.deepEqual(all(decides(list, { main: false })), everything, 'main is not there to compare with');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('yen and KWD books run every six hours on main, each in a time zone of its own, and every pull request runs on yen books and on Los Angeles time', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const books = readFileSync('.github/workflows/books-and-time-zones.yml', 'utf8');
  assert.match(books, /\n  schedule:\n\s+- cron: '47 1,7,13,19 \* \* \*'\n  workflow_dispatch:\n/);
  assert.match(books, /world:\n\s+- \{ currency: JPY, tz: America\/Los_Angeles \}\n\s+- \{ currency: KWD, tz: Pacific\/Auckland \}\n/);
  assert.match(books, /LF_TEST_CURRENCY: \$\{\{ matrix\.world\.currency \}\}\n\s+TZ: \$\{\{ matrix\.world\.tz \}\}\n/);
  assert.match(books, /npm run test:currency \|\| status=\$\?/);
  assert.match(books, /exit "\$status"/, 'a failed test fails the run');
  assert.doesNotMatch(books, /continue-on-error/);
  // only a run that passed on this very commit lets one be left out
  assert.match(books, /head_sha=\$SHA&status=success/);
  assert.match(books, /if: \$\{\{ always\(\) && github\.event_name == 'schedule' && \(contains\(needs\.\*\.result, 'failure'\)/);
  assert.match(books, /Fix this before new work/);
  const yen = ci.split(/^ {2}currencies:$/m)[1].split(/^ {2}[a-z0-9_]+:$/m)[0];
  assert.match(yen, /if: \$\{\{ github\.event_name == 'pull_request' && needs\.changes\.outputs\.docs_only != 'true' && needs\.changes\.outputs\.tier == 'full' && needs\.changes\.outputs\.unit_selection != 'none' \}\}/);
  assert.match(yen, /currency: \[JPY\]/);
  const unit = ci.split(/^ {2}unit:$/m)[1].split(/^ {2}[a-z_]+:$/m)[0];
  assert.match(unit, /TZ: \$\{\{ github\.event_name == 'pull_request' && 'America\/Los_Angeles' \|\| 'UTC' \}\}/);
});
