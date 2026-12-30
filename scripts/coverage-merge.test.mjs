import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderGates, folderReport, folderTotals, parseLcov, repoPath, totals } from './coverage-merge.mjs';

// Two shards loaded the same file: a line, branch or function counts as covered when either shard covered it.
const shard1 = `TN:
SF:src/a.ts
FN:1,f
FN:5,(anonymous)
FN:9,(anonymous)
FNDA:1,f
FNDA:0,(anonymous)
FNDA:0,(anonymous)
BRDA:2,0,0,1
BRDA:2,0,1,0
DA:1,1
DA:2,1
DA:3,0
DA:5,0
LF:10
end_of_record
`;
const shard2 = `TN:
SF:src/a.ts
FN:1,f
FN:5,(anonymous)
FN:9,(anonymous)
FNDA:0,f
FNDA:0,(anonymous)
FNDA:2,(anonymous)
BRDA:2,0,0,0
BRDA:2,0,1,-
DA:1,0
DA:2,0
DA:3,4
DA:5,0
LF:10
end_of_record
SF:src/b.ts
FNDA:1,g
DA:1,1
LF:1
end_of_record
`;

test('a shard alone: lines without a DA record count as covered, as Node counts them', () => {
  const t = totals(parseLcov(shard1));
  assert.deepEqual([t.lines.covered, t.lines.total], [8, 10], '10 lines, 2 with zero hits');
  assert.deepEqual([t.branches.covered, t.branches.total], [1, 2]);
  assert.deepEqual([t.functions.covered, t.functions.total], [1, 3]);
});

test('merged: covered in any shard is covered; the two anonymous functions stay two', () => {
  const files = parseLcov(shard2, parseLcov(shard1));
  const t = totals(files);
  assert.deepEqual([t.lines.covered, t.lines.total], [9 + 1, 11], 'only line 5 uncovered; b.ts adds one covered line');
  assert.deepEqual([t.branches.covered, t.branches.total], [1, 2], "'-' (never reached) is not covered");
  assert.deepEqual([t.functions.covered, t.functions.total], [3, 4], 'f from shard 1, the second anonymous from shard 2, g');
});

test('the thresholds in "coverage:gate" are the same as the single run\'s in "test:cov"', async () => {
  const { default: pkg } = await import('../package.json', { with: { type: 'json' } });
  for (const kind of ['lines', 'branches', 'functions']) {
    const single = new RegExp(`--test-coverage-${kind}=(\\d+)`).exec(pkg.scripts['test:cov'])?.[1];
    const gate = new RegExp(`--${kind}=(\\d+)`).exec(pkg.scripts['coverage:gate'])?.[1];
    assert.ok(single, `test:cov sets ${kind}`);
    assert.equal(gate, single, `${kind}: coverage:gate ${gate} vs test:cov ${single}`);
  }
});

test('the same branch numbered differently in two shards is one branch (Node numbers blocks per run)', () => {
  // shard A ran the function on line 21; shard B did not, so its line-22 branch got block number 2 instead of 3
  const a = 'SF:src/c.ts\nBRDA:1,0,0,5\nBRDA:21,2,0,0\nBRDA:22,3,0,0\nBRDA:22,3,1,4\nend_of_record\n';
  const b = 'SF:src/c.ts\nBRDA:1,0,0,5\nBRDA:22,2,0,7\nBRDA:22,2,1,0\nend_of_record\n';
  const t = totals(parseLcov(b, parseLcov(a)));
  assert.deepEqual([t.branches.covered, t.branches.total], [3, 4], 'lines 1, 21, 22 (two branches): both of line 22 covered across the shards');
});

// D-40: coverage per folder. Worked by hand: tax/a.ts 10 lines, 2 uncovered; tax/il/b.ts 10 lines, 0 uncovered;
// rules/c.ts 4 lines, 2 uncovered. src/lib/tax = 18/20 = 90%; src/lib/tax/il = 100%; src/lib/rules = 2/4 = 50%;
// src/lib = 20/24 = 83.33%.
const folders = `SF:/home/runner/work/ledgerflow/ledgerflow/src/lib/tax/a.ts
DA:1,1
DA:2,0
DA:3,0
LF:10
end_of_record
SF:/home/runner/work/ledgerflow/ledgerflow/src/lib/tax/il/b.ts
DA:1,3
LF:10
end_of_record
SF:src/lib/rules/c.ts
DA:1,1
DA:2,0
DA:3,1
DA:4,0
LF:4
end_of_record
`;

