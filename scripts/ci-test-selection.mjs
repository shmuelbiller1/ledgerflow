/**
 * Shared test-selection helpers for `scripts/ready.mjs` and `scripts/ci-affected-tests.mjs`.
 * Kept here so `ci-affected-tests.mjs` does not import `ready.mjs` while `ready.mjs` is waiting
 * on it, which deadlocks the top-level await and makes `npm run ready` exit without running.
 */
const READS_THE_CODE = /readdirSync|globSync|ls-files|git grep|import\.meta\.glob|collectAuthzInventory|commandRegistry\.list|REGISTERED_COMMAND|['"]\.\.\/\.\.\/scripts\/|-baseline\.json|spawnSync|execFileSync|EXPECTED_JOBS|every write route/;
/** Slow ones that time screens or need the built program: CI runs them. */
const NOT_HERE = /LF_REQUIRE_BUILT_DIST|-speed|report-loading/;
/** Guards that name a test database only for a part of what they do. */
const ALSO = /(?:ci-doc-tests\.test\.mjs|(?:security-sweep|aud05-job-registry|flo-quality-versions|sandbox-assistant-token-routes|schema-drift|allowed-fields-guard)\.test\.tsx?)$/;

/** The tests that compare the whole code with a list or a baseline: any change can break them. */
export function guardTests(files, readText, hasDatabase = false, includeSlow = false) {
  return files.filter(file => {
    if (/^scripts\//.test(file) && !ALSO.test(file)) return false; // those of a script run when it changes
    if (ALSO.test(file)) return true;
    const text = readText(file);
    return READS_THE_CODE.test(text)
      && (includeSlow || (!NOT_HERE.test(file) && !NOT_HERE.test(text)))
      && (hasDatabase || !text.includes('LF_TEST_DATABASE_URL'));
  }).sort();
}

/** The tests that name one of these files, for what the import graph does not follow (deleted files, data, settings). */
export function naming(files, tests, readText) {
  const names = files.map(file => file.split('/').at(-1)).filter(name => name.length > 5);
  return names.length ? tests.filter(test => { const text = readText(test); return names.some(name => text.includes(name)); }) : [];
}

/** What the import graph is asked about. A changed package or compiler setting can change any test: it answers `all`. */
export const followedByTheGraph = file => /^(?:src|scripts|server|api)|^(?:package(?:-lock)?|tsconfig[^/]*)\.json$/.test(file);
