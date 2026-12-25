import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { appendMessages, askAboutMemoryOnce, clearMessages, countMessages, exportMessages, forgetPerson, forgetWorkspace, readMemorySettings, readMessages, saveMemorySettings } from '../server/services/conversationStore';

const url = process.env.LF_TEST_DATABASE_URL;
test('memory is stored per person AND workspace, in order, and removed on request', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 30 });
  const ws = `ws_mem_${Date.now()}`, other = `${ws}_b`;
  t.after(async () => { await forgetWorkspace(pool, ws); await forgetWorkspace(pool, other); await pool.end(); });

  assert.equal((await readMemorySettings(pool, ws, 'u1')).enabled, false, 'off by default');
  await saveMemorySettings(pool, ws, 'u1', { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
  assert.deepEqual(await readMemorySettings(pool, ws, 'u1'), { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
  assert.equal((await readMemorySettings(pool, other, 'u1')).enabled, false, 'another workspace is not switched on');

  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'Invoice INV-1 is $50' }, { role: 'assistant', content: 'Noted.' }]);
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'and token sk_live_abcdef1234567890' }]);
  await appendMessages(pool, ws, 'u2', [{ role: 'user', content: 'someone else' }]);
  await appendMessages(pool, other, 'u1', [{ role: 'user', content: 'other books' }]);

  // many turns at once: nothing dropped, each question stays next to its answer (Codex #1071). 30, not 6: with a
  // fixed retry count the last of N racers can lose every retry (main CI, 2 Dec), so the store must not cap retries
  // below the number of writers a person can have in flight.
  const racers = 30;
  await Promise.all(Array.from({ length: racers }, (_, i) => appendMessages(pool, other, 'u3', [{ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` }])));
  const both = await readMessages(pool, other, 'u3');
  assert.equal(both.length, racers * 2);
  for (let i = 0; i < racers * 2; i += 2) assert.equal(both[i + 1].content, both[i].content.replace('q', 'a'));
  await forgetPerson(pool, 'u3');

  const mine = await readMessages(pool, ws, 'u1');
  assert.deepEqual(mine.map(m => m.seq), [1, 2, 3]);
  assert.deepEqual(mine.map(m => m.role), ['user', 'assistant', 'user']);
  assert.ok(mine.every(m => !m.content.includes('sk_live')), 'secrets are removed before saving');
  assert.ok(mine.every(m => !/someone else|other books/.test(m.content)), 'no other person or workspace');
  assert.equal((await exportMessages(pool, ws, 'u1'))[0].provenance, 'flo');
  // the retention limit also applies to viewing and exporting (Codex #1071)
  await pool.query(`insert into assistant."conversationMessages" (workspace_id, user_id, seq, role, content, created_at) values ($1, 'u1', 99, 'user', 'too old', now() - interval '400 days')`, [ws]);
  assert.ok((await exportMessages(pool, ws, 'u1')).every(m => m.content !== 'too old'));

  assert.equal(await countMessages(pool, ws, 'u1'), 3, 'counted without reading the messages');
  // a turn that began before the delete saves nothing afterwards (Codex #1071)
  const turnStartedAt = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await new Promise(r => setTimeout(r, 20));
  assert.equal(await clearMessages(pool, ws, 'u1'), 3);
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'late question' }, { role: 'assistant', content: 'late answer' }], { turnStartedAt });
  assert.equal((await readMessages(pool, ws, 'u1')).length, 0, 'the late answer does not bring memory back');
  // nor one that began before memory was turned off
  const before = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await new Promise(r => setTimeout(r, 20));
  await saveMemorySettings(pool, ws, 'u1', { enabled: false, compressAfterDays: 7, budgetTokens: 8000 });
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'late' }], { turnStartedAt: before });
  assert.equal((await readMessages(pool, ws, 'u1')).length, 0, 'memory turned off mid-turn saves nothing');
  // a turn that began after memory was turned back on saves
  await saveMemorySettings(pool, ws, 'u1', { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
  await new Promise(r => setTimeout(r, 20));
  const after = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'new' }], { turnStartedAt: after });
  assert.equal((await readMessages(pool, ws, 'u1')).length, 1);
  await clearMessages(pool, ws, 'u1');
  assert.equal((await readMessages(pool, ws, 'u2')).length, 1, 'clearing mine leaves others');
  await forgetPerson(pool, 'u1');
  assert.equal((await readMessages(pool, other, 'u1')).length, 0, 'account deletion clears every workspace');
  assert.equal((await readMemorySettings(pool, ws, 'u1')).enabled, false);
});

test('a person is asked about memory once: after an earlier chat in these books, and never when they chose', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_ask_${Date.now()}`, other = `${ws}_b`, table = 'public."billingLedgerTraces"', now = new Date('2026-12-20T09:00:00Z');
  t.after(async () => {
    await forgetWorkspace(pool, ws); await forgetWorkspace(pool, other);
    await pool.query(`delete from ${table} where workspace_id = any($1)`, [[ws, other]]);
    await pool.end();
  });
  const chat = (uid: string, timestamp: string, more: Record<string, unknown> = {}) => {
    const id = `trace-${crypto.randomUUID()}`;
    return pool.query(`insert into ${table} (id, data) values ($1, $2::jsonb)`, [id, JSON.stringify({ id, workspaceId: ws, uid, algorithmName: 'ASSISTANT_TURN', timestamp, ...more })]);
  };
  const ask = (uid: string, books = ws) => askAboutMemoryOnce({ pool, tableSource: () => table }, books, uid, now);
  await chat('back', '2026-12-18T15:00:00.000Z');
  await chat('today', '2026-12-20T08:55:00.000Z');
  await chat('setup', '2026-12-18T15:00:00.000Z', { algorithmName: 'BUSINESS_SETUP' });
  await chat('chose', '2026-12-18T15:00:00.000Z');
  await saveMemorySettings(pool, ws, 'chose', { enabled: false, compressAfterDays: 7, budgetTokens: 8000 });

  assert.deepEqual([await ask('new'), await ask('today'), await ask('setup'), await ask('chose'), await ask('back', other)], [false, false, false, false, false]);
  assert.deepEqual(await readMemorySettings(pool, ws, 'chose'), { enabled: false, compressAfterDays: 7, budgetTokens: 8000 }, 'a choice is not touched');
  assert.equal((await Promise.all(Array.from({ length: 8 }, () => ask('back')))).filter(Boolean).length, 1, 'two questions at once ask once');
  assert.equal(await ask('back'), false);
  assert.equal((await readMemorySettings(pool, ws, 'back')).enabled, false, 'asking turns nothing on');
});
