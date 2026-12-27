import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { ONE_SHARD_MAX, dataReaders, draftOutputLines, outputLines, parseNameStatus, runtimeImports, selectDraftUnitTests, selectUnitTests } from './ci-affected-tests.mjs';

// a small repository: two libraries, a component, a helper and four tests
const FILES = {
  'src/lib/money.ts': `export const fmt = (n: number) => String(n);`,
  'src/lib/dates.ts': `import type { Shape } from './money';\nexport const day = () => 'x';`,
  'src/components/Invoice.tsx': `import { fmt } from '../lib/money';\nexport const Invoice = () => fmt(1);`,
  'src/tests/helpers/dom.ts': `// import (not a real import) from './nowhere'\nexport {};`,
  'src/tests/money.test.ts': `import { fmt } from '../lib/money';`,
  'src/tests/invoice.test.tsx': `import './helpers/dom';\nimport { Invoice } from '../components/Invoice';`,
  'src/tests/dates.test.ts': `import { day } from '../lib/dates';\nconst t: typeof import('../lib/money') | null = null;`,
  'src/tests/screens.test.tsx': `const load = (f: string) => import(f);`,
  // unrelated tests, so a typical change reaches well under the "run everything" share
  ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/tests/other${i}.test.ts`, `export const n = ${i};`])),
};
const files = Object.keys(FILES);
const read = f => FILES[f];
const M = path => ({ status: 'M', path });
const pick = changes => selectUnitTests(ts, changes, files, read);

test('only the tests that reach a changed file run; type-only imports and comments are not edges', () => {
  const r = pick([M('src/lib/money.ts')]);
  assert.equal(r.selection, 'some');
  // dates.test imports money only as a type, and dates.ts only `import type`s it: not reached.
  // screens.test loads a computed path, so it counts as reaching everything.
  assert.deepEqual(r.tests, ['src/tests/invoice.test.tsx', 'src/tests/money.test.ts', 'src/tests/screens.test.tsx']);
});

test('a changed test or helper selects the tests that use it', () => {
  assert.deepEqual(pick([M('src/tests/helpers/dom.ts')]).tests, ['src/tests/invoice.test.tsx', 'src/tests/screens.test.tsx']);
  assert.deepEqual(pick([M('src/tests/dates.test.ts')]).tests, ['src/tests/dates.test.ts', 'src/tests/screens.test.tsx']);
});

test('documentation, browser specs, screenshots and stylesheets select nothing', () => {
  const r = pick([M('docs/PLAN.md'), M('e2e/reports.spec.ts'), M('e2e/__screenshots__/a.png'), M('src/index.css')]);
  assert.equal(r.selection, 'none');
});

test('anything the graph cannot follow runs everything (fail closed)', () => {
  for (const [changes, why] of [
    [[], /empty/],
    [[M('package.json')], /not code/],
    [[M('package-lock.json')], /not code/],
    [[M('.github/workflows/ci.yml')], /not code/],
    [[M('supabase/migrations/1_x.sql')], /not code/],
    [[M('src/data/rates.json')], /data file that no code file names/],
    [[M('config/rates.bin')], /not code/],
    [[{ status: 'D', path: 'src/lib/money.ts' }], /deleted/],
    [[{ status: 'T', path: 'src/lib/money.ts' }], /renamed|type/],
    [[{ status: 'M' }], /unreadable/],
  ]) {
    const r = pick(changes);
    assert.equal(r.selection, 'all', JSON.stringify(changes));
    assert.match(r.reason, why);
  }
});

test('when most of the suite is reached, the whole suite runs', () => {
  const many = [M('src/lib/money.ts'), M('src/lib/dates.ts'), ...[0, 1, 2].map(i => M(`src/tests/other${i}.test.ts`))];
  assert.equal(pick(many).selection, 'all');
});

test('the parser reads runtime imports only', () => {
  const found = runtimeImports(ts, 'a.ts', [
    `import type { A } from './t1';`,
    `import { type B, type C } from './t2';`,
    `import { type D, e } from './v1';`,
    `import F from './v2';`,
    `export type { G } from './t3';`,
    `export { h } from './v3';`,
    `import './v4';`,
    `// import { x } from './c1'`,
    `const s = "import y from './c2'";`,
    `const l = () => import('./v5');`,
    `const r = require('./v6');`,
    `type T = typeof import('./t4');`,
    `const m = import.meta.glob('./plugins/*.tsx');`,
  ].join('\n'));
  assert.deepEqual(found.specs.sort(), ['./v1', './v2', './v3', './v4', './v5', './v6']);
  assert.deepEqual(found.globs, ['./plugins/*.tsx']);
  assert.equal(found.opaque, false);
  assert.equal(runtimeImports(ts, 'b.ts', 'const p = "./x"; import(p);').opaque, true);
});

