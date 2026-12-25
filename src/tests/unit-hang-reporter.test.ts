import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import unitHangReporter, { entryKey, unitLongRunningAnnotations } from '../../scripts/unit-hang-reporter.mjs';

test('CI-HANG: unitLongRunningAnnotations announces each overdue test once, escapes workflow data, and rejects external paths', () => {
  const announced = new Set<string>();
  const active = [
    {
      key: entryKey({ file: '/repo/src/tests/a,b:c.test.ts', line: 12, column: 1, nesting: 0, name: 'bad\n::error::% name' }),
      name: 'bad\n::error::% name',
      file: '/repo/src/tests/a,b:c.test.ts',
      nesting: 0,
      startedAt: 0,
    },
  ];

  assert.deepEqual(unitLongRunningAnnotations(active, 179_999, 180_000, announced, '/repo'), []);
  assert.deepEqual(unitLongRunningAnnotations(active, 180_000, 180_000, announced, '/repo'), [
    '::error file=src/tests/a%2Cb%3Ac.test.ts,title=Long-running unit test::bad%0A::error::%25 name has been running for 3 minutes',
  ]);
  // Re-polling the same attempt does not spam duplicate annotations.
  assert.deepEqual(unitLongRunningAnnotations(active, 240_000, 180_000, announced, '/repo'), []);

  // External paths never leak into `file=...` workflow properties.
  active[0].startedAt = 1;
  active[0].file = '/outside/secret.test.ts';
  const outside = unitLongRunningAnnotations(active, 180_001, 180_000, announced, '/repo');
  assert.equal(outside.length, 1);
  assert.match(outside[0], /^::error title=Long-running unit test::/);
});

test('CI-HANG: unitHangReporter yields a live annotation while source emits zero events during a silent hang', async () => {
  const prevLimit = process.env.UNIT_HANG_LIMIT_MS;
  const prevPoll = process.env.UNIT_HANG_POLL_MS;
  process.env.UNIT_HANG_LIMIT_MS = '60';
  process.env.UNIT_HANG_POLL_MS = '15';

  try {
    let releaseRest: (() => void) | null = null;
    // Simulate a real hung handle (open socket/timer/child process) keeping the event loop alive while source is silent.
    const keepAlive = setInterval(() => {}, 1_000);
    const targetFile = path.join(process.cwd(), 'src/tests/simulated-silent-hang.test.ts');
    async function* frozenSource() {
      yield {
        type: 'test:start',
        data: { file: targetFile, line: 4, column: 1, nesting: 0, name: 'silent deadlock case' },
      };
      await new Promise<void>(resolve => {
        releaseRest = () => {
          clearInterval(keepAlive);
          resolve();
        };
      });
      yield {
        type: 'test:pass',
        data: { file: targetFile, line: 4, column: 1, nesting: 0, name: 'silent deadlock case' },
      };
    }

    const gen = unitHangReporter(frozenSource());
    try {
      const firstChunk = await gen.next();
      assert.equal(firstChunk.done, false);
      assert.match(
        String(firstChunk.value),
        /^::error file=src\/tests\/simulated-silent-hang\.test\.ts,title=Long-running unit test::silent deadlock case has been running for \d+ seconds?\n$/,
      );

      (releaseRest as (() => void) | null)?.();
      const rest: string[] = [];
      for await (const item of gen) rest.push(String(item));
      assert.deepEqual(rest, []);
    } finally {
      clearInterval(keepAlive);
    }
  } finally {
    if (prevLimit === undefined) delete process.env.UNIT_HANG_LIMIT_MS; else process.env.UNIT_HANG_LIMIT_MS = prevLimit;
    if (prevPoll === undefined) delete process.env.UNIT_HANG_POLL_MS; else process.env.UNIT_HANG_POLL_MS = prevPoll;
  }
});

