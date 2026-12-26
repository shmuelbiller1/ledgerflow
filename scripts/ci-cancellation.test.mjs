import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const job = name => {
  const match = workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z_]+:|$(?![\\s\\S]))`, 'm'));
  assert.ok(match, `missing ${name} job`);
  return match[1];
};

test('superseded runs do not enqueue post-cancellation gates', () => {
  for (const name of ['unit_gate', 'e2e']) {
    const config = job(name);
    assert.match(config, /^    if: \$\{\{ !cancelled\(\) \}\}$/m);
    assert.doesNotMatch(config, /^    if: always\(\)$/m);
  }
});

test('failed or skipped shards still fail the required non-cancelled gates', () => {
  const unit = job('unit_gate'), browser = job('e2e');
  assert.match(unit, /^    needs: \[changes, reuse, unit, docs_checks\]$/m);
  assert.match(unit, /UNIT_RESULT: \$\{\{ needs\.unit\.result \}\}/);
  assert.match(unit, /test "\$UNIT_RESULT" = success/);
  assert.match(unit, /npm run coverage:gate/);
  assert.match(browser, /^    needs: \[changes, e2e_shards, e2e_targeted\]$/m);
  assert.match(browser, /SHARD_RESULT: \$\{\{ needs\.e2e_shards\.result \}\}/);
  assert.match(browser, /test "\$SHARD_RESULT" = success/);
  assert.match(browser, /TARGET_RESULT: \$\{\{ needs\.e2e_targeted\.result \}\}/);
  assert.match(browser, /test "\$TARGET_RESULT" = success/);
});

test('new PR and main commits cancel superseded runs, retaining checks for the latest head', () => {
  assert.match(workflow, /group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/);
  assert.match(workflow, /^  cancel-in-progress: true$/m);
});


test('browser cleanup runs after failures but not after workflow cancellation', () => {
  for (const [name, step] of [
    ['e2e_shards', 'Upload browser reports and failure diagnostics'],
    ['e2e', 'Upload combined report'],
    ['e2e', 'Require every shard to succeed'],
  ]) {
    const config = job(name);
    assert.match(config, new RegExp(`- name: ${step}\\n        if: \\$\\{\\{ !cancelled\\(\\)( && needs\\.changes\\.outputs\\.browser_mode != 'skip')? \\}\\}`), `${name}: ${step}`);
  }
});

test('incomplete browser diagnostics run only for the selected unsuccessful mode', () => {
  const step = job('e2e').split('- name: Describe incomplete tests from available browser reports')[1]?.split('- name:')[0];
  assert.ok(step);
  assert.match(step, /!cancelled\(\) &&/);
  assert.match(step, /browser_mode == 'full' && needs\.e2e_shards\.result != 'success'/);
  assert.match(step, /browser_mode == 'targeted' && needs\.e2e_targeted\.result != 'success'/);
  assert.match(step, /node scripts\/unfinished-suites\.mjs/);
});

test('a docs-only pull request skips the long runs but still runs the tests that read a doc', () => {
  const changes = job('changes');
  assert.match(changes, /git diff --name-status --no-renames -z/);
  assert.match(changes, /node scripts\/ci-change-scope\.mjs >> "\$GITHUB_OUTPUT"/);
  assert.match(changes, /node scripts\/ci-change-scope\.mjs >> "\$GITHUB_OUTPUT"/);
  assert.match(changes, /"\$EVENT" != pull_request \]; then/);
  // `reuse` is skipped except when a draft is marked ready, so these run after a skipped `reuse` too
  const READY = String.raw`!cancelled\(\) && needs\.changes\.result == 'success' && \(needs\.reuse\.result == 'success' \|\| needs\.reuse\.result == 'skipped'\)`;
  for (const name of ['validate', 'unit']) {
    assert.match(job(name), new RegExp(String.raw`^    if: \$\{\{ ${READY} && needs\.changes\.outputs\.docs_only != 'true' && needs\.reuse\.outputs\.reuse_run == ''`, 'm'), name);
  }
  assert.match(job('unit'), /\|\| needs\.changes\.outputs\.draft_unit_selection != 'none'\) \}\}$/m);
  // the time-zone and currency runs also skip when no unit test reaches the change (scripts/ci-affected-tests.mjs)
  for (const name of ['timezones', 'currencies']) {
    assert.match(job(name), /^    if: \$\{\{ needs\.changes\.outputs\.docs_only != 'true' && needs\.changes\.outputs\.tier == 'full' && needs\.changes\.outputs\.unit_selection != 'none' \}\}$/m, name);
  }
  // The build is the one long job with its own output: a documentation, unit-test, spec or
  // screenshot change cannot change dist/ or build/ (scripts/ci-build-inputs.test.mjs walks the
  // entry graphs and proves it), so it reports skipped for those changes too.
  assert.match(job('build'), new RegExp(String.raw`^    if: \$\{\{ ${READY} && needs\.changes\.outputs\.build_mode == 'full' && needs\.reuse\.outputs\.reuse_run == '' && needs\.reuse\.outputs\.reuse_validate_build_run == '' \}\}$`, 'm'));
  assert.match(job('changes'), /build_mode: \$\{\{ steps\.diff\.outputs\.build_mode \}\}/);
  assert.match(job('changes'), /printf 'docs_only=false\\nbrowser_mode=full\\ntargeted_specs=\[\]\\nbuild_mode=full\\ntier=full\\n'/);
  assert.match(job('e2e_shards'), /^    if: \$\{\{ needs\.changes\.outputs\.browser_mode == 'full' \}\}$/m);
  assert.match(job('e2e_targeted'), /^    if: \$\{\{ needs\.changes\.outputs\.browser_mode == 'targeted' \}\}$/m);
  assert.match(job('docs_checks'), /^    if: \$\{\{ needs\.changes\.outputs\.docs_only == 'true' \}\}$/m);
  assert.match(job('unit_gate'), /if \[ "\$DOCS_ONLY" = true \]; then/);
  assert.match(job('unit_gate'), /elif \[ "\$TIER" = quick \]; then/);
  assert.match(job('unit_gate'), /test "\$UNIT_RESULT" = success/);
});

test('browser checks never bypass a failed selected test run', () => {
  const gate = job('e2e');
  assert.match(gate, /case "\$BROWSER_MODE" in/);
  assert.match(gate, /full\) test "\$SHARD_RESULT" = success/);
  assert.match(gate, /targeted\) test "\$TARGET_RESULT" = success/);
  assert.match(gate, /Invalid browser mode/);
  assert.match(gate, /needs\.changes\.outputs\.browser_mode == 'skip'/);
});
