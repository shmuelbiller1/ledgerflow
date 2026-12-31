import test from 'node:test';
import assert from 'node:assert/strict';
import { startFloTurnServer } from './helpers/floTurnServer';

const TURN = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';

// A dropped connection (sleeping laptop, locked phone) must not lose Flo's answer: the server keeps the
// finished reply under the browser's turn id for an hour, for the person who asked only. A live-read turn
// claims its execution (scope 'live', no sandbox) and completes it in the durable turn store; the reply
// after a drop replays that claim.
test('Flo turn reply: kept by turn id, readable only by the person who asked, 404 until ready', async t => {
  const stored = new Map<string, unknown>();
  const claims = new Map<string, { state: string; reply: unknown; status: number | null }>();
  const sqls: string[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    sqls.push(sql);
    if (sql.startsWith('select now()')) return { rows: [{ t: new Date() }] };
    const executions = sql.includes('"turnExecutions"');
    if (executions && sql.includes('count(*)')) return { rows: [{ n: 0 }] };
    if (executions && sql.startsWith('select')) {
      const row = claims.get(values.slice(0, 3).join('|'));
      return { rows: row ? [{ sandbox_id: null, scope: 'live', request_hash: 'h', state: row.state, response_status: row.status, reply: row.reply, fresh: true }] : [] };
    }
    if (executions && sql.startsWith('insert')) {
      claims.set(values.slice(0, 3).join('|'), { state: 'running', reply: null, status: null });
      return { rows: [], rowCount: 1 };
    }
    if (executions && sql.startsWith('update')) {
      const key = values.slice(0, 3).join('|');
      const claim = claims.get(key);
      if (claim) { claim.state = 'completed'; claim.status = values[6] as number; claim.reply = JSON.parse(String(values[7])); }
      stored.set(key, claim?.reply ?? {});
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  const base = await startFloTurnServer(t, query, () => ({ models: { generateContent: async () => ({ text: 'Your answer from the books.' }) } }));
  const read = async (uid: string, id = TURN) => {
    const r = await fetch(`${base}/assistant/turn/${id}`, { headers: { 'x-test-uid': uid } });
    return { status: r.status, body: await r.json() as Record<string, unknown>, cache: r.headers.get('cache-control') };
  };

  assert.equal((await read('owner')).status, 404, 'not ready before the turn finishes');

  const sent = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'owner' },
    body: JSON.stringify({ question: 'Please explain what changed in my books this week', turnId: TURN }) });
  const answer = await sent.json() as Record<string, unknown>;
  assert.equal(sent.status, 200, JSON.stringify(answer));
  assert.ok(sqls.some(s => s.includes('"turnExecutions"') && s.startsWith('insert')), 'the live-read turn claimed its execution');

  const again = await read('owner');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, answer, 'the same reply the cut connection would have carried');
  assert.equal(again.cache, 'no-store');

  assert.equal((await read('viewer')).status, 404, 'another member cannot read it');
  assert.equal((await read('owner', 'not-a-uuid')).status, 400);

  // a turn without an id (an older tab) still works and keeps nothing
  const before = claims.size;
  const plain = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'owner' },
    body: JSON.stringify({ question: 'Please explain what changed in my books this week' }) });
  assert.equal(plain.status, 200);
  assert.equal(claims.size, before);
  const bad = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': 'owner' },
    body: JSON.stringify({ question: 'hi there', turnId: 'nope' }) });
  assert.equal(bad.status, 400);
});

// The real table: per person and workspace, replaced on retry, gone after an hour and with erasure.
test('kept replies in Postgres: per person, expiry, and account/workspace erasure', { skip: !process.env.LF_TEST_DATABASE_URL }, async t => {
  const pg = (await import('pg')).default;
  const { saveTurnResult, readTurnResult, forgetPerson, forgetWorkspace } = await import('../server/services/conversationStore');
  const pool = new pg.Pool({ connectionString: process.env.LF_TEST_DATABASE_URL });
  const ws = `ws_turn_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.end(); });

  await saveTurnResult(pool, ws, 'u1', TURN, { status: 'success', answer: 'first' });
  await saveTurnResult(pool, ws, 'u1', TURN, { status: 'success', answer: 'second' });
  assert.deepEqual(await readTurnResult(pool, ws, 'u1', TURN), { status: 'success', answer: 'second' });
  assert.equal(await readTurnResult(pool, ws, 'u2', TURN), null, 'another person');
  assert.equal(await readTurnResult(pool, `${ws}_b`, 'u1', TURN), null, 'another workspace');

  await pool.query(`update assistant."turnResults" set created_at = now() - interval '61 minutes' where workspace_id = $1`, [ws]);
  assert.equal(await readTurnResult(pool, ws, 'u1', TURN), null, 'gone after an hour');

  const other = '2c5f39cb-3fb2-42e3-994f-1127e4ddb538';
  await saveTurnResult(pool, ws, 'u1', other, { answer: 'x' });
  const { rows } = await pool.query(`select count(*)::int as n from assistant."turnResults" where workspace_id = $1`, [ws]);
  assert.equal(rows[0].n, 1, 'expired replies are deleted on the next save');
  await forgetPerson(pool, 'u1');
  assert.equal(await readTurnResult(pool, ws, 'u1', other), null, 'account deletion removes them');
  await assert.rejects(pool.query(`insert into assistant."turnResults" (workspace_id, user_id, turn_id, reply) values ($1, 'u1', 'not-a-uuid', '{}')`, [ws]));
});