test('git name-status pairs, renames included, and the outputs for the workflow', () => {
  assert.deepEqual(parseNameStatus('M\0src/a.ts\0R100\0src/old.ts\0src/new.ts\0D\0src/gone.ts\0'), [
    { status: 'M', path: 'src/a.ts' }, { status: 'R', path: 'src/old.ts' }, { status: 'R', path: 'src/new.ts' }, { status: 'D', path: 'src/gone.ts' },
  ]);
  assert.deepEqual(outputLines({ selection: 'some', tests: ['a', 'b'] }), ['unit_selection=some', 'unit_files=a b', 'unit_shards=[1]']);
  const many = Array.from({ length: ONE_SHARD_MAX + 1 }, (_, i) => `t${i}`);
  assert.equal(outputLines({ selection: 'some', tests: many })[2], 'unit_shards=[1,2,3]');
  assert.deepEqual(outputLines({ selection: 'all', tests: [] }), ['unit_selection=all', 'unit_files=', 'unit_shards=[1,2,3]']);
  assert.equal(outputLines({ selection: 'none', tests: [] })[0], 'unit_selection=none');
});

test('the workflow wires selection into the time-zone/currency runs and the draft unit tier, and nowhere else', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = name => { const i = ci.indexOf(`\n  ${name}:\n`); const rest = ci.slice(i + 1); const j = rest.search(/\n {2}[a-z0-9_]+:\n/); return rest.slice(0, j); };
  assert.match(job('changes'), /node scripts\/ci-affected-tests\.mjs > affected\.txt/);
  assert.match(job('changes'), /continue-on-error: true/);
  assert.match(job('changes'), /unit_selection: \$\{\{ steps\.affected\.outputs\.unit_selection \|\| 'all' \}\}/);
  assert.match(job('changes'), /draft_unit_selection: \$\{\{ steps\.affected\.outputs\.draft_unit_selection \|\| 'all' \}\}/);
  assert.match(job('changes'), /draft_unit_shard_count: \$\{\{ steps\.affected\.outputs\.draft_unit_shard_count \|\| '4' \}\}/);
  for (const name of ['timezones', 'currencies']) {
    assert.match(job(name), /needs\.changes\.outputs\.unit_selection != 'none'/, name);
    assert.match(job(name), /shard: \$\{\{ fromJSON\(needs\.changes\.outputs\.unit_shards\) \}\}/, name);
    assert.match(job(name), /UNIT_FILES: \$\{\{ needs\.changes\.outputs\.unit_files \}\}/, name);
  }
  // The unit job uses the draft selection only in the draft tier; ready, push main and full still run all four shards and coverage.
  const unit = job('unit');
  assert.match(unit, /tier != 'draft' \|\| needs\.changes\.outputs\.draft_unit_selection != 'none'/);
  assert.match(unit, /fromJSON\(needs\.changes\.outputs\.tier == 'draft' && needs\.changes\.outputs\.draft_unit_shards \|\| '\[1,2,3,4\]'\)/);
  assert.match(unit, /DRAFT_UNIT_FILES: \$\{\{ needs\.changes\.outputs\.draft_unit_files \}\}/);
  assert.match(unit, /\[ "\$TIER" = draft \] && \[ "\$DRAFT_UNIT_SELECTION" = some \]/);
  // The shard denominator comes from the list length, in the job name and in TEST_SHARD, and the log says how many files ran.
  const shardCount = String.raw`\$\{\{ needs\.changes\.outputs\.tier == 'draft' && needs\.changes\.outputs\.draft_unit_shard_count \|\| 4 \}\}`;
  assert.match(unit, new RegExp(String.raw`name: Unit tests \$\{\{ needs\.changes\.outputs\.tier == 'draft' && '\(draft\) ' \|\| '' \}\}\$\{\{ matrix\.shard \}\}/` + shardCount));
  assert.match(unit, new RegExp(String.raw`TEST_SHARD: \$\{\{ matrix\.shard \}\}/` + shardCount));
  assert.doesNotMatch(unit, /matrix\.shard \}\}\/4/, 'no hard-coded /4 in the unit job');
  assert.match(unit, /echo "ran \$count of \$total files \(shard \$TEST_SHARD\)"/);
  for (const name of ['validate', 'build']) assert.doesNotMatch(job(name), /unit_files|unit_selection|draft_unit/, `${name} always runs everything`);
});

