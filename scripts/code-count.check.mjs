/** The check of the counter. It runs before each count (`code-count.yml`), not in CI: no pull request waits for it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addToHistory, before, chart, countPlain, kindOf, page, readScript, summarize } from './code-count.mjs';

const lines = (text, file = 'a.tsx') => readScript(file, text).code;

test('empty lines and comments do not count, a text that looks like a comment does', () => {
  assert.equal(lines("// one\n\nconst a = 1; // two\n/* three\n four */\nconst b = 'https://x.example/*';\nconst c = `a\n\n// in the text\n`;\n"), 5);
  assert.equal(lines("export const A = () => (\n  <p>\n    {/* note */}\n    It's // here\n\n    <b>x</b>\n  </p>\n);\n"), 6);
  assert.equal(lines('type T = {\n  a: 1; /** why */\n};\nif (a) {\n} else {\n}\n', 'a.ts'), 6);
  assert.equal(lines("const r = /\\/*'/g; const n = a / b; // x\n", 'a.ts'), 1);
  assert.equal(countPlain('a.sql', "-- why\nselect '--x'; /* a\n b */\n\nselect 1;\n"), 2);
  assert.equal(countPlain('a.css', "/* a */\na { background: url('/*x*/'); }\n"), 1);
});

test('live is what the entrances reach; tests, words, tools and unused code are not in it', () => {
  const file = text => readScript('x.ts', text);
  const count = summarize(new Map([
    ['src/main.tsx', file("import './a';\nconst b = import('./b.js');\n")],
    ['src/a.ts', file("import type { T } from './t';\n")],
    ['src/b.ts', file("export * from './folder';\n")],
    ['src/folder/index.ts', file('1;\n')],
    ['src/t.ts', file('export type T = 1;\n')],
    ['src/old.ts', file('1;\n2;\n')],
    ['src/tests/a.test.ts', file('1;\n')],
    ['src/locales/he/a.ts', file('1;\n')],
    ['scripts/a.mjs', file('1;\n')],
  ]));
  assert.deepEqual([count.live, count.liveFiles, count.unused, count.tests, count.tools], [6, 5, 2, 1, 1]);
  assert.deepEqual(count.unusedFiles, [['src/old.ts', 2]]);
  assert.equal(kindOf('docs/a.ts'), null);
  assert.equal(kindOf('src/generated/a.ts'), 'generated');
});

test('one point a day, and a comparison only with a figure that is old enough', () => {
  const point = (at, live) => ({ at: `${at}Z`, commit: 'c'.repeat(40), live, database: 1, tests: 1, tools: 1, generated: 1, unused: 0 });
  let history = [];
  for (const row of [point('2026-12-01T10:00:00.000', 90), point('2026-12-20T10:00:00.000', 100), point('2026-12-28T08:00:00.000', 109), point('2026-12-28T09:00:00.000', 110)]) history = addToHistory(history, row);
  assert.equal(history.length, 3);
  const now = history.at(-1).at;
  assert.deepEqual([7, 26, 30].map(days => before(history, now, days, 'live')), [100, 90, null]);
  const text = page({ ...history.at(-1), liveFiles: 1, parts: { Server: 110 }, unusedFiles: [] }, history, { at: now, commit: 'c'.repeat(40), repo: 'a/b' });
  assert.match(text, /^# 110 lines of live code/);
  assert.match(text, /\*\*Live code\*\* \| 110 \| \+10 \| \+10 \| – \|/);
  assert.doesNotMatch(chart(history) + chart(history.slice(0, 1)), /NaN/);
});
