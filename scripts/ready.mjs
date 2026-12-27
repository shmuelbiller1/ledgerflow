/**
 * One command before a push: `npm run ready`.
 *
 * Counted on 24 December: most red CI runs were not faults in the program. They were a list, a baseline or a generated
 * file that the change made out of date, found half an hour later. This brings up to date what a machine may bring up to
 * date, and runs the checks that read the whole code together with the tests the change reaches. It takes a few minutes and
 * says for each failure what to do.
 *
 *   npm run ready               compared with origin/main, files not committed yet included
 *   npm run ready -- --all      also when the change reaches more tests than it runs by itself (LIMIT)
 *   npm run ready -- --files    only prints what it would run
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDocumentationPath, isUnitTestPath } from './ci-change-scope.mjs';
import { allUnitTestFiles } from './source-sets.mjs';
import { addedLegacySourceFiles, parseGitNameStatusZ } from './structure-old-folders.mjs';

/** Above this many reached test files a change is in the middle of the program; CI runs the rest. */
export const LIMIT = 60;
/** Test files this command can run: the unit tests and the ones of the scripts. */
export const isTestFile = file => isUnitTestPath(file) || /^scripts\/[^/]+\.test\.mjs$/.test(file);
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

/** What to do about a failure, by the test file it is in. The first that fits. */
export const WHAT_TO_DO = [
  [/commands-generated|command-generator/, 'A generated file is older than the commands: run `npm run commands:generate` and commit.'],
  [/authz-inventory|security-sec13|\/commands\.test/, 'Run `npm run pins`, read what it asks you to look at, and commit the files it updated.'],
  [/quality-ratchet/, 'The number went up: find the new place in your change (a file over 800 lines, an `any`, a UTC date, a raw table…) and write it the way its neighbours do. Never raise quality-baseline.json.'],
  [/currency-/, 'Format and convert money with its currency (AGENTS.md, "Money and currency"). If the test says "Well done", run `npm run currency:scan -- --write-baseline` and commit.'],
  [/commands-baseline/, 'A new route writes data by itself. Make it run a registered command (see src/server/commands), as the other routes in the file do.'],
  [/bug-patterns/, 'Your change adds a known kind of fault (docs/BUG_PATTERNS.md): a write that is not checked, an error that is swallowed, an answer for the company before. Fix the place it names.'],
  [/security-sweep/, 'Read the difference. If it is intended, run `npm run security:baseline` and say so in the pull request.'],
  [/migration-(?:checksums|versions)/, 'Run `node scripts/migration-checksums.mjs`. A migration needs a number after every other one, and one that is on main is never edited: add a new one.'],
  [/schema-drift|allowed-fields/, 'A field is in the model but the server does not keep it, or the other way round: add it to src/schemas.ts, the model and the allowed keys, or leave it out of the model when only the server writes it.'],
  [/flo-quality-versions/, 'The tools or the routing of the assistant changed: raise the version and set the hash it names in src/lib/floQuality/versions.ts.'],
  [/i18n|hebrew|translations?\.|brand-name|report-strings/, 'A text on a screen: write it with the translation helper its neighbours use, without the product name, and add the Hebrew.'],
  [/aud05|job-/, 'A job was added or moved: name it in src/server/jobs, in the settings screen and in this test, in the same order.'],
  [/vercel-ignore|footprint|bundle-(?:boundary|optim)|startup-bundle/, 'The program got bigger or a file landed in the wrong part: load it only where it is used. The limits are the owner\'s; do not raise them.'],
  [/ci-doc-tests/, 'A test reads a document now, or no longer does: add it to or drop it from the list in scripts/ci-doc-tests.test.mjs.'],
];
const A_RULE = 'This test compares the whole code with a rule or a list; the comment at the top of the file says why. Follow it in your change. Add to its list only what truly belongs there, and never raise a number.';
export const whatToDo = (file, guards = []) => WHAT_TO_DO.find(([pattern]) => pattern.test(file))?.[1] ?? (guards.includes(file) ? A_RULE : '');