test('the draft tier adds whole-code guards and tests that name a changed file, and fails closed', () => {
  const DRAFT_FILES = {
    ...FILES,
    'src/tests/guard.test.ts': `import { readdirSync } from 'node:fs';\nreaddirSync('src');`,
    'src/tests/helpers/scan.ts': `import fs from 'node:fs';\nexport const files = () => fs.readdirSync('src');`,
    'src/tests/helper-user.test.ts': `import { files } from './helpers/scan';\nexport const count = files().length;`,
    'src/lib/posting.ts': `export const post = () => 1;`,
    'src/tests/posting-rules.test.ts': `const source = require('node:fs').readFileSync('src/lib/posting.ts', 'utf8');\nexport const ok = source.length > 0;`,
  };
  const draftFiles = Object.keys(DRAFT_FILES);
  const readDraft = f => DRAFT_FILES[f];
  const pickDraft = changes => selectDraftUnitTests(ts, changes, draftFiles, readDraft, true);
  const changed = pickDraft([M('src/lib/money.ts')]);
  assert.equal(changed.selection, 'some');
  assert.ok(changed.tests.includes('src/tests/guard.test.ts'), 'whole-code guards always run');
  assert.ok(changed.tests.includes('src/tests/money.test.ts'), 'import-reached test runs');
  assert.deepEqual(pickDraft([M('src/lib/posting.ts')]).tests.includes('src/tests/posting-rules.test.ts'), true, 'a test naming the changed file runs');
  // Setup changes, deletions and unreadable diffs fail closed to the whole suite.
  assert.equal(pickDraft([M('package.json')]).selection, 'all');
  assert.equal(pickDraft([{ status: 'D', path: 'src/lib/money.ts' }]).selection, 'all');
  assert.equal(pickDraft([]).selection, 'all');
  // A browser-spec-only change still selects the whole-code guards (including the browser wait guard).
  const specOnly = pickDraft([M('e2e/reports.spec.ts')]);
  assert.equal(specOnly.selection, 'some');
  assert.ok(specOnly.tests.includes('src/tests/guard.test.ts'));
  assert.ok(specOnly.tests.includes('src/tests/helper-user.test.ts'), 'a test importing a repo-scanning helper runs');
  assert.deepEqual(draftOutputLines({ selection: 'some', tests: ['a', 'b'] }), ['draft_unit_selection=some', 'draft_unit_files=a b', 'draft_unit_shards=[1]', 'draft_unit_shard_count=1']);
  const many = Array.from({ length: ONE_SHARD_MAX + 1 }, (_, i) => `t${i}`);
  assert.equal(draftOutputLines({ selection: 'some', tests: many })[2], 'draft_unit_shards=[1,2]');
  assert.equal(draftOutputLines({ selection: 'some', tests: many })[3], 'draft_unit_shard_count=2');
  assert.equal(draftOutputLines({ selection: 'all', tests: [] })[2], 'draft_unit_shards=[1,2,3,4]');
  assert.equal(draftOutputLines({ selection: 'all', tests: [] })[3], 'draft_unit_shard_count=4');
  assert.equal(draftOutputLines({ selection: 'none', tests: [] })[2], 'draft_unit_shards=[1]');
  assert.equal(draftOutputLines({ selection: 'none', tests: [] })[3], 'draft_unit_shard_count=1');
});

