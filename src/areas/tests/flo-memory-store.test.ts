import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  appendMessages, askAboutMemoryOnce, chatTitleFromQuestion, clearMessages, countMessages, deleteChat, exportChats, exportMessages,
  forgetPerson, forgetWorkspace, importChats, importMessages, listChats, pruneExpiredConversations, readChat, readKeepChats,
  readMemorySettings, readMessages, renameChat, saveChatTurn, saveKeepChats, saveMemorySettings,
} from '../server/services/conversationStore';

const url = process.env.LF_TEST_DATABASE_URL;
test('memory and chats are stored per person AND workspace, in order, and removed on request', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 30 });
  const ws = `ws_mem_${Date.now()}`, other = `${ws}_b`;
  t.after(async () => { await forgetWorkspace(pool, ws); await forgetWorkspace(pool, other); await pool.end(); });

  assert.equal((await readMemorySettings(pool, ws, 'u1')).enabled, false, 'off by default');
  await saveMemorySettings(pool, ws, 'u1', { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
  assert.deepEqual(await readMemorySettings(pool, ws, 'u1'), { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
  assert.equal((await readMemorySettings(pool, other, 'u1')).enabled, false, 'another workspace is not switched on');
  assert.equal(await readKeepChats(pool, ws, 'u1'), true, 'chats are kept by default');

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
  // turning keeping off mid-turn stops the save; memory OFF for using does not
  const before = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await new Promise(r => setTimeout(r, 20));
  await saveKeepChats(pool, ws, 'u1', false);
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'late' }], { turnStartedAt: before });
  assert.equal((await readMessages(pool, ws, 'u1')).length, 0, 'keeping turned off mid-turn saves nothing');
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'still off' }]);
  assert.equal((await readMessages(pool, ws, 'u1')).length, 0, 'keeping off stops new saves');
  await saveKeepChats(pool, ws, 'u1', true);
  await saveMemorySettings(pool, ws, 'u1', { enabled: false, compressAfterDays: 7, budgetTokens: 8000 });
  await new Promise(r => setTimeout(r, 20));
  const after = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await appendMessages(pool, ws, 'u1', [{ role: 'user', content: 'new' }], { turnStartedAt: after });
  assert.equal((await readMessages(pool, ws, 'u1')).length, 1, 'memory off for using still keeps the chat');
  await clearMessages(pool, ws, 'u1');
  assert.equal((await readMessages(pool, ws, 'u2')).length, 1, 'clearing mine leaves others');
  await forgetPerson(pool, 'u1');
  assert.equal((await readMessages(pool, other, 'u1')).length, 0, 'account deletion clears every workspace');
  assert.equal((await listChats(pool, ws, 'u1')).length, 0, 'account deletion clears chats');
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

test('chat titles remove secrets and keep the first question short without an AI call', () => {
  assert.equal(chatTitleFromQuestion('  Where is   INV-1?  '), 'Where is INV-1?');
  assert.match(chatTitleFromQuestion('use token sk_live_abcdef1234567890 please'), /\[removed\]/);
  assert.ok(chatTitleFromQuestion('x'.repeat(300)).length <= 120);
  assert.match(chatTitleFromQuestion('x'.repeat(300)), /…$/);
});

