import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { ONE_SHARD_MAX, outputLines, parseNameStatus, runtimeImports, selectUnitTests } from './ci-affected-tests.mjs';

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
    [[M('src/data/rates.json')], /not code/],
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

test('the workflow wires the selection into the time-zone and currency runs, and nothing else', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = name => { const i = ci.indexOf(`\n  ${name}:\n`); const rest = ci.slice(i + 1); const j = rest.search(/\n {2}[a-z0-9_]+:\n/); return rest.slice(0, j); };
  assert.match(job('changes'), /node scripts\/ci-affected-tests\.mjs > affected\.txt/);
  assert.match(job('changes'), /continue-on-error: true/);
  assert.match(job('changes'), /unit_selection: \$\{\{ steps\.affected\.outputs\.unit_selection \|\| 'all' \}\}/);
  for (const name of ['timezones', 'currencies']) {
    assert.match(job(name), /needs\.changes\.outputs\.unit_selection != 'none'/, name);
    assert.match(job(name), /shard: \$\{\{ fromJSON\(needs\.changes\.outputs\.unit_shards\) \}\}/, name);
    assert.match(job(name), /UNIT_FILES: \$\{\{ needs\.changes\.outputs\.unit_files \}\}/, name);
  }
  for (const name of ['unit', 'validate', 'build']) assert.doesNotMatch(job(name), /unit_files|unit_selection/, `${name} always runs everything`);
});
