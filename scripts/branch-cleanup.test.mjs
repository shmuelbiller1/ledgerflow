import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { branchesToRemove, deleteArguments, readFacts, settledPulls } from './branch-cleanup.mjs';

const now = Date.parse('2026-12-27T12:00:00Z');
const OLD = Date.parse('2026-12-20T00:00:00Z');
const branch = (name, sha = `${name}-1`, guarded = false) => ({ name, commit: { sha }, protected: guarded });
const pull = (number, ref, { merged = '2026-12-20T00:00:00Z', base = 'main', state = 'closed' } = {}) =>
  ({ number, state, merged_at: merged, head: { ref }, base: { ref: base } });

test('a branch goes only when its work is in main, or when it holds candidate pictures', () => {
  const fact = (sha, more = {}) => [sha, { madeAt: OLD, inMerged: false, changesNothing: false, ...more }];
  const { remove, keep } = branchesToRemove({
    now,
    branches: [branch('done'), branch('same'), branch('visual-baselines/12'), branch('visual-baselines/new-idea'), branch('main'), branch('automation/list'),
      branch('guarded', 'guarded-1', true), branch('more'), branch('unread'), branch('fresh'), branch('again'), branch('under')],
    pulls: [pull(9, 'again', { merged: null, state: 'open' }), pull(11, 'top', { merged: null, state: 'open', base: 'under' })],
    facts: new Map([fact('done-1', { inMerged: true }), fact('same-1', { changesNothing: true }), fact('visual-baselines/12-1'), fact('visual-baselines/new-idea-1'),
      ...['main-1', 'automation/list-1', 'guarded-1', 'again-1', 'under-1'].map(sha => fact(sha, { inMerged: true })),
      fact('more-1'), fact('fresh-1', { inMerged: true, madeAt: now - 3_600_000 })]),
  });
  assert.deepEqual(remove.map(({ name, why }) => [name, why]), [['done', 'inside a merged pull request'], ['same', 'joining it to main changes nothing'], ['visual-baselines/12', 'candidate pictures']]);
  assert.deepEqual(keep, {
    'may have something that main does not have': 3, 'main, protected or used by a robot': 3, 'an open pull request uses it': 2, 'changed in the last day': 1,
  });
});

test('only pull requests merged into main more than a day ago count', () => {
  const pulls = [pull(1, 'a'), pull(2, 'b', { merged: null }), pull(3, 'c', { merged: '2026-12-27T00:00:00Z' }), pull(4, 'd', { base: 'a' })];
  assert.deepEqual(settledPulls(pulls, now).map(({ number }) => number), [1]);
});

test('git tells work that is in main from work that is not', () => {
  const folder = mkdtempSync(join(tmpdir(), 'branches-'));
  try {
    const run = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: folder, encoding: 'utf8', stdio: 'pipe' }).trim();
    const save = (file, text) => { writeFileSync(join(folder, file), text); run('add', file); run('commit', '-q', '-m', text); };
    run('init', '-q', '--bare', 'far.git');
    run('init', '-q', '-b', 'main', '.');
    run('remote', 'add', 'origin', join(folder, 'far.git'));
    save('a', 'start');
    run('switch', '-q', '-c', 'part'); save('b', 'first half'); // joined into a bigger pull request
    run('switch', '-q', '-c', 'big'); save('b', 'both halves');
    run('switch', '-q', '-c', 'later'); save('c', 'added after the merge');
    run('switch', '-q', '-c', 'copied', 'main'); save('b', 'both halves');
    run('switch', '-q', '-c', 'clash', 'main'); save('b', 'something else');
    run('switch', '-q', '--orphan', 'stranger'); save('z', 'no shared history');
    run('switch', '-q', 'main'); run('merge', '-q', '--squash', 'big'); run('commit', '-q', '-m', 'squashed');
    const names = ['part', 'big', 'later', 'copied', 'clash', 'stranger'];
    run('push', '-q', 'origin', 'main', ...names, 'big:refs/pull/7/head', 'clash:refs/pull/8/head');
    const branches = names.map(name => branch(name, run('rev-parse', name)));
    const facts = readFacts({ branches, pulls: [pull(7, 'big'), pull(8, 'clash', { merged: null })], cwd: folder });
    assert.deepEqual(branches.map(({ name, commit }) => [name, facts.get(commit.sha).inMerged, facts.get(commit.sha).changesNothing]),
      [['part', true, false], ['big', true, false], ['later', false, false], ['copied', false, true], ['clash', false, false], ['stranger', false, false]]);
    assert.throws(() => readFacts({ branches: [branch('gone', 'x')], pulls: [], cwd: folder }), /fetch failed/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('git deletes what was looked at, and leaves a branch that moved since', () => {
  const folder = mkdtempSync(join(tmpdir(), 'branches-'));
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: folder, encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '--bare', 'far.git');
    git('init', '-q', '-b', 'main', '.');
    git('remote', 'add', 'origin', join(folder, 'far.git'));
    git('commit', '-q', '--allow-empty', '-m', 'one');
    const sha = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', 'main', 'main:refs/heads/still', 'main:refs/heads/moved');
    git('commit', '-q', '--allow-empty', '-m', 'two');
    git('push', '-q', 'origin', 'main:refs/heads/moved');
    const push = spawnSync('git', deleteArguments([{ name: 'still', sha }, { name: 'moved', sha }]), { cwd: folder, encoding: 'utf8' });
    assert.equal(push.status, 1);
    assert.equal((push.stdout.match(/^-\t/gm) ?? []).length, 1, push.stdout);
    assert.deepEqual(git('ls-remote', '--heads', 'origin').split('\n').map(line => line.split('refs/heads/')[1]), ['main', 'moved']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('the button only lists unless the box is ticked, and runs from main alone', () => {
  const workflow = readFileSync(new URL('../.github/workflows/branch-cleanup.yml', import.meta.url), 'utf8');
  assert.match(workflow, /on:\n {2}workflow_dispatch:\n/);
  assert.doesNotMatch(workflow, /schedule:|pull_request|\n {2}push:/);
  assert.match(workflow, /type: boolean\n\s+default: false/);
  assert.match(workflow, /if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}/);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /DELETE: \$\{\{ inputs\.delete \}\}/);
});
