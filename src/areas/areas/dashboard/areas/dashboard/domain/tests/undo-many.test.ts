/** OR-4: undoing everything one agent recorded alone on one day: one undo for each record, and one refusal does not stop the rest. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { undoableOnce, undoMany } from '../lib/undoMany';
import { ServerCommandError } from '../lib/runCommand';
import type { WhoRow } from '../lib/whoDidWhat';

const row = (id: string, command = 'journal.reverse', input: Record<string, unknown> = { id }): WhoRow => ({ id, at: '2026-12-10T03:00:00.000Z', who: 'self', action: 'X', text: id, undo: { command, input } });
const closed = new ServerCommandError(409, 'That month is closed.');

test('a payment told on two rows is undone once, and a row with nothing to undo is left out', () => {
  const twice = [row('a', 'payment.void', { paymentId: 'p1' }), row('b', 'payment.void', { paymentId: 'p1' }), row('c'), { ...row('d'), undo: undefined }];
  assert.deepEqual(undoableOnce(twice).map(r => r.id), ['a', 'c']);
});

test('a day goes on after a refusal and counts what stayed; a draft ends there', async () => {
  const rows = ['a', 'b', 'c'].map(id => row(id));
  const tried: string[] = []; const seen: number[] = [];
  const undo = async (r: WhoRow) => { tried.push(r.id); if (r.id === 'b') throw closed; };
  assert.deepEqual(await undoMany(rows, undo, { keepGoing: true, onDone: n => seen.push(n) }), { done: 2, stayed: 1, reason: closed, stoppedEarly: false });
  assert.deepEqual([tried, seen], [['a', 'b', 'c'], [1, 2, 3]]);
  tried.length = 0;
  assert.deepEqual(await undoMany(rows, undo, { keepGoing: false }), { done: 1, stayed: 2, reason: closed, stoppedEarly: true });
  assert.deepEqual(tried, ['a', 'b']);
});

test('a lost connection or an ended sign-in ends it at once, so nothing is hammered', async () => {
  for (const lost of [new TypeError('Failed to fetch'), new ServerCommandError(401, 'Sign in again'), new ServerCommandError(503, 'Busy'), new ServerCommandError(408, 'No answer in time')]) {
    let tries = 0;
    const result = await undoMany([row('a'), row('b')], async () => { tries++; throw lost; }, { keepGoing: true });
    assert.deepEqual([tries, result.done, result.stayed, result.reason], [1, 0, 2, lost]);
  }
});

test('when the server asks to slow down it waits that long and tries the same one again; a very long wait is told instead', async () => {
  const waits: number[] = []; const tried: string[] = [];
  let busy = true;
  const undo = async (r: WhoRow) => { tried.push(r.id); if (r.id === 'b' && busy) { busy = false; throw new ServerCommandError(429, 'Too many', undefined, false, '7'); } };
  const result = await undoMany([row('a'), row('b')], undo, { keepGoing: true, wait: async s => { waits.push(s); } });
  assert.deepEqual([result.done, result.stayed, waits, tried], [2, 0, [7], ['a', 'b', 'b']]);
  const long = await undoMany([row('a'), row('b')], async () => { throw new ServerCommandError(429, 'Too many', undefined, false, '800'); }, { keepGoing: true, wait: async s => { waits.push(s); } });
  assert.deepEqual([long.done, long.stayed, long.stoppedEarly, waits], [0, 2, true, [7]]);
});

test('no answer after an earlier refusal: the person is told about the answer that never came', async () => {
  const late = new ServerCommandError(408, 'No answer in time'); const answers = [closed, late];
  const result = await undoMany(['a', 'b', 'c'].map(id => row(id)), async () => { throw answers.shift(); }, { keepGoing: true });
  assert.deepEqual(result, { done: 0, stayed: 3, reason: late, stoppedEarly: true });
});
