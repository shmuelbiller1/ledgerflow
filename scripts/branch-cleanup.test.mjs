import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deleteArguments, mergedBranches } from './branch-cleanup.mjs';

const repo = 'owner/books';
const now = Date.parse('2026-12-27T12:00:00Z');
const branch = (name, sha = `${name}-1`, guarded = false) => ({ name, commit: { sha }, protected: guarded });
const pull = (number, ref, { sha = `${ref}-1`, merged = '2026-12-20T00:00:00Z', base = 'main', from = repo, state = 'closed' } = {}) =>
  ({ number, state, merged_at: merged, head: { ref, sha, repo: from ? { full_name: from } : null }, base: { ref: base } });

test('only a branch whose exact commit was merged into main goes', () => {
  const { remove, keep } = mergedBranches({
    repo, now,
    branches: [branch('done'), branch('main'), branch('automation/list'), branch('guarded', 'guarded-1', true), branch('more', 'more-2'),
      branch('refused'), branch('never'), branch('fresh'), branch('again'), branch('under'), branch('sideways'), branch('fork')],
    pulls: [pull(1, 'done'), pull(2, 'main'), pull(3, 'automation/list'), pull(4, 'guarded'), pull(5, 'more'), pull(6, 'refused', { merged: null }),
      pull(7, 'fresh', { merged: '2026-12-27T00:00:00Z' }), pull(8, 'again'), pull(9, 'again', { merged: null, state: 'open' }),
      pull(10, 'under'), pull(11, 'top', { merged: null, state: 'open', base: 'under' }), pull(12, 'sideways', { base: 'under' }),
      pull(13, 'fork', { from: 'someone/books' }), pull(14, 'gone', { from: null })],
  });
  assert.deepEqual(remove, [{ name: 'done', sha: 'done-1', number: 1 }]);
  assert.deepEqual(keep, {
    'main, protected or used by a robot': 3, 'an open pull request uses it': 2,
    'not merged into main, or changed after the merge': 5, 'merged in the last day': 1,
  });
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
  assert.match(workflow, /DELETE: \$\{\{ inputs\.delete \}\}/);
});
