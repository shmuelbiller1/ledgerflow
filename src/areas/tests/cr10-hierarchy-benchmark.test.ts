import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const command = (args: string[], url: string) => spawnSync(process.execPath, ['--import', 'tsx', 'perf/cr10-hierarchy-benchmark.ts', ...args], {
  env: { ...process.env, NODE_ENV: 'test', LF_TEST_DATABASE_URL: url }, encoding: 'utf8', timeout: 120_000,
});

test('hierarchy benchmark rejects unsafe workloads before opening the database', () => {
  const url = 'postgresql://postgres@127.0.0.1:1/disposable';
  for (const args of [['101', '500', '3', '1'], ['1000', '1001', '3', '1'], ['10', '20', '33', '1'], ['10', '20', '3', '4']]) {
    const result = command(args, url);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Safety limit/);
  }
  const remote = command(['10', '20', '3', '1'], 'postgresql://postgres@remote.invalid/test');
  assert.notEqual(remote.status, 0);
  assert.match(remote.stderr, /disposable loopback/);
});

test('hierarchy benchmark checks matched figures, refused unknowns and tenant access on a disposable database',
  { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, () => {
    const url = new URL(process.env.LF_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires disposable loopback database');
    const result = command(['10', '21', '3', '1'], url.toString());
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout.trim());
    assert.equal(output.workload, 'hierarchy-filtered-pl');
    assert.equal(output.matchedEntries, 11);
    assert.equal(output.entries, 21);
    assert.equal(output.depth, 3);
  });
