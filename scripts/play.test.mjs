import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askedFor, held, isLocal, playsOf, playUntil } from './play.mjs';

const plays = ['stock', 'together'];

test('the plays are found by their name', () => {
  assert.deepEqual(playsOf(['together-play-postgres.test.ts', 'money.test.ts', 'stock-play-postgres.test.ts', 'display.test.ts']), plays);
});

test('what is asked for, and a clear answer when it cannot be', () => {
  assert.deepEqual(askedFor([], plays, 1_700_000_123), { minutes: 10, only: plays, steps: 0, from: 700_000_123, together: 2 });
  assert.deepEqual(askedFor(['--minutes', '0.5', '--only', 'stock', '--from', '7', '--steps', '80'], plays, 1), { minutes: 0.5, only: ['stock'], steps: 80, from: 7, together: 2 });
  assert.throws(() => askedFor(['--only', 'bank'], plays, 1), /no play called bank. There are stock, together/);
  assert.throws(() => askedFor(['--minutes', 'long'], plays, 1), /above zero/);
  assert.throws(() => askedFor(['--together', '1.5'], plays, 1), /above zero/);
  for (const wrong of [['--hours', '1'], ['60'], ['--minutes']]) assert.throws(() => askedFor(wrong, plays, 1), /is not one of --minutes/);
});

test('only a database on this machine', () => {
  assert.equal(isLocal('postgresql://postgres:postgres@localhost:5432/test'), true);
  assert.equal(isLocal('postgresql://postgres:postgres@db.example.com:5432/test'), false);
  assert.equal(isLocal(undefined), false);
});

test('a play that was skipped, stopped or not found did not hold', () => {
  const said = (pass, fail, cancelled, skipped) => `# tests 1\n# pass ${pass}\n# fail ${fail}\n# cancelled ${cancelled}\n# skipped ${skipped}\n`;
  assert.equal(held(said(1, 0, 0, 0)), true);
  for (const other of [said(0, 0, 0, 0), said(1, 1, 0, 0), said(1, 0, 1, 0), said(1, 0, 0, 1), '']) assert.equal(held(other), false);
});

test('plays in turn, every number once, until the time is up', async () => {
  let now = 0;
  const done = await playUntil({ only: plays, from: 50, together: 2 }, 5, () => now, async ({ seed }) => { now += 1; await null; return { ok: seed !== 52 }; });
  assert.deepEqual(done.map(d => d.seed).sort((a, b) => a - b), [50, 51, 52, 53, 54]);
  assert.deepEqual(done.filter(d => !d.ok), [{ name: 'stock', seed: 52, ok: false }]);
  assert.equal(done.filter(d => d.name === 'together').length, 2);
});