test('old chats: per-person list, search, open, rename, delete, concurrent saves, keeping off, retention and export/import', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 30 });
  const ws = `ws_chats_${Date.now()}`, other = `${ws}_b`;
  t.after(async () => { await forgetWorkspace(pool, ws); await forgetWorkspace(pool, other); await pool.end(); });
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  await saveChatTurn(pool, ws, 'u1', { chatId: 'c1', createChat: true, title: 'March bills', messages: [{ role: 'user', content: 'What is in March?' }, { role: 'assistant', content: 'INV-9 is open.' }] });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'c2', createChat: true, title: 'Cash', messages: [{ role: 'user', content: 'Cash balance?' }, { role: 'assistant', content: '1,200.' }] });
  await sleep(10);
  await saveChatTurn(pool, ws, 'u1', { chatId: 'c1', createChat: false, messages: [{ role: 'user', content: 'And April?' }, { role: 'assistant', content: 'Nothing yet.' }] });

  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), ['c1', 'c2'], 'newest first');
  assert.deepEqual((await listChats(pool, ws, 'u1', 'INV-9')).map(c => c.id), ['c1'], 'search finds message text');
  assert.deepEqual((await listChats(pool, ws, 'u1', 'cash')).map(c => c.id), ['c2'], 'search finds a name');
  assert.deepEqual((await listChats(pool, ws, 'u2')).map(c => c.id), [], 'another person sees nothing');
  assert.deepEqual((await listChats(pool, other, 'u1')).map(c => c.id), [], 'another workspace sees nothing');

  const opened = await readChat(pool, ws, 'u1', 'c1');
  assert.equal(opened?.chat.title, 'March bills');
  assert.deepEqual(opened?.messages.map(m => m.content), ['What is in March?', 'INV-9 is open.', 'And April?', 'Nothing yet.'], 'only that chat’s messages');
  assert.ok(opened?.messages.every(m => m.chatId === 'c1' && m.createdAt));
  assert.equal(await readChat(pool, ws, 'u2', 'c1'), null, 'another person cannot open it');
  assert.equal(await readChat(pool, other, 'u1', 'c1'), null, 'another workspace cannot open it');
  assert.equal(await renameChat(pool, ws, 'u2', 'c1', 'Stolen'), null);
  const renamed = await renameChat(pool, ws, 'u1', 'c1', 'Renamed March');
  assert.equal(renamed?.title, 'Renamed March');
  assert.deepEqual((await listChats(pool, ws, 'u1', 'Renamed')).map(c => c.id), ['c1']);
  assert.equal(await renameChat(pool, ws, 'u1', 'missing', 'Nope'), null);

  // two tabs writing into one chat at once lose nothing
  await Promise.all(Array.from({ length: 20 }, (_, i) => saveChatTurn(pool, ws, 'u1', {
    chatId: 'c2', createChat: false, messages: [{ role: 'user', content: `tab q${i}` }, { role: 'assistant', content: `tab a${i}` }],
  })));
  assert.equal((await readChat(pool, ws, 'u1', 'c2'))?.messages.length, 2 + 20 * 2);

  // a new chat saved by several turns at once is one chat with every turn in it
  await Promise.all(Array.from({ length: 12 }, (_, i) => saveChatTurn(pool, ws, 'u1', {
    chatId: 'c3', createChat: true, title: 'Together', messages: [{ role: 'user', content: `new q${i}` }, { role: 'assistant', content: `new a${i}` }],
  })));
  assert.equal((await readChat(pool, ws, 'u1', 'c3'))?.messages.length, 12 * 2);
  assert.equal((await listChats(pool, ws, 'u1')).filter(c => c.id === 'c3').length, 1);

  // deleting during an answer does not bring the chat back
  const answerStarted = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await sleep(20);
  const removed = await deleteChat(pool, ws, 'u1', 'c1');
  assert.equal(removed.found, true);
  assert.equal(removed.deleted, 4);
  const late = await saveChatTurn(pool, ws, 'u1', { chatId: 'c1', createChat: false, messages: [{ role: 'user', content: 'late' }, { role: 'assistant', content: 'late answer' }], turnStartedAt: answerStarted });
  assert.equal(late.saved, false);
  assert.equal(late.chatId, null);
  assert.equal(await readChat(pool, ws, 'u1', 'c1'), null, 'the deleted chat stays gone');
  assert.equal(await deleteChat(pool, ws, 'u1', 'c1').then(r => r.found), false);

  // delete all during a new answer does not create or restore a chat
  const beforeAll = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await sleep(20);
  await clearMessages(pool, ws, 'u1');
  assert.equal((await listChats(pool, ws, 'u1')).length, 0);
  const lateNew = await saveChatTurn(pool, ws, 'u1', { chatId: 'late-new', createChat: true, title: 'Late', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }], turnStartedAt: beforeAll });
  assert.equal(lateNew.saved, false);
  assert.equal((await listChats(pool, ws, 'u1')).length, 0);

  // keeping off stops new saves and leaves old chats until deleted
  await saveChatTurn(pool, ws, 'u1', { chatId: 'kept', createChat: true, title: 'Kept', messages: [{ role: 'user', content: 'stay' }] });
  await saveKeepChats(pool, ws, 'u1', false);
  assert.equal(await readKeepChats(pool, ws, 'u1'), false);
  const afterOff = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  const blocked = await saveChatTurn(pool, ws, 'u1', { chatId: 'off', createChat: true, title: 'Off', messages: [{ role: 'user', content: 'no' }], turnStartedAt: afterOff });
  assert.equal(blocked.saved, false);
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), ['kept'], 'old chat stays, new one is not saved');
  await saveKeepChats(pool, ws, 'u1', true);

  // daily retention deletes old chats and messages even when the person never reads them
  await saveChatTurn(pool, ws, 'u1', { chatId: 'old', createChat: true, title: 'Old', messages: [{ role: 'user', content: 'old chat' }] });
  await pool.query(`update assistant."conversationChats" set updated_at = now() - interval '400 days' where workspace_id = $1 and user_id = 'u1' and chat_id = 'old'`, [ws]);
  await pool.query(`insert into assistant."conversationMessages" (workspace_id, user_id, chat_id, seq, role, content, created_at)
    select $1, 'u1', 'old', coalesce(max(seq), 0) + 1, 'user', 'old message', now() - interval '400 days' from assistant."conversationMessages" where workspace_id = $1 and user_id = 'u1'`, [ws]);
  const pruned = await pruneExpiredConversations(pool, new Date());
  assert.ok(pruned.chats >= 1 && pruned.messages >= 1);
  assert.equal(await readChat(pool, ws, 'u1', 'old'), null);
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), ['kept'], 'recent chats stay');

  // export carries chat names, ids and dates; import restores them and replaces, not doubles
  await saveChatTurn(pool, ws, 'u1', { chatId: 'kept', createChat: false, messages: [{ role: 'user', content: 'more' }, { role: 'assistant', content: 'answer' }] });
  const chats = await exportChats(pool, ws, 'u1');
  const msgs = await exportMessages(pool, ws, 'u1');
  assert.deepEqual(chats.map(c => c.id), ['kept']);
  assert.ok(msgs.every(m => m.chatId === 'kept'));
  await clearMessages(pool, ws, 'u1');
  await importChats(pool, ws, 'u1', chats);
  await importMessages(pool, ws, 'u1', msgs);
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => ({ id: c.id, title: c.title })), [{ id: 'kept', title: 'Kept' }]);
  assert.deepEqual((await readChat(pool, ws, 'u1', 'kept'))?.messages.map(m => m.content), ['stay', 'more', 'answer']);
  await importChats(pool, ws, 'u1', chats);
  await clearMessages(pool, ws, 'u1');
  await importChats(pool, ws, 'u1', chats);
  await importMessages(pool, ws, 'u1', msgs);
  assert.equal((await listChats(pool, ws, 'u1')).length, 1, 'import replaces, not doubles');
});

