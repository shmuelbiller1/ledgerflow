import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

/**
 * Old folders are closed (AI #21, Step 2). This rule lives here, with no local import, because the
 * `changes` job and the docs-only job run this file without `npm ci` or a copy of other scripts.
 * `scripts/structure-old-folders.mjs` re-exports it for `npm run ready` and tests; the full
 * TypeScript scanner is `scripts/structure-baseline.ts`.
 */
export const LEGACY_ROOTS = [
  'src', // source files directly in src/ (app shell files today)
  'src/accounting',
  'src/components',
  'src/config',
  'src/constants',
  'src/content',
  'src/core',
  'src/domain',
  'src/hooks',
  'src/lib',
  'src/model',
  'src/modules',
  'src/plugins',
  'src/server',
  'src/services',
  'src/stores',
];
export const GENERATED_PREFIXES = ['src/generated/', 'src/lib/commandSchemas.generated/', 'src/lib/commandManifests.generated/'];
export function isGeneratedFile(file) {
  return GENERATED_PREFIXES.some(prefix => file.startsWith(prefix)) || file.includes('.generated.');
}
const LEGACY_SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const compareLegacyPaths = (a, b) => (a === b ? a.localeCompare(b) : a < b ? -1 : 1);
export function isLegacySourcePath(file) {
  if (!LEGACY_SOURCE_EXT.test(file)) return false;
  if (isGeneratedFile(file)) return false;
  if (/^src\/[^/]+$/.test(file)) return true;
  return LEGACY_ROOTS.some(root => root !== 'src' && file.startsWith(`${root}/`));
}
export function parseGitNameStatusZ(raw) {
  const parts = raw.split('\0');
  if (parts.at(-1) === '') parts.pop();
  const out = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    const count = /^[RC]/.test(status) ? 2 : 1;
    for (let k = 0; k < count && i < parts.length; k++) out.push({ status: status[0], path: parts[i++] });
  }
  return out;
}
export function addedLegacySourceFiles(changes) {
  return changes.filter(change => change.status === 'A' && isLegacySourcePath(change.path)).map(change => change.path).sort(compareLegacyPaths);
}

/**
 * Which CI work a pull request needs (`.github/workflows/ci.yml`, job `changes`).
 *
 * The workflow decides with three outputs, because the three long families of work cannot be
 * reached from the same kinds of file:
 *
 *   docs_only    – only documentation changed: the long jobs (validate, unit, timezones, build)
 *                  are skipped and `Docs checks` runs the unit tests that read a doc.
 *   browser_mode – `full` (five browser shards), `targeted` (only the changed specs, one runner),
 *                  or `skip`.
 *   build_mode   – `full` when a file that the production bundle or the server bundle is built
 *                  from changed; `skip` for docs, unit tests, browser specs and screenshots.
 *
 * A fourth output, `tier`, is how much of that a pull request runs now (owner, 9 Dec). A draft pull
 * request runs the `draft` tier: validate, the changed-area unit tests (scripts/ci-affected-tests.mjs:
 * import-reached tests, whole-code guards and tests that name a changed file), the build and the
 * browser specs it changed. The time-zone and currency runs, the full four-shard unit suite with its
 * coverage gate, and the five browser shards wait until the pull request is marked ready for review,
 * when the `full` tier runs everything. GitHub cannot merge a draft, so every merge still passes the
 * full tier; pushes to main and runs by hand are always `full`.
 *
 * A documentation file is Markdown anywhere, or a non-code asset inside `docs/` or `audit/`.
 * Both trees are excluded from the deployment (`.vercelignore`: `/docs/`, `/audit/`), so nothing
 * in them is bundled, served, or loaded by a browser test; the unit tests that read one are named
 * by `scripts/ci-doc-tests.mjs` instead of by a text search. Code-like files inside those trees
 * (`.ts`, `.mjs`, `.cjs`, `.sh`, `.py` — the archived probes and fixers) are NOT documentation:
 * ESLint ignores them (29 Nov), but `scripts/archive-*.test.mjs` guard the archived fixers, so they
 * still run the validate job.
 *
 * A browser spec is not a build input and not a unit test, so a spec-only change skips the
 * production build. The exception is the three tests that assert on the built artifacts
 * (`BUNDLE_INVARIANT_TESTS`), which are build inputs. A spec-only change does NOT skip the unit suite: `src/tests/browser-wait-guard.test.ts` reads
 * every spec, so a spec can fail a unit test (measured 15 Nov 2026; see
 * `audit/ci-test-routing-2026-11-15.md`).
 */

