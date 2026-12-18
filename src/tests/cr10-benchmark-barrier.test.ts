import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { waitForCr10Barrier } from '../../perf/cr10-barrier';

test('local benchmark barrier waits for all three participants, rejects reuse and times out', async t => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const directory = await mkdtemp(join(tmpdir(), 'cr10-barrier-'));
  const other = await mkdtemp(join(tmpdir(), 'cr10-barrier-'));
  t.after(async () => { process.env.NODE_ENV = previous; await rm(directory, { recursive: true, force: true }); await rm(other, { recursive: true, force: true }); });
  let released = false;
  const first = waitForCr10Barrier('report', directory, 3000).then(() => { released = true; });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(released, false);
  await Promise.all([first, waitForCr10Barrier('posting', directory, 3000), waitForCr10Barrier('import', directory, 3000)]);
  assert.equal(released, true);
  await assert.rejects(waitForCr10Barrier('report', directory, 100));
  await assert.rejects(waitForCr10Barrier('report', other, 80), /timed out/);
  await assert.rejects(waitForCr10Barrier('unknown', other, 80), /Invalid/);
});