test('CI-HANG: tsx --test multi-reporter mode preserves spec stdout and emits live hang annotation on stderr', () => {
  fs.mkdirSync(path.join(process.cwd(), 'test-results'), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'test-results', 'lf-unit-hang-'));
  const fixturePath = path.join(tmpDir, 'slow-case.test.mjs');
  fs.writeFileSync(
    fixturePath,
    `import test from 'node:test';\ntest('deliberately slow unit case', async () => { await new Promise(r => setTimeout(r, 120)); });\n`,
    'utf8',
  );

  try {
    const res = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-reporter=spec',
        '--test-reporter-destination=stdout',
        '--test-reporter=./scripts/unit-hang-reporter.mjs',
        '--test-reporter-destination=stderr',
        fixturePath,
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          NODE_TEST_CONTEXT: undefined,
          NODE_OPTIONS: undefined,
          UNIT_HANG_LIMIT_MS: '40',
          UNIT_HANG_POLL_MS: '15',
        },
      },
    );

    assert.equal(res.status, 0, `expected exit 0, got stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.match(res.stdout, /deliberately slow unit case/);
    assert.match(
      res.stderr,
      /::error file=test-results\/lf-unit-hang-[^,]+,title=Long-running unit test::.* has been running for /,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('helpers/dom neutralizes RealtimeChannel subscribe and 50s _pendingDisconnectTimer so workers exit immediately (CI-HANG)', async () => {
  await import('./helpers/dom');
  const { RealtimeClient } = await import('@supabase/realtime-js');

  const client = new RealtimeClient('wss://ledgerflow-test.invalid/realtime/v1', {
    params: { apikey: 'test-anon-key' },
  });
  const channel = client.channel('lf-test-hang-guard').subscribe();
  assert.equal(client.getChannels().length, 1);

  const status = await client.removeChannel(channel);
  assert.equal(status, 'ok');
  assert.equal(client.getChannels().length, 0);
  assert.equal(
    (client as unknown as { _pendingDisconnectTimer?: unknown })._pendingDisconnectTimer ?? null,
    null,
  );
});

test('CI-HANG: test commands load tsx inside the test process, not through a helper thread (H-31)', () => {
  // `tsx --test` starts a loader thread in every test file. Now and then the finished
  // file waits for that thread forever at exit. `node --import tsx --test` runs the same tests without it.
  for (const file of ['package.json', 'scripts/d1-admin-grant-matrix-ci.mjs', ...fs.readdirSync('.github/workflows').map(name => `.github/workflows/${name}`)]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /(?<!--import )tsx --test|tsx\/dist\/cli/, `${file}: use node --import tsx --test`);
  }
});

test('H-31: every test command turns Node 24 background compiling off with --no-concurrent-sparkplug', () => {
  // Node 24 compiles on a helper thread (ConcurrentBaselineCompiler). When that thread needs memory
  // cleaned up while the main thread is already closing the process, each waits for the other forever.
  // The flag keeps the compiling on the main thread, and the runner passes it to each test file's process.
  const workflows = fs.readdirSync('.github/workflows').map(name => `.github/workflows/${name}`);
  for (const file of ['package.json', 'scripts/d1-admin-grant-matrix-ci.mjs', 'scripts/ready.mjs', 'scripts/play.mjs', ...workflows]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /(?<!--no-concurrent-sparkplug )--import tsx --test|(?<!'--no-concurrent-sparkplug', )'--import', 'tsx', '--test'/, `${file}: use node --no-concurrent-sparkplug --import tsx --test`);
    if (!workflows.includes(file)) continue;
    for (const line of text.split('\n')) {
      if (line.trim().startsWith('#')) continue;
      if (!/node\s+(?:--\S+\s+)*--test\b/.test(line)) continue;
      assert.match(line, /--no-concurrent-sparkplug\b/, `${file}: plain node --test runs also need --no-concurrent-sparkplug: ${line.trim()}`);
    }
  }
});