const DOCUMENT_ASSET = /\.(?:md|mdx|txt|rst|csv|json|jsonl|ya?ml|png|jpe?g|gif|svg|webp|pdf|patch|log)$/i;
export const isDocumentationPath = p => /\.md$/i.test(p) || (/^(?:docs|audit)\//i.test(p) && DOCUMENT_ASSET.test(p));

export const isUnitTestPath = p =>
  /^(?:src\/tests\/[^/]+\.test\.tsx?|src\/lib\/[^/]+\.test\.ts|src\/server\/utils\/[^/]+\.test\.ts)$/.test(p);
// `(?:[^/]+\/)*`, not `(?:[^/]+)*`: each repetition must consume a whole segment. Without the
// separator the two quantifiers partition the same filename, which backtracks exponentially —
// measured on this branch before the fix: `e2e/journey-a11y-baseline.json` 1.8 s, a 28-character
// name 61 s, inside the `changes` job every other job waits on (CodeQL, Sonar S5852, Codex, Gitar).
// It also could not match a nested spec such as `e2e/journeys/w1.spec.ts`.
export const isBrowserSpecPath = p => /^e2e\/(?:[^/]+\/)*[^/]+\.spec\.tsx?$/.test(p);
export const isScreenshotPath = p => /^e2e\/__screenshots__\//.test(p);

/**
 * The unit tests that assert on the built artifacts — exactly the files `npm run test:bundle` runs
 * with `LF_REQUIRE_BUILT_DIST=1`. They also run in the unit shards, but there is no `dist/` there, so
 * their artifact assertions are skipped silently: a change to one of them must build, or the edited
 * assertion never executes (Codex review, 15 Nov). `scripts/ci-build-inputs.test.mjs` keeps this list
 * equal to the `test:bundle` command.
 */
export const BUNDLE_INVARIANT_TESTS = Object.freeze([
  'src/tests/pwa-bundle-optimization.test.ts',
  'src/tests/server-bundle-boundary.test.ts',
  'src/tests/stage6-footprint-optimization.test.ts',
]);

const normalize = x => typeof x === 'string' ? { status: 'M', path: x } : x;
const valid = f => Boolean(f) && typeof f.path === 'string' && Boolean(f.path.trim())
  && typeof f.status === 'string' && /^[AMDTUXB]$/.test(f.status);

export function classifyChangedPaths(changes) {
  if (!Array.isArray(changes)) throw new TypeError('expected an array of changes');
  const files = changes.map(normalize);
  // An unreadable or empty diff must fail closed: run everything.
  if (!files.length || !files.every(valid)) {
    return { docs_only: false, browser_mode: 'full', targeted_specs: [], build_mode: 'full', tier: 'full', changed_specs: [] };
  }

  const docsOnly = files.every(f => isDocumentationPath(f.path));
  // Build inputs: everything that is not documentation, a unit test, a browser spec or a
  // screenshot baseline. The bundle and the server entry cannot be reached from those.
  const buildInputs = files.some(f => !isDocumentationPath(f.path) && !isUnitTestPath(f.path)
    && !isBrowserSpecPath(f.path) && !isScreenshotPath(f.path))
    // A test that asserts on dist/ only runs those assertions in the build job.
    || files.some(f => BUNDLE_INVARIANT_TESTS.includes(f.path));
  // The browser suite can only be affected by something other than docs and unit tests
  // (a deleted spec counts: it may still be referenced by a shared helper).
  const browserRelevant = files.some(f => !isDocumentationPath(f.path) && !isUnitTestPath(f.path));
  const specsOnly = files.some(f => isBrowserSpecPath(f.path))
    && files.every(f => isDocumentationPath(f.path) || isUnitTestPath(f.path) || isBrowserSpecPath(f.path));
  // --no-renames reports a delete as D; a deleted spec cannot be run.
  const presentSpecs = files.filter(f => f.status !== 'D' && isBrowserSpecPath(f.path)).map(f => f.path);

  return {
    docs_only: docsOnly,
    browser_mode: !browserRelevant ? 'skip' : specsOnly ? (presentSpecs.length ? 'targeted' : 'skip') : 'full',
    targeted_specs: specsOnly ? presentSpecs : [],
    build_mode: buildInputs ? 'full' : 'skip',
    tier: 'full',
    changed_specs: presentSpecs,
  };
}

/**
 * The draft tier of a draft pull request: the five browser shards become the specs the change
 * touched (or none); everything else is decided as for the full tier. `planJobs` and the workflow
 * leave out the time-zone and currency runs for it. A push to main has `tier=quick` (the full unit
 * suite and coverage gate, no time zones, currencies or browsers) and is not a draft.
 */
export function applyTier(scope, tier) {
  if (tier !== 'draft' && tier !== 'merge') return { ...scope, tier: 'full' };
  const specs = scope.changed_specs ?? scope.targeted_specs;
  const browser_mode = scope.browser_mode === 'full' ? (specs.length ? 'targeted' : 'skip') : scope.browser_mode;
  // `merge` (owner, 10 Dec): a push that only merged main into a pull request whose previous head passed
  // all five browser shards. Everything runs as in the full tier (validate, the whole unit suite, the
  // build, the time-zone and currency runs of the tests the change reaches) except the five browser
  // shards, which become the specs the pull request changed: its own browser surface already passed them,
  // and what main brought passed them in its own pull request and runs again in the nightly full tier.
  return { ...scope, tier: tier === 'merge' ? 'full' : 'draft', browser_mode, targeted_specs: browser_mode === 'targeted' ? specs : [] };
}
export const isDocsOnlyChangedPaths = files => classifyChangedPaths(files).docs_only;

/**
 * The jobs a classified change starts, in workflow order. Kept next to the classifier so a
 * developer can ask "what will run for this diff?" without reading the YAML, and so a test can
 * prove the plan and the workflow agree (`scripts/ci-change-scope.test.mjs`).
 */
export function planJobs(scope) {
  const longRuns = scope.docs_only !== true;
  const plan = [
    { jobs: ['changes'], runs: true, because: 'every run classifies its diff' },
    { jobs: ['flo_gate'], runs: true, because: 'the Flo regression gate runs on every pull request' },
    { jobs: ['docs_checks'], runs: scope.docs_only === true,
      because: 'documentation only: the unit tests that read a doc (scripts/ci-doc-tests.mjs)' },
    { jobs: ['validate'], runs: longRuns,
      because: 'lockfile, TypeScript, ESLint, production env, database rules, npm audit, scripts tests' },
    { jobs: ['unit', 'unit_gate'], runs: longRuns,
      because: scope.tier === 'draft' ? 'a draft pull request: the changed-area unit tests (1, 2 or 4 shards); the whole suite and coverage gate run when it is ready'
        : 'the whole unit suite in four shards with the merged coverage gate' },
    { jobs: ['timezones', 'currencies'], runs: longRuns && scope.tier === 'full',
      because: scope.tier === 'draft' ? 'a draft pull request: they run once it is marked ready for review'
        : 'the unit tests a change reaches, in two time zones and on yen and dinar books' },
    { jobs: ['build'], runs: scope.build_mode === 'full',
      because: scope.build_mode === 'full' ? 'a file the bundles are built from changed'
        : 'docs, unit tests, browser specs and screenshots are not bundle inputs' },
    { jobs: ['e2e_shards'], runs: scope.browser_mode === 'full',
      because: scope.tier === 'draft' ? 'a draft pull request: all five shards run once it is marked ready for review'
        : 'application, configuration or migration change: all five browser shards' },
    { jobs: ['e2e_targeted'], runs: scope.browser_mode === 'targeted',
      because: scope.tier === 'draft' ? 'a draft pull request: just the specs it changed, on one runner'
        : 'only browser specs changed: just those specs, on one runner' },
    { jobs: ['security_cross_engine'],
      runs: scope.browser_mode === 'full' || scope.targeted_specs.includes('e2e/cross-engine-security.spec.ts') || scope.targeted_specs.includes('e2e/cross-engine-excel.spec.ts'),
      because: 'cross-engine security invariants and Excel export/import on Chromium, Firefox and WebKit against the production build' },
    { jobs: ['e2e'], runs: true, because: 'the browser gate always reports (skipped when nothing runs)' },
  ];
  return plan;
}

export function formatPlan(scope) {
  const lines = [
    `tier=${scope.tier ?? 'full'} docs_only=${scope.docs_only} browser_mode=${scope.browser_mode} build_mode=${scope.build_mode}`,
    scope.targeted_specs.length ? `targeted specs: ${scope.targeted_specs.join(', ')}` : null,
  ].filter(Boolean);
  for (const step of planJobs(scope)) {
    lines.push(`${step.runs ? 'RUN ' : 'skip'} ${step.jobs.join(' + ')}: ${step.because}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const explain = argv.includes('--explain');
  const paths = argv.filter(a => a !== '--explain');
  let changes;
  if (paths.length) {
    // A developer pasting changed files: `node scripts/ci-change-scope.mjs --explain src/App.tsx`
    changes = paths.map(path => ({ status: 'M', path }));
  } else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    // git diff --name-status --no-renames -z emits STATUS NUL PATH NUL records.
    const parts = Buffer.concat(chunks).toString('utf8').split('\0');
    if (parts.at(-1) === '') parts.pop();
    if (parts.length % 2 !== 0) throw new Error('Invalid Git status record');
    changes = [];
    for (let i = 0; i < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] });
  }
  const addedLegacy = addedLegacySourceFiles(changes);
  if (addedLegacy.length) {
    console.error(`Old folders are closed; these source files were added to an old folder: ${addedLegacy.join(', ')}. Move them to src/areas, src/kernel, src/ui, src/generated, src/locales, src/tests or src/extensions, or split during the folder move (docs/RECIPES.md).`);
    process.exit(1);
  }
  // CI_TIER=draft for a draft pull request, CI_TIER=merge for a push that only merged main into a pull
  // request that already passed the browser shards (both set by the workflow); anything else is the full tier.
  const scope = applyTier(classifyChangedPaths(changes), process.env.CI_TIER);
  if (explain) {
    process.stdout.write(formatPlan(scope) + '\n');
  } else {
    process.stdout.write('docs_only=' + scope.docs_only + '\n');
    process.stdout.write('browser_mode=' + scope.browser_mode + '\n');
    process.stdout.write('targeted_specs=' + JSON.stringify(scope.targeted_specs) + '\n');
    process.stdout.write('build_mode=' + scope.build_mode + '\n');
    process.stdout.write('tier=' + scope.tier + '\n');
  }
}
