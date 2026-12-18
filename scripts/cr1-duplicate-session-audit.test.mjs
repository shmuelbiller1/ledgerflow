import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { findDuplicateSessionCandidates } from './cr1-duplicate-session-audit.mjs';

const event = (id, sessionId, paymentId, outcome = 'recorded', workspaceId = 'w') => ({ id, workspaceId, sessionId, paymentId, outcome });

test('flags only multiple distinct successful payment IDs for one session, without inventing money totals', () => {
  const report = findDuplicateSessionCandidates([
    event('e2', 'session', 'payment2', 'recorded_overpaid'), event('e1', 'session', 'payment1'),
    event('e3', 'session', 'payment1'), event('e4', 'other-session', 'payment3'),
    event('e5', 'other-session', 'payment4', 'pending'), event('e6', 'no-payment', null),
    event('e7', 'session', 'payment5', 'already_processed'), event('e8', null, null, null),
  ], 'w');
  assert.equal(report.examinedRows, 8);
  assert.equal(report.successfulRows, 5);
  assert.equal(report.incompleteSuccessfulRows, 1);
  assert.equal(report.malformedRows, 1);
  assert.deepEqual(report.candidates, [{ sessionId: 'session', records: [
    { eventId: 'e1', paymentId: 'payment1' }, { eventId: 'e2', paymentId: 'payment2' }, { eventId: 'e3', paymentId: 'payment1' },
  ] }]);
  assert.doesNotMatch(JSON.stringify(report), /refundAmount|amountCents/);
});

test('refuses mixed scope and repeated or missing event identities', () => {
  assert.throws(() => findDuplicateSessionCandidates([event('e1', 's', 'p'), event('e2', 's', 'p', 'recorded', 'other')], 'w'));
  assert.throws(() => findDuplicateSessionCandidates([event('e1', 's', 'p'), event('e1', 's', 'p')], 'w'));
  assert.throws(() => findDuplicateSessionCandidates([event('', 's', 'p')], 'w'));
  assert.throws(() => findDuplicateSessionCandidates({}, 'w'));
});

test('scoped PostgreSQL exports isolate another workspace and preserve candidate records', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, async t => {
  const url = new URL(process.env.LF_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires disposable loopback database');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  const workspace = `cr1-audit-${randomUUID()}`;
  const other = `cr1-audit-${randomUUID()}`;
  t.after(async () => {
    await client.query('delete from public."stripeProcessedEvents" where workspace_id = any($1)', [[workspace, other]]);
    await client.end();
  });
  for (const row of [event(`${workspace}-e1`, 'cs_x', 'pay1', 'recorded', workspace),
    event(`${workspace}-e2`, 'cs_x', 'pay2', 'recorded_overpaid', workspace),
    event(`${other}-e1`, 'cs_x', 'other-pay', 'recorded', other)]) {
    await client.query('insert into public."stripeProcessedEvents"(id, data) values($1, $2)', [row.id, row]);
  }
  const { rows } = await client.query('select data from public."stripeProcessedEvents" where workspace_id = $1', [workspace]);
  const report = findDuplicateSessionCandidates(rows.map(row => row.data), workspace);
  assert.equal(report.candidates.length, 1);
  assert.deepEqual(report.candidates[0].records.map(record => record.paymentId), ['pay1', 'pay2']);
  assert.doesNotMatch(JSON.stringify(report), /other-pay/);
  assert.equal((await client.query('select count(*)::int as n from public."stripeProcessedEvents" where workspace_id = $1', [workspace])).rows[0].n, 2);
});


test('CLI reads a scoped stdin export and does not log sensitive session or payment IDs', async () => {
  const { spawnSync } = await import('node:child_process');
  const input = JSON.stringify({ workspaceId: 'w', events: [event('event-secret-1', 'session-secret', 'payment-secret-1'), event('event-secret-2', 'session-secret', 'payment-secret-2')] });
  const run = (...args) => spawnSync(process.execPath, ['scripts/cr1-duplicate-session-audit.mjs', ...args], { input, encoding: 'utf8' });
  const output = run();
  assert.equal(output.status, 0, output.stderr);
  assert.equal(JSON.parse(output.stdout).candidateSessions, 1);
  assert.doesNotMatch(output.stdout, /session-secret|payment-secret|event-secret/);
  assert.notEqual(run('../secret', 'w').status, 0, 'file paths are not accepted');
});