test('D-40: a source path as the repository names it, from any checkout directory', () => {
  assert.equal(repoPath('/home/runner/work/ledgerflow/ledgerflow/src/lib/tax/a.ts', '/home/runner/work/ledgerflow/ledgerflow'), 'src/lib/tax/a.ts');
  assert.equal(repoPath('/somewhere/else/src/lib/tax/a.ts', '/home/user/ledgerflow'), 'src/lib/tax/a.ts');
  assert.equal(repoPath('src/lib/rules/c.ts', '/x'), 'src/lib/rules/c.ts');
});

test('D-40: every folder counts its own files and everything under it', () => {
  const rows = folderTotals(parseLcov(folders), '/home/runner/work/ledgerflow/ledgerflow');
  const lines = Object.fromEntries(rows.map(row => [row.folder, [row.files, row.lines.covered, row.lines.total]]));
  assert.deepEqual(lines, {
    src: [3, 20, 24],
    'src/lib': [3, 20, 24],
    'src/lib/rules': [1, 2, 4],
    'src/lib/tax': [2, 18, 20],
    'src/lib/tax/il': [1, 10, 10],
  });
  assert.equal(rows.find(row => row.folder === 'src/lib')?.lines.pct.toFixed(2), '83.33');
  const md = folderReport(rows);
  assert.match(md, /^\| Folder \| Files \| Lines \| Branches \| Functions \|/);
  assert.match(md, /\| src\/lib\/tax \| 2 \| 90\.00% \(18\/20\) \|/);
});

test('D-40: a folder gate passes at its threshold, fails under it, and fails when the folder has no file', () => {
  const rows = folderTotals(parseLcov(folders), '/home/runner/work/ledgerflow/ledgerflow');
  assert.deepEqual(folderGates(rows, [{ folder: 'src/lib/tax', min: 90 }, { folder: 'src/lib/rules', min: 90 }, { folder: 'src/lib/moved', min: 90 }])
    .map(g => [g.folder, g.ok, g.files]), [['src/lib/tax', true, 2], ['src/lib/rules', false, 1], ['src/lib/moved', false, 0]]);
});

test('D-40: the command writes the report and exits 1 for a folder under its threshold', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-cov-'));
  const lcov = path.join(dir, 'shard-1.lcov');
  fs.writeFileSync(lcov, folders);
  const script = path.resolve('scripts/coverage-merge.mjs');
  const run = (...args) => {
    try { return { code: 0, out: execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' }) }; } catch (error) { return { code: error.status, out: String(error.stdout) }; }
  };
  const pass = run(`--report=${path.join(dir, 'folders')}`, '--folder=src/lib/tax:90', lcov);
  assert.equal(pass.code, 0, pass.out);
  assert.ok(fs.readFileSync(path.join(dir, 'folders.md'), 'utf8').includes('| src/lib/tax/il | 1 | 100.00% (10/10) |'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'folders.json'), 'utf8')).length, 5);
  const fail = run('--folder=src/lib/rules:90', lcov);
  assert.equal(fail.code, 1);
  assert.match(fail.out, /src\/lib\/rules: lines 50\.00% over 1 file\(s\)  threshold 90%  ✖ BELOW/);
});

test('D-40: the CI gate keeps the per-folder report and the tax and rules folder gates', async () => {
  const pkg = JSON.parse(await import('node:fs').then(fs => fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')));
  const gate = pkg.scripts['coverage:gate'];
  assert.match(gate, /--report=coverage\/folders(\s|$)/);
  for (const folder of ['src/lib/tax', 'src/areas/tax/domain/tax', 'src/lib/rules']) assert.match(gate, new RegExp(`--folder=${folder}:\\d+`), folder);
  const ci = (await import('node:fs')).readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /coverage\/folders\.md >> "\$GITHUB_STEP_SUMMARY"/);
  assert.match(ci, /name: coverage-per-folder/);
});
