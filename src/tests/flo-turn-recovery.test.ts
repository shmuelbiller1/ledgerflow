import test from 'node:test';
import assert from 'node:assert/strict';
import { isDroppedConnection, RECOVERY_ATTEMPTS, sendFloTurn } from '../lib/floTurn';
import { ServerCommandError, type CommandRequest } from '../lib/runCommand';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const answer = { status: 'success', answer: 'Your cash is 1,200.00 USD.' };

function fakeRun(script: Array<(r: CommandRequest<unknown>) => unknown>) {
  const calls: CommandRequest<unknown>[] = [];
  const run = async <T,>(request: CommandRequest<T>): Promise<T> => {
    calls.push(request as CommandRequest<unknown>);
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    return step(request as CommandRequest<unknown>) as T;
  };
  return { run, calls };
}
const noWait = async () => {};

test('a turn sends the question with a fresh turn id and returns the answer', async () => {
  const { run, calls } = fakeRun([() => answer]);
  assert.deepEqual(await sendFloTurn('/w/1/assistant/turn', 'cash?', { run, newId: () => ID, wait: noWait }), answer);
  assert.deepEqual(calls[0], { path: '/w/1/assistant/turn', method: 'POST', body: { question: 'cash?', turnId: ID } });
});

test('a dropped connection fetches the reply by turn id once the person is back', async () => {
  let reconnecting = 0;
  let activeNow = false;
  let waits = 0;
  const { run, calls } = fakeRun([
    () => { throw new TypeError('Failed to fetch'); },
    () => { throw new ServerCommandError(404, 'This answer is not ready yet.'); },
    () => answer,
  ]);
  const result = await sendFloTurn('/w/1/sb/2/assistant/turn', 'cash?', {
    run, newId: () => ID, onReconnecting: () => { reconnecting++; },
    wait: async () => { waits++; if (waits === 3) activeNow = true; }, active: () => activeNow,
  });
  assert.deepEqual(result, answer);
  assert.equal(reconnecting, 1);
  assert.equal(waits, 4, 'hidden or offline waits are not tries');
  assert.deepEqual(calls.slice(1).map(c => [c.path, c.method]), [[`/w/1/sb/2/assistant/turn/${ID}`, undefined], [`/w/1/sb/2/assistant/turn/${ID}`, undefined]]);
});

test('a refusal is reported at once, not retried (limits, busy, bad question)', async () => {
  const refusal = new ServerCommandError(402, 'Out of credits');
  const { run, calls } = fakeRun([() => { throw refusal; }]);
  await assert.rejects(sendFloTurn('/p', 'q', { run, newId: () => ID, wait: noWait }), refusal);
  assert.equal(calls.length, 1);
});

test('an answer cut off mid-way counts as a dropped connection; recovery gives up after its tries', async () => {
  const cut = new ServerCommandError(200, 'The answer from the server was cut off. Try again.', undefined, true);
  assert.equal(isDroppedConnection(cut), true);
  assert.equal(isDroppedConnection(new ServerCommandError(503, 'busy')), false);
  const { run, calls } = fakeRun([() => { throw cut; }, () => { throw new ServerCommandError(404, 'not ready'); }]);
  await assert.rejects(sendFloTurn('/p', 'q', { run, newId: () => ID, wait: noWait, active: () => true }), cut);
  assert.equal(calls.length, 1 + RECOVERY_ATTEMPTS);
});

test('a request deadline recovers by turn ID and waits for an in-progress claim', async () => {
  const timeout = new ServerCommandError(408, 'Check before trying again', { code: 'REQUEST_TIMEOUT_CHECK_FIRST' });
  const { run, calls } = fakeRun([
    () => { throw timeout; },
    () => { throw new ServerCommandError(409, 'in progress', { code: 'TURN_IN_PROGRESS' }); },
    () => answer,
  ]);
  assert.deepEqual(await sendFloTurn('/p', 'q', { run, newId: () => ID, wait: noWait }), answer);
  assert.deepEqual(calls.map(call => call.method ?? 'GET'), ['POST', 'GET', 'GET']);
  assert.equal(isDroppedConnection(new ServerCommandError(408, 'other', { code: 'OTHER' })), false);
});
