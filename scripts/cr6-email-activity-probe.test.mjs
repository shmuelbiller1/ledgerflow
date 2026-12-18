import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { probeEmailActivity } from './cr6-email-activity-probe.mjs';

test('email activity is workspace-scoped, UTC-month bounded, unknown-aware and contains no private data', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, async t => {
  const url = new URL(process.env.LF_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires disposable loopback database');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  const ws = `cr6-email-${randomUUID()}`, other = `cr6-email-other-${randomUUID()}`;
  t.after(async () => { await client.query('delete from public."emailEvents" where workspace_id = any($1)', [[ws, other]]); await client.end(); });
  const time = '2026-12-01T00:00:00.000Z';
  const events = [
    ['sent', time, 'private-id'], ['sent', '2026-12-31T23:59:59.999Z', 'private-id'],
    ['sent', time, null], ['sent', time, 12345], ['failed', time, null], ['pending', time, null], ['ambiguous', time, null],
    ['retry-authorized', time, null], ['delivered', time, 'private-id'], ['bounced', time, 'private-id'],
    ['complaint', time, 'private-id'], ['strange', time, null],
    ['sent', '2027-01-01T00:00:00.000Z', 'future-id'], ['sent', '2026-02-30T00:00:00.000Z', null],
    ['sent', '2026-12-01', null], ['sent', null, null],
  ];
  for (const [i, [event, timestamp, messageId]] of events.entries()) {
    await client.query('insert into public."emailEvents"(id, data) values($1, $2)', [`${ws}-${i}`, { workspaceId: ws, event, timestamp, messageId, recipient: 'private@example.test', subject: 'private text' }]);
  }
  await client.query('insert into public."emailEvents"(id, data) values($1, $2)', [`${other}-1`, { workspaceId: other, event: 'sent', timestamp: time, messageId: 'other-secret' }]);
  const report = await probeEmailActivity(client, ws, '2026-12');
  assert.deepEqual({ rows: report.rowsInMonth, sent: report.sentRows, unique: report.sentDistinctMessageIds, missing: report.sentWithoutMessageId,
    failed: report.failedRows, unresolved: report.unresolvedOrRetryRows, delivery: report.deliveryReportRows, other: report.otherRows, unknown: report.unknownTimestampRows },
  { rows: '12', sent: '4', unique: '1', missing: '2', failed: '1', unresolved: '3', delivery: '3', other: '1', unknown: '3' });
  assert.doesNotMatch(JSON.stringify(report), /private|secret|example|cr6-email-/);
  assert.equal((await client.query('select count(*)::int as n from public."emailEvents" where workspace_id = $1', [ws])).rows[0].n, events.length);
  for (const invalid of ['', '2026-13', '2026-00', '0000-12', '2026-1', '2026-12-01']) await assert.rejects(probeEmailActivity(client, ws, invalid));
  await assert.rejects(probeEmailActivity(client, '', '2026-12'));
});
