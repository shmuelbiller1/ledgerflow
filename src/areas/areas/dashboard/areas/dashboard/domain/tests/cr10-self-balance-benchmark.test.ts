import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const run = (args: string[], url: string) => spawnSync(process.execPath, ['--import', 'tsx', 'perf/cr10-self-balance-benchmark.ts', ...args], {
  env: { ...process.env, NODE_ENV: 'test', LF_TEST_DATABASE_URL: url }, encoding: 'utf8', timeout: 120_000,
});

test('generated-clearing-lines benchmark rejects nonlocal or oversized fixtures before connecting', () => {
  const local = 'postgresql://postgres@127.0.0.1:1/disposable';
  for (const args of [['5001', '10'], ['10', '1001'], ['0', '10'], ['1.5', '1']]) {
    const result = run(args, local);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Safety limit/);
  }
  const remote = run(['10', '5'], 'postgresql://postgres@remote.invalid/test');
  assert.notEqual(remote.status, 0);
  assert.match(remote.stderr, /disposable loopback/);
});

test('generated-clearing-lines fixture checks per-value nets and exact reports on local PostgreSQL',
  { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, () => {
    const url = new URL(process.env.LF_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires disposable loopback database');
    const result = run(['11', '3'], url.toString());
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout.trim());
    assert.equal(output.workload, 'generated-self-balancing-lines');
    assert.equal(output.entries, 11);
    assert.equal(output.generatedLines, 22);
    assert.equal(output.valuePairs, 3);
  });
