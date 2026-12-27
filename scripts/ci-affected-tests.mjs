import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDocumentationPath, isUnitTestPath } from './ci-change-scope.mjs';
import { followedByTheGraph, guardTests, naming } from './ci-test-selection.mjs';

/**
 * Which unit tests the time-zone and currency runs of a pull request need (`.github/workflows/ci.yml`,
 * jobs `timezones` and `currencies`; owner, 8 Dec: "use the map of what touches what to skip tests when
 * possible").
 *
 * Those two jobs run the whole unit suite again under two other time zones and on yen and KWD books, to catch
 * date and money code that only works in one setting. That is 12 of a pull request's ~27 jobs, and on a
 * public repository's shared runners they wait longer than they run. A test can only behave differently there
 * if it runs code the pull request changed, so this follows the import graph from the changed files to the
 * test files that reach them, and those jobs run just those tests. The normal unit shards (USD, UTC) still
 * run the whole suite on every pull request, and pushes to main run everything.
 *
 * It fails closed: any change it cannot follow through imports runs the whole suite —
 *   - a deleted, renamed or binary-unknown file; package.json, a lockfile, a workflow, tsconfig, a migration, any
 *     other non-code file outside the documentation trees that is not a data file named below;
 *   - an empty or unreadable diff.
 * A data file (a fixture CSV, `perf/budgets.json`, `currency-baseline.json`, an OFX statement: `DATA`) is read
 * through `fs` or a JSON import, not followed by the graph, so its readers are found by text instead (owner, 9 Dec:
 * of the last 35 code commits on main, 20 ran "all", 14 of them because of one such file). Setup files are never
 * followed (`SETUP`: package.json, the lockfile, tsconfig, vercel.json, dotfiles, workflows, supabase/). A reader is any code file
 * that names the file (`classes-locations.csv`) or one of its folders as a path segment (`'quickbooks'`,
 * `"fixtures/…`, `/tests/`), which also catches a test that lists a whole folder. The readers then count as
 * changed code, so whatever imports them is reached too. A data file that nothing names runs everything.
 * Imports are read with the TypeScript parser. Type-only imports are left out (they are erased before the code
 * runs). Imports it cannot resolve statically are widened, never dropped: a file with a computed `import(path)`
 * counts as importing every code file, and `import.meta.glob('dir/*.tsx')` as importing every file it matches.
 * Documentation, browser specs, browser screenshots and stylesheets/images cannot change what a unit test runs,
 * so they select nothing by themselves.
 *
 * Output (for $GITHUB_OUTPUT): unit_selection = all | some | none, unit_files = the test files (space separated,
 * only for `some`), unit_shards = the shard list for the matrix ([1,2,3] for all or a large subset, [1] for a
 * small one). The draft_unit_* outputs add the tests that read the whole code (ready.mjs guardTests) and the
 * tests that name a changed file, so a draft pull request's draft tier can run the changed area without
 * losing the static guards. The full tier (ready PR, main, nightly) still runs the whole suite and coverage gate.
 */

const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const INERT = /\.(?:css|scss|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|mp4|webm)$/i;
const isBrowserOnly = p => /^e2e\//.test(p);
const DATA = /\.(?:json|jsonl|csv|tsv|txt|xml|ya?ml|sql|ofx|qfx|qif|iif|bai2|html?)$/i;
// Files that change how everything is built or run, or the database every server test uses: never followed.
const SETUP = /^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|vercel\.json|\.[^/]*|\.github\/.*|supabase\/.*)$/;
const isDataFile = p => DATA.test(p) && !SETUP.test(p);
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The code files that read a data file. Any code file that names the file, or a path tail of two or more of
 * its folders (`fixtures/quickbooks`), reads it. A test file that names one of its folders as a path segment
 * (`'quickbooks'`, or `'fixtures'` to list every fixture) reads it too; for other code one folder name is too
 * common to mean that (`import/quickbooks/` is a module folder), and `src`, `tests` and `perf` never count
 * alone. Import specifiers are not reads, so they are left out of the search.
 */
