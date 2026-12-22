import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summariseReport, annotationFor } from './ci-hang-snapshot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('names the test file and the top JavaScript frame of a report', () => {
  const summary = summariseReport({
    header: { processId: 42, commandLine: ['node', '--import', 'tsx', 'src/tests/budgets-inline.test.tsx'] },
    javascriptStack: { message: 'Error [ERR_SYNTHETIC]', stack: ['at spin (file:///x/a.ts:3:5)', 'at run (file:///x/b.ts:9:1)'] },
  });
  assert.equal(summary.pid, 42);
  assert.equal(summary.testFile, 'src/tests/budgets-inline.test.tsx');
  assert.deepEqual(summary.frames, ['at spin (file:///x/a.ts:3:5)', 'at run (file:///x/b.ts:9:1)']);
  assert.equal(
    annotationFor(summary),
    '::error file=src/tests/budgets-inline.test.tsx,title=Unit shard hang snapshot (H-31)::process 42 stuck at: at spin (file:///x/a.ts:3:5)'
  );
});

test('a report with no test file or stack still gives one readable line', () => {
  const summary = summariseReport({});
  assert.equal(summary.testFile, null);
  assert.match(annotationFor(summary), /^::error title=Unit shard hang snapshot \(H-31\)::process \? stuck at: /);
});

test('escapes newlines and percent signs so one annotation stays one line', () => {
  const line = annotationFor({ pid: 1, testFile: null, command: '', message: '', frames: ['a\nb 100%'] });
  assert.equal(line.split('\n').length, 1);
  assert.match(line, /a%0Ab 100%25$/);
});

async function snapshotOf(script) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-hang-'));
  const env = { ...process.env, NODE_OPTIONS: `--report-on-signal --report-signal=SIGUSR2 --report-directory=${dir}` };
  const child = spawn(process.execPath, ['-e', script, 'stuck.test.mjs'], { env, stdio: 'ignore' });
  try {
    await new Promise(resolve => setTimeout(resolve, 700));
    const snapshot = spawn(process.execPath, [path.join(here, 'ci-hang-snapshot.mjs'), '0.01', String(process.pid)], {
      env: { ...process.env, LF_HANG_REPORT_DIR: dir },
    });
    let out = '';
    snapshot.stdout.on('data', chunk => (out += chunk));
    await new Promise(resolve => snapshot.on('close', resolve));
    return out;
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an idle stuck process reports its stack and the timer it waits on', { timeout: 60_000 }, async () => {
  const out = await snapshotOf('setInterval(() => {}, 60_000)');
  assert.match(out, /asking 1 Node processes/);
  assert.match(out, /Unit shard hang snapshot \(H-31\)::process \d+ stuck at: /);
  assert.match(out, /waiting on: timer/);
});

test('a process in a busy loop is named as one, and only processes under the root are asked', { timeout: 60_000 }, async () => {
  const out = await snapshotOf('function spinForever() { for (;;) {} } spinForever()');
  assert.match(out, /asking 1 Node processes/);
  assert.match(out, /process \d+ wrote no report: it is running synchronous code that never yields/);
});
