import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { appendMessages, clearMessages, exportMessages, forgetPerson, forgetWorkspace, readMemorySettings, readMessages, saveMemorySettings } from '../server/services/conversationStore';

const url = process.env.LF_TEST_DATABASE_URL;
test('memory is stored per person AND workspace, in order, and removed on request', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url });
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

  // two turns at once: nothing dropped, each question stays next to its answer (Codex #1071)
  await Promise.all(Array.from({ length: 6 }, (_, i) => appendMessages(pool, other, 'u3', [{ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` }])));
  const both = await readMessages(pool, other, 'u3');
  assert.equal(both.length, 12);
  for (let i = 0; i < 12; i += 2) assert.equal(both[i + 1].content, both[i].content.replace('q', 'a'));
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

  assert.equal(await clearMessages(pool, ws, 'u1'), 3);
  assert.equal((await readMessages(pool, ws, 'u1')).length, 0);
  assert.equal((await readMessages(pool, ws, 'u2')).length, 1, 'clearing mine leaves others');
  await forgetPerson(pool, 'u1');
  assert.equal((await readMessages(pool, other, 'u1')).length, 0, 'account deletion clears every workspace');
  assert.equal((await readMemorySettings(pool, ws, 'u1')).enabled, false);
});