const ROOT_FOLDERS = new Set(['src', 'tests', 'perf', 'scripts']);
// one optional "(" between the keyword and the quote, so the spaces around it are matched one way only
const IMPORT_SPECIFIER = /\b(?:from|import)\s*(?:\(\s*)?(['"`])[^'"`\n]*\1/g;
export function dataReaders(path, files, readText) {
  const parts = path.split('/');
  const name = parts.at(-1);
  const dirs = parts.slice(0, -1);
  const segment = text => new RegExp(`[\`'"/]${escapeRegExp(text)}[\`'"/]`);
  const tails = dirs.slice(0, -1).map((_, i) => segment(dirs.slice(i).join('/')));
  const folders = dirs.filter(dir => !ROOT_FOLDERS.has(dir)).map(segment);
  return files.filter(file => {
    // import specifiers load modules, not data files: `from './fixtures/rows'` does not read a CSV
    // (a JSON import is a read, so a specifier that names a data file stays)
    const text = readText(file).replace(IMPORT_SPECIFIER, spec => (DATA.test(spec.slice(0, -1)) ? spec : ''));
    if (text.includes(name) || tails.some(tail => tail.test(text))) return true;
    return isUnitTestPath(file) && folders.some(folder => folder.test(text));
  });
}
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];
/** Above this share of the suite, running the subset saves nothing worth the risk: run all. */
export const ALL_SHARE = 0.6;
/** Up to this many test files fit one runner; more keep the three shards. */
export const ONE_SHARD_MAX = 120;

/** Parses `git diff --name-status -z` output into {status, path} pairs (a rename gives two entries). */
export function parseNameStatus(raw) {
  const parts = raw.split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    const n = /^[RC]/.test(status) ? 2 : 1;
    for (let k = 0; k < n && i < parts.length; k++) out.push({ status: status[0], path: parts[i++] });
  }
  return out;
}

function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { re += '.*'; i++; if (pattern[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * The runtime imports in one file, read with the TypeScript parser (comments and strings cannot look like imports):
 * `specs` are literal specifiers of value imports, re-exports, side-effect imports, literal `import()` and
 * `require()`; `globs` are `import.meta.glob` patterns; `opaque` is true when a dynamic `import()`/`require()` takes
 * a computed path. Type-only imports (`import type`, `import { type A }` with no value, `export type … from`,
 * `typeof import('x')`) are erased before the code runs and are left out.
 */
export function runtimeImports(ts, file, text) {
  const kind = /\.[jt]sx$/i.test(file) ? ts.ScriptKind.TSX : /\.(?:m|c)?js$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specs = [];
  const globs = [];
  let opaque = false;
  const literal = node => node && (ts.isStringLiteralLike(node)) ? node.text : null;
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = clause && (clause.isTypeOnly || (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
        && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(e => e.isTypeOnly)));
      if (!typeOnly) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const typeOnly = node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause)
        && node.exportClause.elements.length > 0 && node.exportClause.elements.every(e => e.isTypeOnly));
      if (!typeOnly) specs.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = literal(node.moduleReference.expression);
      if (spec) specs.push(spec); else opaque = true;
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require' && node.arguments.length === 1;
      const isGlob = ts.isPropertyAccessExpression(callee) && callee.name.text === 'glob' && ts.isMetaProperty(callee.expression)
        && callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword;
      if (isImport || isRequire) {
        const spec = literal(first);
        if (spec) specs.push(spec); else opaque = true;
      } else if (isGlob) {
        const patterns = first && ts.isArrayLiteralExpression(first) ? first.elements : [first];
        for (const p of patterns) { const g = literal(p); if (g) globs.push(g); else opaque = true; }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { specs, globs, opaque };
}

/**
 * The import graph of the given code files: for each file, the files it imports at run time, and the files that
 * count as importing every code file (a computed dynamic import, or a file that could not be read or parsed).
 */
export function importGraph(ts, files, readText) {
  const known = new Set(files);
  const resolveSpec = (from, spec) => {
    if (!spec.startsWith('.')) return null;
    const base = posix.normalize(posix.join(posix.dirname(from), spec));
    const stem = base.replace(/\.(?:js|jsx|mjs|cjs)$/, '');
    for (const candidate of [base, ...RESOLVE_SUFFIXES.map(s => stem + s)]) if (known.has(candidate)) return candidate;
    return null;
  };
  const imports = new Map();
  const wildcard = new Set();
  for (const file of files) {
    let found;
    try { found = runtimeImports(ts, file, readText(file)); } catch { wildcard.add(file); imports.set(file, new Set()); continue; }
    const deps = new Set();
    for (const spec of found.specs) { const target = resolveSpec(file, spec); if (target) deps.add(target); }
    for (const g of found.globs) {
      if (!g.startsWith('.')) { wildcard.add(file); continue; }
      const re = globToRegExp(posix.normalize(posix.join(posix.dirname(file), g)));
      for (const f of files) if (re.test(f)) deps.add(f);
    }
    if (found.opaque) wildcard.add(file);
    imports.set(file, deps);
  }
  return { imports, wildcard };
}

/** Every file that reaches one of `seeds` through imports (the seeds included). */
export function dependentsOf(seeds, graph) {
  const importers = new Map();
  for (const [file, deps] of graph.imports) for (const d of deps) {
    if (!importers.has(d)) importers.set(d, []);
    importers.get(d).push(file);
  }
  const seen = new Set(seeds);
  const queue = [...seeds];
  if (seeds.length) for (const w of graph.wildcard) if (!seen.has(w)) { seen.add(w); queue.push(w); }
  while (queue.length) {
    const f = queue.pop();
    for (const up of importers.get(f) || []) if (!seen.has(up)) { seen.add(up); queue.push(up); }
  }
  return seen;
}

/**
 * The decision. `ts`: the TypeScript module; `changes`: [{status, path}]; `files`: tracked code files;
 * `readText(path)`: file contents.
 * Returns { selection: 'all' | 'some' | 'none', tests: string[], reason }.
 */
export function selectUnitTests(ts, changes, files, readText) {
  const all = reason => ({ selection: 'all', tests: [], reason });
  if (!Array.isArray(changes) || changes.length === 0) return all('the diff is empty or unreadable');
  const seeds = [];
  for (const { status, path } of changes) {
    if (typeof path !== 'string' || !path || typeof status !== 'string') return all('the diff is unreadable');
    if (isDocumentationPath(path) || isBrowserOnly(path) || INERT.test(path)) continue;
    if (isDataFile(path) && 'AMD'.includes(status)) {
      const readers = dataReaders(path, files, readText);
      if (readers.length === 0) return all(`${path} is a data file that no code file names`);
      seeds.push(...readers);
      continue;
    }
    if (!CODE.test(path)) return all(`${path} is not code the import graph can follow`);
    if (status !== 'A' && status !== 'M') return all(`${path} was ${status === 'D' ? 'deleted' : 'renamed, copied or changed type'}`);
    seeds.push(path);
  }
  const suite = files.filter(isUnitTestPath);
  if (seeds.length === 0) return { selection: 'none', tests: [], reason: 'nothing a unit test imports changed' };
  const reached = dependentsOf(seeds, importGraph(ts, files, readText));
  const tests = suite.filter(t => reached.has(t)).sort();
  if (tests.length === 0) return { selection: 'none', tests: [], reason: 'no unit test reaches the changed code' };
  if (tests.length > suite.length * ALL_SHARE) return all(`${tests.length} of ${suite.length} test files reach the changed code`);
  return { selection: 'some', tests, reason: `${tests.length} of ${suite.length} test files reach the changed code` };
}

export function outputLines(result) {
  const shards = result.selection === 'some' && result.tests.length <= ONE_SHARD_MAX ? '[1]' : '[1,2,3]';
  return [
    `unit_selection=${result.selection}`,
    `unit_files=${result.selection === 'some' ? result.tests.join(' ') : ''}`,
    `unit_shards=${shards}`,
  ];
}

/**
 * Draft quick tier: the runtime tests the import graph reaches, plus the static guards that read the
 * whole code and the tests that name a changed file. Fail closed to the whole suite when the diff is
 * unreadable, is a setup change, or reaches too much of the suite.
 */
export function selectDraftUnitTests(ts, changes, files, readText, hasDatabase = true) {
  const all = reason => ({ selection: 'all', tests: [], reason });
  if (!Array.isArray(changes) || changes.length === 0) return all('the diff is empty or unreadable');
  const base = selectUnitTests(ts, changes, files, readText);
  if (base.selection === 'all') return base;
  const testFiles = files.filter(isUnitTestPath);
  // Whole-code guards either match ready.mjs's scan patterns or import a helper that scans the repo
  // (browser-wait-guard through repoScan, for example). Include both so a draft never drops them.
  const repoReaders = files.filter(file => /^src\/tests\/helpers\//.test(file)
    && /readFileSync|readdirSync|readFile\(|existsSync/.test(readText(file)));
  // Follow importers only (not wildcard/opaque files) so this adds the guard helpers' callers exactly,
  // without turning every test with a computed dynamic import into a guard.
  const graph = importGraph(ts, files, readText);
  const importers = new Map();
  for (const [file, deps] of graph.imports) for (const dep of deps) {
    if (!importers.has(dep)) importers.set(dep, []);
    importers.get(dep).push(file);
  }
  const helperDependents = new Set(repoReaders);
  const queue = [...repoReaders];
  while (queue.length) for (const up of importers.get(queue.pop()) || []) {
    if (!helperDependents.has(up)) { helperDependents.add(up); queue.push(up); }
  }
  const guards = [...new Set([
    ...guardTests(testFiles, readText, hasDatabase, true),
    ...testFiles.filter(file => helperDependents.has(file)),
  ])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const own = changes.filter(({ status, path }) => status !== 'D' && isUnitTestPath(path)).map(({ path }) => path);
  const changedPaths = changes.filter(({ path }) => typeof path === 'string' && path).map(({ path }) => path);
  const gone = changes.filter(({ status }) => status === 'D').map(({ path }) => path);
  const named = [
    ...naming(changedPaths.filter(path => !followedByTheGraph(path)), testFiles, readText),
    ...naming(changedPaths.filter(path => followedByTheGraph(path)), testFiles, readText),
    ...gone.flatMap(path => dataReaders(path, files, readText)).filter(isUnitTestPath),
  ];
  const reached = base.selection === 'some' ? base.tests : [];
  const tests = [...new Set([...guards, ...reached, ...own, ...named])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (tests.length === 0) return { selection: 'none', tests: [], reason: 'no unit test reaches the change' };
  if (tests.length >= testFiles.length) return all('the changed area reaches the whole unit suite');
  const runtime = base.reason ? `; ${base.reason}` : '';
  return { selection: 'some', tests, reason: `${tests.length} of ${testFiles.length} test files reach the changed area (including ${guards.length} whole-code guards)${runtime}` };
}

export function draftOutputLines(result) {
  const shards = result.selection === 'all' ? '[1,2,3,4]'
    : result.selection !== 'some' ? '[1]'
      : result.tests.length <= ONE_SHARD_MAX ? '[1]'
        : result.tests.length <= ONE_SHARD_MAX * 2 ? '[1,2]' : '[1,2,3,4]';
  return [
    `draft_unit_selection=${result.selection}`,
    `draft_unit_files=${result.selection === 'some' ? result.tests.join(' ') : ''}`,
    `draft_unit_shards=${shards}`,
    `draft_unit_shard_count=${JSON.parse(shards).length}`,
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const raw = readFileSync(0, 'utf8');
  let result;
  let draftResult;
  try {
    // the `changes` job does not install the project; it installs only TypeScript and names it here
    const tsModule = await import(process.env.LF_TYPESCRIPT ? pathToFileURL(process.env.LF_TYPESCRIPT).href : 'typescript');
    const ts = tsModule.default ?? tsModule;
    const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) // NOSONAR: S4036 — CI runner's own PATH, no PATH manipulation
      .split('\0').filter(f => CODE.test(f) && !f.startsWith('node_modules/'));
    const changes = parseNameStatus(raw);
    result = selectUnitTests(ts, changes, files, f => readFileSync(f, 'utf8'));
    draftResult = selectDraftUnitTests(ts, changes, files, f => readFileSync(f, 'utf8'));
  } catch (error) {
    result = { selection: 'all', tests: [], reason: `could not read the graph (${error instanceof Error ? error.message : error})` };
    draftResult = { ...result, reason: `could not read the graph (${error instanceof Error ? error.message : error})` };
  }
  console.error(`time-zone and currency runs: ${result.selection} — ${result.reason}`);
  if (result.selection === 'some') console.error(result.tests.join('\n'));
  console.error(`draft quick unit tests: ${draftResult.selection} — ${draftResult.reason}`);
  process.stdout.write([...outputLines(result), ...draftOutputLines(draftResult)].join('\n') + '\n');
}