/** The refreshes a change needs. Each only writes what the code already says; none makes a limit looser. */
export function refreshes(changed) {
  const any = pattern => changed.some(file => pattern.test(file));
  return [
    ...(any(/^(?:src|scripts)\/.*\.(?:ts|tsx|mjs|json)$/) ? [['the generated command files', 'npx', ['tsx', 'scripts/generate-commands.ts']]] : []),
    ...(any(/^supabase\/migrations\//) ? [['the migration fingerprints', 'node', ['scripts/migration-checksums.mjs']]] : []),
    ...(any(/^(src|server|scripts)/) ? [['the quality numbers that went down', 'npx', ['tsx', 'scripts/update-ratchet.ts']]] : []),
  ];
}

/**
 * The fingerprints without the migrations that are not on main yet: those may still change, so they are taken again. One
 * that is on main keeps its line, and the script refuses a change to it.
 */
export function withoutUnmerged(manifest, onMain) {
  const kept = manifest.order.filter(file => onMain.includes(file));
  return { ...manifest, order: kept, migrations: Object.fromEntries(Object.entries(manifest.migrations).filter(([file]) => kept.includes(file))) };
}

/** Which numbers of the quality baseline are looser than the ones on main. */
export const looser = (main, now) => Object.keys(main).filter(key => !(typeof now[key] === 'number' && now[key] <= main[key]));

/** The tests that name one of these files, for what the import graph does not follow (deleted files, data, settings). */
export function naming(files, tests, readText) {
  const names = files.map(file => file.split('/').at(-1)).filter(name => name.length > 5);
  return names.length ? tests.filter(test => { const text = readText(test); return names.some(name => text.includes(name)); }) : [];
}

const env = { ...process.env, NODE_ENV: 'test', ENCRYPTION_SECRET: 'test-ledgerflow-encr-secret-32ch', SYSTEM_SALT: 'test-ledgerflow-salt-32b-deterministic' };
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 }); // NOSONAR: S4036 — a tool run by hand with the developer's own PATH, as code-atlas.mjs
const lines = text => text.split('\0').filter(Boolean);
const run = (command, args) => new Promise(done => {
  let out = '', err = '';
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  child.on('error', error => done({ code: 1, out, err: String(error) }));
  child.on('close', code => done({ code: code ?? 1, out, err }));
});
const cut = (text, most) => { const all = text.trim().split('\n'); return all.length > most ? [...all.slice(0, most), `… ${all.length - most} more lines`] : all; };

/** What the import graph is asked about. A changed package or compiler setting can change any test: it answers `all`. */
export const followedByTheGraph = file => /^(?:src|scripts|server|api)|^(?:package(?:-lock)?|tsconfig[^/]*)\.json$/.test(file);