test('concurrent chat deletes and clears leave no stale messages behind', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_race_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.end(); });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'gone', createChat: true, title: 'Gone', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }] });
  const [deleted, cleared] = await Promise.all([deleteChat(pool, ws, 'u1', 'gone'), clearMessages(pool, ws, 'u1')]);
  assert.equal(deleted.found || cleared >= 0, true);
  assert.equal((await listChats(pool, ws, 'u1')).length, 0);
  assert.equal((await exportMessages(pool, ws, 'u1')).length, 0);
});

test('a delete that holds the chat lock keeps a late save out, counted in conversationMessages', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_lock_${Date.now()}`;
  const holder = await pool.connect();
  t.after(async () => { await forgetWorkspace(pool, ws); holder.release(); await pool.end(); });
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const lock = async () => {
    await holder.query('begin');
    await holder.query('select pg_advisory_xact_lock(hashtext($1))', [`${ws}:u1:flo-chats`]);
  };
  const release = async () => { await holder.query('commit'); };
  const rowsForChat = async (chatId: string) => Number((await pool.query<{ n: number }>(
    'select count(*)::int as n from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 and chat_id = $3',
    [ws, 'u1', chatId])).rows[0].n);
  const rowsForPerson = async () => Number((await pool.query<{ n: number }>(
    'select count(*)::int as n from assistant."conversationMessages" where workspace_id = $1 and user_id = $2',
    [ws, 'u1'])).rows[0].n);

  // Delete one chat: start the turn before the delete, hold the lock, start the delete, then start the save, then let the lock go.
  await saveChatTurn(pool, ws, 'u1', { chatId: 'held', createChat: true, title: 'Held', messages: [{ role: 'user', content: 'first q' }, { role: 'assistant', content: 'first a' }] });
  const beforeDelete = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await sleep(20);
  await lock();
  const deleting = deleteChat(pool, ws, 'u1', 'held');
  await sleep(60);
  const lateSave = saveChatTurn(pool, ws, 'u1', { chatId: 'held', createChat: false, messages: [{ role: 'user', content: 'late q' }, { role: 'assistant', content: 'late a' }], turnStartedAt: beforeDelete });
  await sleep(60);
  await release();
  const [removed, late] = await Promise.all([deleting, lateSave]);
  assert.equal(removed.found, true);
  assert.equal(removed.deleted, 2);
  assert.equal(late.saved, false);
  assert.equal(await rowsForChat('held'), 0, 'the late question and answer are not stored');
  assert.equal((await exportMessages(pool, ws, 'u1')).filter(m => m.chatId === 'held').length, 0);

  // Delete all: a turn that began before it and waits behind the lock must not store its messages either.
  await saveChatTurn(pool, ws, 'u1', { chatId: 'all-held', createChat: true, title: 'All held', messages: [{ role: 'user', content: 'kept q' }, { role: 'assistant', content: 'kept a' }] });
  const beforeClear = (await pool.query<{ t: Date }>('select now() as t')).rows[0].t;
  await sleep(20);
  await lock();
  const clearing = clearMessages(pool, ws, 'u1');
  await sleep(60);
  const lateNew = saveChatTurn(pool, ws, 'u1', { chatId: 'late-new', createChat: true, title: 'Late new', messages: [{ role: 'user', content: 'late new q' }, { role: 'assistant', content: 'late new a' }], turnStartedAt: beforeClear });
  await sleep(60);
  await release();
  const [cleared, lateAfterClear] = await Promise.all([clearing, lateNew]);
  assert.equal(cleared, 2);
  assert.equal(lateAfterClear.saved, false);
  assert.equal(await rowsForPerson(), 0, 'no late rows remain after delete all');
  assert.equal((await exportMessages(pool, ws, 'u1')).length, 0);
});

test('a deleted chat keeps no title and its tombstone is dropped after one day', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_tomb_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.end(); });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'tomb', createChat: true, title: 'My private first question', messages: [{ role: 'user', content: 'My private first question' }] });
  const removed = await deleteChat(pool, ws, 'u1', 'tomb');
  assert.equal(removed.found, true);
  const row = await pool.query<{ title: string }>('select title from assistant."conversationChats" where workspace_id = $1 and user_id = $2 and chat_id = $3', [ws, 'u1', 'tomb']);
  assert.equal(row.rows[0]?.title, '', 'the deleted row no longer holds the person’s question');
  // still there within a day (a late answer can still meet the mark), then gone after a day
  await listChats(pool, ws, 'u1');
  assert.equal((await pool.query('select 1 from assistant."conversationChats" where workspace_id = $1 and user_id = $2 and chat_id = $3', [ws, 'u1', 'tomb'])).rowCount, 1);
  await pool.query(`update assistant."conversationChats" set deleted_at = now() - interval '25 hours' where workspace_id = $1 and user_id = $2 and chat_id = 'tomb'`, [ws, 'u1']);
  await listChats(pool, ws, 'u1');
  assert.equal((await pool.query('select 1 from assistant."conversationChats" where workspace_id = $1 and user_id = $2 and chat_id = $3', [ws, 'u1', 'tomb'])).rowCount, 0, 'the mark does not stay for a year');
});

test('account and book deletion still finish before the chat table exists', async () => {
  const statements: string[] = [];
  const oldDb = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes('"conversationChats"')) throw Object.assign(new Error('relation "assistant.conversationChats" does not exist'), { code: '42P01' });
      return { rows: [], rowCount: 0 };
    },
  } as unknown as import('../server/db/pg/sql').Runner;
  await forgetPerson(oldDb, 'u1');
  await forgetWorkspace(oldDb, 'ws1');
  assert.ok(statements.some(sql => sql.includes('delete from assistant."memorySettings" where user_id = $1')));
  assert.ok(statements.some(sql => sql.includes('delete from assistant."memorySettings" where workspace_id = $1')));
});

test('legal hold pauses chat retention in the daily sweep and on list open, but a person’s own delete stays deleted', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_hold_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.query('delete from public.workspaces where id = $1', [ws]); await pool.end(); });
  await pool.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)',
    [ws, JSON.stringify({ id: ws, name: 'Held books', retention: { legalHold: true } })]);

  await saveChatTurn(pool, ws, 'u1', { chatId: 'held-old', createChat: true, title: 'Held old', messages: [{ role: 'user', content: 'kept' }] });
  await pool.query(`update assistant."conversationChats" set updated_at = now() - interval '400 days' where workspace_id = $1 and user_id = 'u1' and chat_id = 'held-old'`, [ws]);
  await pool.query(`update assistant."conversationMessages" set created_at = now() - interval '400 days' where workspace_id = $1 and user_id = 'u1' and chat_id = 'held-old'`, [ws]);

  await pruneExpiredConversations(pool, new Date());
  assert.equal((await readChat(pool, ws, 'u1', 'held-old'))?.messages.length, 1, 'the daily sweep keeps chats of books on legal hold');
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), ['held-old'], 'opening the list also keeps them');

  assert.equal((await deleteChat(pool, ws, 'u1', 'held-old')).found, true, 'a person may still delete their own chat');
  assert.equal(await readChat(pool, ws, 'u1', 'held-old'), null, 'what they delete stays deleted');
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), []);

  await saveChatTurn(pool, ws, 'u1', { chatId: 'old-after', createChat: true, title: 'Old after', messages: [{ role: 'user', content: 'old again' }] });
  await pool.query(`update assistant."conversationChats" set updated_at = now() - interval '400 days' where workspace_id = $1 and user_id = 'u1' and chat_id = 'old-after'`, [ws]);
  await pool.query(`update assistant."conversationMessages" set created_at = now() - interval '400 days' where workspace_id = $1 and user_id = 'u1' and chat_id = 'old-after'`, [ws]);
  await pool.query(`update public.workspaces set data = jsonb_set(data, '{retention,legalHold}', 'false'::jsonb) where id = $1`, [ws]);
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), [], 'once the hold is lifted, opening the list prunes old chats again');
});

test('the daily chat sweep asks only for held workspaces and deletes nothing when that lookup fails', async () => {
  const queries: string[] = [];
  const runner = { query: async (sql: string) => { queries.push(sql); if (sql.includes('from public."workspaces"')) throw new Error('workspace lookup failed'); return { rows: [], rowCount: 0 }; } };
  await assert.rejects(pruneExpiredConversations(runner as unknown as Parameters<typeof pruneExpiredConversations>[0]), /workspace lookup failed/);
  assert.match(queries[0] ?? '', /^select id from public\."workspaces" where data->'retention'->>'legalHold' = 'true'$/, 'only held workspace ids are read, not every record');
  assert.equal(queries.some(sql => /\bdelete\b/i.test(sql)), false, 'a failed lookup deletes nothing');
});

test('old chats: a new chat returns its id and the next question goes into the same chat', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_turn_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.end(); });
  const first = await saveChatTurn(pool, ws, 'u1', { chatId: 'newchat', createChat: true, title: 'First question', messages: [{ role: 'user', content: 'first q' }, { role: 'assistant', content: 'first a' }] });
  assert.deepEqual(first, { saved: true, chatId: 'newchat' }, 'a new chat save reports the chat id');
  const second = await saveChatTurn(pool, ws, 'u1', { chatId: first.chatId!, createChat: false, messages: [{ role: 'user', content: 'second q' }, { role: 'assistant', content: 'second a' }] });
  assert.deepEqual(second, { saved: true, chatId: 'newchat' }, 'the next question saves into the same chat');
  assert.deepEqual((await listChats(pool, ws, 'u1')).map(c => c.id), ['newchat'], 'one chat in the list');
  const opened = await readChat(pool, ws, 'u1', 'newchat');
  assert.deepEqual(opened?.messages.map(m => m.content), ['first q', 'first a', 'second q', 'second a'], 'four messages in the one chat');
});

test('chat search treats typed % and _ as literal characters, not wildcards', { skip: !url }, async t => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const ws = `ws_chat_search_${Date.now()}`;
  t.after(async () => { await forgetWorkspace(pool, ws); await pool.end(); });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'pct', createChat: true, title: '100% match', messages: [{ role: 'user', content: 'plain text' }] });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'half', createChat: true, title: 'half percent', messages: [{ role: 'user', content: 'only 50% off' }] });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'under', createChat: true, title: 'a_b', messages: [{ role: 'user', content: 'underscore title' }] });
  await saveChatTurn(pool, ws, 'u1', { chatId: 'plain', createChat: true, title: 'axb', messages: [{ role: 'user', content: 'plain underscore' }] });
  assert.deepEqual((await listChats(pool, ws, 'u1', '%')).map(c => c.id).sort(), ['half', 'pct'], '% is literal');
  assert.deepEqual((await listChats(pool, ws, 'u1', '100%')).map(c => c.id), ['pct']);
  assert.deepEqual((await listChats(pool, ws, 'u1', '_')).map(c => c.id), ['under'], '_ is literal');
});