test('draft shard labels follow the shard list length: one shard is 1/1, two are 1/2 and 2/2', () => {
  const label = (shard, lines) => `(draft) ${shard}/${lines.find(line => line.startsWith('draft_unit_shard_count=')).split('=')[1]}`;
  const one = draftOutputLines({ selection: 'some', tests: ['a', 'b'] });
  assert.deepEqual([1].map(shard => label(shard, one)), ['(draft) 1/1']);
  const two = draftOutputLines({ selection: 'some', tests: Array.from({ length: ONE_SHARD_MAX + 1 }, (_, i) => `t${i}`) });
  assert.deepEqual([1, 2].map(shard => label(shard, two)), ['(draft) 1/2', '(draft) 2/2']);
});

test('a data file selects the code that reads it, through its name or its folders', () => {
  const DATA_FILES = {
    'src/lib/budget.ts': `import limits from '../../perf/budgets.json';\nexport const limit = limits.x;`,
    'src/lib/import/quickbooks/parse.ts': `export const parse = (s: string) => s;`,
    'src/lib/help.ts': `// see perf/ and the quickbooks importer\nexport const h = 1;`,
    'src/tests/budget.test.ts': `import { limit } from '../lib/budget';`,
    'src/tests/qbo.test.ts': `import { parse } from '../lib/import/quickbooks/parse';\nreadFileSync(join(dir, 'fixtures', 'quickbooks', 'classes.csv'));`,
    'src/tests/corpus.test.ts': `for (const f of readdirSync(new URL('./fixtures/', import.meta.url))) read(f);`,
    'src/tests/rows.test.ts': `import { rows } from './fixtures/rows';`,
    'src/tests/fixtures/rows.ts': `export const rows = [];`,
    'src/tests/help.test.ts': `import { h } from '../lib/help';`,
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`src/tests/z${i}.test.ts`, `export const n = ${i};`])),
  };
  const dataFiles = Object.keys(DATA_FILES);
  const readData = f => DATA_FILES[f];
  const select = changes => selectUnitTests(ts, changes, dataFiles, readData);
  // a JSON import is a read, and whatever imports the reader is reached
  assert.deepEqual(select([M('perf/budgets.json')]).tests, ['src/tests/budget.test.ts']);
  // a fixture: the test that names it, and the test that lists every fixture; not the module folder of the
  // same name, not a test that only imports a fixture module, not a comment that says "quickbooks"
  assert.deepEqual(select([M('src/tests/fixtures/quickbooks/classes.csv')]).tests, ['src/tests/corpus.test.ts', 'src/tests/qbo.test.ts']);
  assert.deepEqual(dataReaders('src/tests/fixtures/quickbooks/classes.csv', dataFiles, readData), ['src/tests/qbo.test.ts', 'src/tests/corpus.test.ts']);
  // a new or deleted fixture is found the same way
  assert.deepEqual(select([{ status: 'D', path: 'src/tests/fixtures/quickbooks/old.csv' }]).tests, ['src/tests/corpus.test.ts', 'src/tests/qbo.test.ts']);
  // a data file nothing names runs everything
  assert.equal(select([M('perf/nobody.json')]).selection, 'all');
  // setup files are never followed: they change how everything builds or what every database test sees
  for (const setup of ['package.json', 'package-lock.json', 'tsconfig.app.json', 'vercel.json', '.npmrc', '.github/labels.yml', 'supabase/seed.sql']) {
    assert.equal(select([M(setup)]).selection, 'all', setup);
  }
});