async function runTests(files, concurrency) {
  if (!files.length) return { passed: 0, failed: 0, skipped: 0, failures: [] };
  const done = await run('node', ['--no-concurrent-sparkplug', '--no-concurrent-recompilation', '--import', 'tsx', '--test', '--test-force-exit', '--test-timeout=300000', `--test-concurrency=${concurrency}`, '--test-reporter=./scripts/ready-reporter.mjs', '--test-reporter-destination=stdout', ...files]);
  const rows = done.out.split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const totals = rows.find(row => 'passed' in row);
  const failures = rows.filter(row => 'name' in row);
  // a file that could not start says why only on the side
  for (const failure of failures) if (/^test failed$/i.test(failure.message.trim())) failure.message = cut(done.err || done.out.split('\n').filter(line => !line.startsWith('{')).join('\n') || failure.message, 20).join('\n');
  // a run that never finished is not a pass
  if (!totals || (done.code !== 0 && !failures.length)) failures.push({ file: '', name: 'the test run itself stopped', message: cut(done.err || done.out, 20).join('\n') });
  return { passed: totals?.passed ?? 0, skipped: totals?.skipped ?? 0, failed: failures.length, failures };
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  const started = Date.now();
  try { git('fetch', '-q', 'origin', 'main'); } catch { console.log('origin/main could not be fetched; comparing with the copy here.'); }
  const base = git('merge-base', 'origin/main', 'HEAD').trim();
  const changes = () => [...new Set([...lines(git('diff', '--name-only', '--no-renames', '-z', base)), ...lines(git('ls-files', '-o', '--exclude-standard', '-z'))])];
  let changed = changes();
  if (!changed.length) { console.log('Nothing differs from origin/main.'); return true; }
  const addedLegacy = [...new Set([
    ...addedLegacySourceFiles(parseGitNameStatusZ(git('diff', '--name-status', '--no-renames', '-z', base))),
    ...addedLegacySourceFiles(lines(git('ls-files', '-o', '--exclude-standard', '-z')).map(path => ({ status: 'A', path }))),
  ])];
  if (addedLegacy.length) {
    console.log(`✖ Old folders are closed; these source files were added to an old folder:\n    ${addedLegacy.join('\n    ')}\n\nMove them to src/areas, src/kernel, src/ui, src/generated, src/locales, src/tests or src/extensions, or split during the folder move (docs/RECIPES.md).\n\nNOT READY.`);
    return false;
  }

  const docsOnly = changed.every(isDocumentationPath);
  const at = (commit, file) => { try { return JSON.parse(git('show', `${commit}:${file}`)); } catch { return null; } };
  if (!flags.has('--files')) for (const [what, command, args] of docsOnly ? [] : refreshes(changed)) {
    if (args[0].includes('migration-checksums')) {
      const file = 'supabase/migration-checksums.json', main = at('origin/main', file); // of today: a branch on top of another may carry a migration that has been merged since
      if (main) writeFileSync(file, `${JSON.stringify(withoutUnmerged(JSON.parse(readFileSync(file, 'utf8')), main.order), null, 2)}\n`);
    }
    const done = await run(command, args);
    if (done.code !== 0) { console.log(`✖ Bringing ${what} up to date failed:\n    ${cut(done.err || done.out, 20).join('\n    ')}\n\nNOT READY.`); return false; }
  }
  const baseline = at(base, 'quality-baseline.json');
  if (baseline && existsSync('quality-baseline.json')) {
    const raised = looser(baseline, JSON.parse(readFileSync('quality-baseline.json', 'utf8')));
    if (raised.length) { console.log(`✖ quality-baseline.json allows more than main does: ${raised.join(', ')}. Take back those numbers; they only go down.\n\nNOT READY.`); return false; }
  }
  changed = changes();

  const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  const testFiles = [...allUnitTestFiles(process.cwd()), ...readdirSync('scripts').map(name => join('scripts', name))].filter(isTestFile);
  let guards, reached = [], more = 0;
  if (docsOnly) {
    const { docReadingTests } = await import('./ci-doc-tests.mjs');
    guards = docReadingTests();
  } else {
    guards = guardTests(testFiles, read, Boolean(env.LF_TEST_DATABASE_URL));
    const { dataReaders, selectUnitTests } = await import('./ci-affected-tests.mjs');
    const { default: ts } = await import('typescript');
    const files = lines(git('ls-files', '-co', '--exclude-standard', '-z')).filter(existsSync);
    const followed = changed.filter(file => existsSync(file) && followedByTheGraph(file)).map(path => ({ status: 'M', path }));
    const selection = followed.length ? selectUnitTests(ts, followed, files, read) : { selection: 'none', tests: [] };
    // what the graph does not follow is found by name: deleted files, settings, migrations, and what a script's test runs
    const gone = changed.filter(file => !existsSync(file));
    const named = [...new Set([...naming(changed.filter(file => !/^(src|server|api)/.test(file)), testFiles, read), ...gone.flatMap(file => dataReaders(file, files, read)).filter(isTestFile)])];
    const own = changed.filter(file => isTestFile(file) && existsSync(file));
    const all = [...new Set([...(selection.selection === 'all' ? testFiles : selection.tests), ...named])].filter(file => !guards.includes(file));
    const names = changed.filter(file => /\.(ts|tsx|mjs)$/.test(file) && !isTestFile(file)).map(file => file.split('/').at(-1).replace(/\.(ts|tsx|mjs)$/, ''));
    const near = all.filter(file => names.some(name => new RegExp(`['"/]${name.replace(/[^\w-]/g, '.')}['"]`).test(read(file))));
    const certain = [...own, ...named].filter(file => !guards.includes(file));
    reached = [...new Set([...certain, ...(all.length <= LIMIT || flags.has('--all') ? all : near.slice(0, LIMIT))])];
    more = all.filter(file => !reached.includes(file)).length;
  }
  const lint = changed.filter(file => /\.(ts|tsx|mjs|js)$/.test(file) && existsSync(file));
  console.log(`${changed.length} changed files; ${guards.length} tests that read the whole ${docsOnly ? 'documentation' : 'code'}, ${reached.length} the change reaches${more ? ` (${more} more run on GitHub, or here with \`npm run ready -- --all\`)` : ''}.`);
  if (flags.has('--files')) { console.log([...guards, ...reached].join('\n')); return true; }

  // the type check and the linter are one process each; the tests get the rest of the machine
  const wide = Math.max(1, cpus().length - (docsOnly ? 0 : 2));
  const [types, style, tests] = await Promise.all([
    docsOnly ? { code: 0, out: '', err: '' } : run('npx', ['tsc', '--noEmit']),
    lint.length ? run('npx', ['eslint', '--max-warnings', '0', '--no-warn-ignored', ...lint]) : { code: 0, out: '', err: '' },
    runTests([...guards, ...reached], wide),
  ]);
  const problems = [];
  if (types.code !== 0) problems.push(['The type check', cut(types.out || types.err, 15), '']);
  if (style.code !== 0) problems.push(['ESLint', cut(style.out || style.err, 25), '']);
  for (const failure of tests.failures) problems.push([`${failure.file ? `${failure.file}: ` : ''}${failure.name}`, cut(failure.message, 14), whatToDo(failure.file, guards)]);
  for (const [name, text, hint] of problems) console.log(`\n✖ ${name}\n${text.map(line => `    ${line}`).join('\n')}${hint ? `\n  → ${hint}` : ''}`);
  if (tests.skipped && !env.LF_TEST_DATABASE_URL) console.log(`\n${tests.skipped} tests or groups of tests were skipped, most of them because there is no test database here: \`npm run db:test-setup\` makes one. Do that when you change what is saved.`);
  console.log(`\n${problems.length ? `NOT READY: ${problems.length} ${problems.length === 1 ? 'thing' : 'things'} to fix.` : `READY: ${tests.passed} tests passed.${docsOnly ? '' : ' GitHub still runs the full set.'}`} (${Math.round((Date.now() - started) / 1000)} seconds)`);
  const uncommitted = lines(git('status', '--porcelain', '-z')).map(line => line.slice(3));
  if (uncommitted.length) console.log(`Not committed yet, so a push leaves it out: ${uncommitted.slice(0, 15).join(', ')}${uncommitted.length > 15 ? ` and ${uncommitted.length - 15} more` : ''}`);
  return problems.length === 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Do not top-level await main(): ci-affected-tests.mjs imports helpers from this module, and main() imports it back.
  main().then(ok => process.exit(ok ? 0 : 1), error => { console.error(error); process.exit(1); });
}
