/**
 * Flo's chat commands through the registered command endpoints against real PostgreSQL:
 * keeping off and on, rename one chat, delete one chat, and delete all chats and messages.
 * Each command runs in the command door's own database transaction; none may borrow a second connection.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { callApi, startOwnerApp } from './helpers/liveApiServer';
import { forgetWorkspace, listChats, readChat, readKeepChats, readMessages, saveChatTurn } from '../server/services/conversationStore';

const url = process.env.LF_TEST_DATABASE_URL;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

test('registered Flo chat commands work inside the command transaction on PostgreSQL', { skip: !url }, async t => {
  const ws = `ws_flo_cmd_${Date.now()}`;
  const app = await startOwnerApp('flo-memory-commands', ws);
  t.after(async () => {
    await forgetWorkspace(app.db.pool, ws);
    await app.stop();
  });
  let sent = 0;
  const call = async (name: string, input: Row): Promise<Row> => {
    const answer = await callApi(app.base, 'POST', `/api/v1/commands/${name}`, {
      token: app.token,
      body: { workspaceId: ws, input },
      headers: { 'Idempotency-Key': randomUUID(), 'X-Forwarded-For': `10.9.${sent >> 8 & 255}.${sent++ & 255}` },
    });
    assert.ok(answer.status < 300, `${name} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
    const body = answer.json as { data?: Row };
    return body.data ?? body;
  };

  await saveChatTurn(app.db.pool, ws, app.owner, {
    chatId: 'c1', createChat: true, title: 'March bills',
    messages: [{ role: 'user', content: 'What is in March?' }, { role: 'assistant', content: 'INV-9 is open.' }],
  });
  await saveChatTurn(app.db.pool, ws, app.owner, {
    chatId: 'c2', createChat: true, title: 'Cash',
    messages: [{ role: 'user', content: 'Cash balance?' }, { role: 'assistant', content: '1,200.' }],
  });

  // Keeping off and on: each writes through the command's transaction and its chat lock.
  const off = await call('assistant.setmemory', { keepChats: false });
  assert.equal(off.keepChats, false);
  assert.equal(await readKeepChats(app.db.pool, ws, app.owner), false);
  const on = await call('assistant.setmemory', { keepChats: true });
  assert.equal(on.keepChats, true);
  assert.equal(await readKeepChats(app.db.pool, ws, app.owner), true);

  // Rename one chat.
  const renamed = await call('assistant.renamechat', { chatId: 'c1', title: 'Renamed March' });
  assert.equal(renamed.chat?.title, 'Renamed March');
  assert.equal((await readChat(app.db.pool, ws, app.owner, 'c1'))?.chat.title, 'Renamed March');

  // Delete one chat: its messages go, the other chat stays.
  const removed = await call('assistant.deletechat', { chatId: 'c2' });
  assert.equal(removed.deleted, true);
  assert.equal(await readChat(app.db.pool, ws, app.owner, 'c2'), null);
  assert.deepEqual((await listChats(app.db.pool, ws, app.owner)).map(c => c.id), ['c1']);
  assert.equal((await readMessages(app.db.pool, ws, app.owner)).length, 2);

  // Delete all chats and messages.
  const forgotten = await call('assistant.forgetmemory', {});
  assert.equal(forgotten.deleted, 2);
  assert.deepEqual(await listChats(app.db.pool, ws, app.owner), []);
  assert.deepEqual(await readMessages(app.db.pool, ws, app.owner), []);
});
