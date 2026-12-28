import test from 'node:test';
import assert from 'node:assert/strict';
import { startFloTurnServer } from './helpers/floTurnServer';
import { SCREEN_MESSAGE_LIMIT, SCREEN_MESSAGES } from '../lib/floScreenChat';

interface RowChat { chat_id: string; title: string; created_at: string; updated_at: string }
interface RowMessage { seq: number; role: 'user' | 'assistant'; content: string; created_at: string; chat_id: string }

/** A tiny stand-in for the chat tables: only rows for the named workspace AND person ever come back. */
function chatTables() {
  const chats = new Map<string, RowChat[]>();
  const messages = new Map<string, RowMessage[]>();
  const key = (ws: string, uid: string) => `${ws}|${uid}`;
  const seed = (ws: string, uid: string, chatId: string, title: string, at: string, content: string) => {
    const k = key(ws, uid);
    chats.set(k, [...(chats.get(k) ?? []), { chat_id: chatId, title, created_at: at, updated_at: at }]);
    messages.set(k, [...(messages.get(k) ?? []), { seq: (messages.get(k)?.length ?? 0) + 1, role: 'user', content, created_at: at, chat_id: chatId }]);
  };
  seed('w', 'viewer', 'v1', 'Viewer cash', '2026-12-27T09:00:00.000Z', 'OLD-V1-AMOUNT $999');
  seed('w', 'viewer', 'v2', 'Viewer bills', '2026-12-26T09:00:00.000Z', 'OLD-V2-PRIVATE');
  seed('w', 'owner', 'o1', 'Owner secret', '2026-12-27T10:00:00.000Z', 'OWNER-ONLY-CHAT');
  seed('w', 'member', 'm1', 'Member notes', '2026-12-25T10:00:00.000Z', 'MEMBER-ONLY-CHAT');
  seed('o', 'viewer', 'other1', 'Other books chat', '2026-12-27T11:00:00.000Z', 'OTHER-BOOKS-ONLY');
  return { chats, messages, key };
}

function chatQuery(tables: ReturnType<typeof chatTables>, saves: unknown[][]) {
  const { chats, messages, key } = tables;
  return async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith('select now()')) return { rows: [{ t: new Date() }] };
    const ws = String(values[0] ?? ''), uid = String(values[1] ?? '');
    const k = key(ws, uid);
    // retention deletes (before each read)
    if (sql.startsWith('with lock') && sql.includes('delete from assistant."conversationMessages"')) return { rows: [], rowCount: 0 };
    if (sql.startsWith('delete from assistant."conversationChats"')) return { rows: [], rowCount: 0 };
    // saving a chat turn
    if (sql.includes('insert into assistant."conversationChats"') && sql.includes('guard')) { saves.push(values); return { rows: [{ inserted: Array.isArray(values[6]) ? values[6].length : 0 }], rowCount: 1 }; }
    if (sql.includes('"memorySettings"') && sql.startsWith('select')) return { rows: [] };
    if (sql.includes('"conversationMessages"') && sql.startsWith('insert')) return { rows: [], rowCount: 0 };
    if (sql === 'select 1 from assistant."conversationChats" where workspace_id = $1 and user_id = $2 and chat_id = $3 and deleted_at is null') {
      return { rows: (chats.get(k) ?? []).some(c => c.chat_id === values[2]) ? [{ '?column?': 1 }] : [] };
    }
    // one chat's metadata
    if (sql.startsWith('select chat_id, title, created_at, updated_at from assistant."conversationChats"') && sql.includes('chat_id = $3')) {
      return { rows: (chats.get(k) ?? []).filter(c => c.chat_id === values[2]) };
    }
    // one chat's messages
    if (sql.includes('from assistant."conversationMessages"') && sql.includes('chat_id = $3') && sql.startsWith('select seq')) {
      return { rows: (messages.get(k) ?? []).filter(m => m.chat_id === values[2]).sort((a, b) => b.seq - a.seq).map(({ chat_id: _c, ...m }) => m) };
    }
    // chat list / search
    if (sql.startsWith('select c.chat_id') || sql.startsWith('select chat_id, title, created_at, updated_at from assistant."conversationChats"')) {
      const all = [...(chats.get(k) ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      if (sql.startsWith('select c.chat_id')) {
        const q = String(values[2] ?? '').toLowerCase();
        return { rows: all.filter(c => c.title.toLowerCase().includes(q) || (messages.get(k) ?? []).some(m => m.chat_id === c.chat_id && m.content.toLowerCase().includes(q))) };
      }
      return { rows: all };
    }
    return { rows: [], rowCount: 0 };
  };
}

const headers = (uid: string, extra: Record<string, string> = {}) => ({ 'content-type': 'application/json', 'x-test-uid': uid, ...extra });

test('old chats are readable only by their person in those books; another member, owner, workspace, removed person, API key and connected app get nothing', async t => {
  const tables = chatTables();
  const saves: unknown[][] = [];
  const base = await startFloTurnServer(t, chatQuery(tables, saves), () => ({ models: { generateContent: async () => ({ text: 'ok' }) } }));
  const get = (url: string, uid: string, extra: Record<string, string> = {}) => fetch(url, { headers: headers(uid, extra) });
  const bodyOf = async (r: Response) => JSON.stringify(await r.json());

  const viewer = await get(`${base}/chats`, 'viewer');
  assert.equal(viewer.status, 200);
  const viewerBody = await viewer.json() as { chats: Array<{ id: string; title: string }>; keepChats: boolean; retentionDays: number };
  assert.deepEqual(viewerBody.chats.map(c => c.id), ['v1', 'v2'], 'newest first, only this person');
  assert.equal(viewerBody.keepChats, true);
  assert.equal(viewerBody.retentionDays, 365);

  const owner = await get(`${base}/chats`, 'owner');
  const ownerText = await bodyOf(owner);
  assert.equal(owner.status, 200);
  assert.match(ownerText, /Owner secret/);
  assert.doesNotMatch(ownerText, /Viewer cash|Member notes|Other books/, 'the books owner sees none of the viewer’s chats');

  const member = await get(`${base}/chats`, 'member');
  const memberText = await bodyOf(member);
  assert.equal(member.status, 200);
  assert.match(memberText, /Member notes/);
  assert.doesNotMatch(memberText, /Viewer cash|Owner secret|Other books/, 'another member sees none of the viewer’s chats');

  const otherWorkspace = await get(base.replace('/workspaces/w/', '/workspaces/o/') + '/chats', 'viewer');
  const otherText = await bodyOf(otherWorkspace);
  assert.equal(otherWorkspace.status, 200);
  assert.match(otherText, /Other books chat/);
  assert.doesNotMatch(otherText, /Viewer cash|Viewer bills|Owner secret|Member notes/, 'another set of books gets none of this workspace’s chats');

  for (const [label, extra] of [['API key', { 'x-test-apikey': 'key-1' }], ['connected app', { 'x-test-agent': 'sbx-1' }], ['developer', { 'x-test-developer': 'dev-1' }]] as const) {
    const blocked = await get(`${base}/chats`, 'viewer', extra);
    const text = await bodyOf(blocked);
    assert.ok([403, 401].includes(blocked.status), `${label} refused: ${blocked.status}`);
    assert.doesNotMatch(text, /Viewer cash|Viewer bills|OLD-V1-AMOUNT/, `${label} gets no chat content`);
  }

  const removed = await get(`${base}/chats`, 'removed');
  const removedText = await bodyOf(removed);
  assert.equal(removed.status, 403);
  assert.doesNotMatch(removedText, /Viewer cash|Viewer bills|OLD-V1-AMOUNT/, 'a removed person gets no chat content');
  assert.doesNotMatch(removedText, /Owner secret|Member notes/, 'nor anyone else’s');

  // one chat and its messages: same checks
  const opened = await get(`${base}/chats/v1`, 'viewer');
  const openedBody = await opened.json() as { chat: { id: string; title: string }; messages: Array<{ content: string; role: string; createdAt: string }> };
  assert.equal(opened.status, 200);
  assert.equal(openedBody.chat.title, 'Viewer cash');
  assert.deepEqual(openedBody.messages.map(m => m.content), ['OLD-V1-AMOUNT $999']);
  assert.ok(openedBody.messages[0].createdAt);

  for (const uid of ['owner', 'member']) {
    const r = await get(`${base}/chats/v1`, uid);
    const text = await bodyOf(r);
    assert.equal(r.status, 404, `${uid} cannot open the viewer’s chat`);
    assert.doesNotMatch(text, /Viewer cash|OLD-V1-AMOUNT/);
  }
  const removedOpen = await get(`${base}/chats/v1`, 'removed');
  assert.equal(removedOpen.status, 403);
  assert.doesNotMatch(await bodyOf(removedOpen), /Viewer cash|OLD-V1-AMOUNT/);
  const keyOpen = await get(`${base}/chats/v1`, 'viewer', { 'x-test-apikey': 'key-1' });
  assert.equal(keyOpen.status, 403);
  assert.doesNotMatch(await bodyOf(keyOpen), /Viewer cash|OLD-V1-AMOUNT/);
  const appOpen = await get(`${base}/chats/v1`, 'viewer', { 'x-test-app': 'x', 'x-test-agent': 'sbx-1' });
  assert.equal(appOpen.status, 403);
  assert.doesNotMatch(await bodyOf(appOpen), /Viewer cash|OLD-V1-AMOUNT/);
  const otherOpen = await get(base.replace('/workspaces/w/', '/workspaces/o/') + '/chats/v1', 'viewer');
  assert.equal(otherOpen.status, 404);
  assert.doesNotMatch(await bodyOf(otherOpen), /Viewer cash|OLD-V1-AMOUNT/);
});

test('a new question with memory off reads no old chats; continuing one old chat sends only the last screen messages, never the saved chat; secrets are redacted before saving', async t => {
  const tables = chatTables();
  const saves: unknown[][] = [];
  const calls: Array<Record<string, unknown>> = [];
  // One old chat holds a large saved history; memory off must not send it.
  const viewerKey = tables.key('w', 'viewer');
  tables.chats.set(viewerKey, [...(tables.chats.get(viewerKey) ?? []), {
    chat_id: 'long', title: 'Long chat', created_at: '2026-12-20T09:00:00.000Z', updated_at: '2026-12-20T09:00:00.000Z',
  }]);
  tables.messages.set(viewerKey, [...(tables.messages.get(viewerKey) ?? []), ...Array.from({ length: 10 }, (_, i) => ({
    seq: 100 + i, role: (i % 2 ? 'assistant' : 'user') as 'assistant' | 'user',
    content: `SAVED-OLD-${i} ` + 'x'.repeat(1100), created_at: '2026-12-20T09:00:00.000Z', chat_id: 'long',
  }))]);
  const base = await startFloTurnServer(t, chatQuery(tables, saves),
    () => ({ models: { generateContent: async request => { calls.push(request); return { text: 'Continuing.' }; } } }));
  const turn = async (uid: string, body: Record<string, unknown>) => {
    const r = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: headers(uid), body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  const screenMessages = (prefix: string) => Array.from({ length: SCREEN_MESSAGES }, (_, i) => ({
    role: i % 2 ? 'flo' as const : 'person' as const, text: (`${prefix}-${i} ` + 'y'.repeat(SCREEN_MESSAGE_LIMIT)).slice(0, SCREEN_MESSAGE_LIMIT),
  }));

  // memory is off (no settings row); old chats v1/v2/long exist, but a new question must not read them
  const fresh = await turn('viewer', { question: 'Continue what we were doing yesterday, please explain it sk_live_abcdef1234567890' });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  const freshContents = JSON.stringify(calls.at(-1)?.contents);
  assert.doesNotMatch(freshContents, /OLD-V1-AMOUNT|OLD-V2-PRIVATE/, 'memory off never reads old chats for a new question');
  assert.equal(saves.length, 1);
  assert.equal(saves[0][0], 'w'); assert.equal(saves[0][1], 'viewer');
  assert.match(String(saves[0][3]), /^Continue what we were doing yesterday/, 'name comes from the first question, no AI call');
  assert.equal(saves[0][5], true, 'a new chat is created');
  const savedText = JSON.stringify(saves[0][7]);
  assert.doesNotMatch(savedText, /sk_live_abcdef1234567890/, 'secrets are removed before saving');
  assert.match(savedText, /\[removed\]/);
  assert.equal(fresh.body.chatId, saves[0][2]);

  // continuing v1 with memory off sends only the recent screen messages, never v1's saved message
  const recent = screenMessages('SCREEN');
  const continued = await turn('viewer', { question: 'Continue what we were doing yesterday, please explain it', chatId: 'v1', recent });
  assert.equal(continued.status, 200, JSON.stringify(continued.body));
  const continuedContents = JSON.stringify(calls.at(-1)?.contents);
  assert.match(continuedContents, /SCREEN-5/);
  assert.doesNotMatch(continuedContents, /OLD-V1-AMOUNT|OLD-V2-PRIVATE|OWNER-ONLY-CHAT|MEMBER-ONLY-CHAT|OTHER-BOOKS-ONLY/);
  assert.equal(continued.body.memory, undefined, 'memory off sends no saved memory');
  assert.equal(continued.body.chatId, 'v1');
  assert.equal(saves.at(-1)?.[5], false, 'continuing an old chat does not create a new one');
  assert.equal(saves.at(-1)?.[2], 'v1');

  // a long saved chat with memory off is still bounded to the screen's six messages and their limit
  const longRecent = screenMessages('SCREEN-LONG');
  const longTurn = await turn('viewer', { question: 'Continue this old chat, please explain it', chatId: 'long', recent: longRecent });
  assert.equal(longTurn.status, 200, JSON.stringify(longTurn.body));
  const longContents = JSON.stringify(calls.at(-1)?.contents);
  assert.doesNotMatch(longContents, /SAVED-OLD-/, 'the saved chat is not sent');
  assert.equal([...longContents.matchAll(/SCREEN-LONG-/g)].length, SCREEN_MESSAGES, 'only the six screen messages are sent');
  assert.ok(longContents.length <= SCREEN_MESSAGES * (SCREEN_MESSAGE_LIMIT + 40) + 3000, `the history is bounded (${longContents.length} characters)`);

  // an old chat of someone else or another set of books is not found and does not call the model
  const beforeCalls = calls.length;
  const stolen = await turn('owner', { question: 'Continue what we were doing yesterday, please explain it', chatId: 'v1' });
  assert.equal(stolen.status, 404);
  assert.equal(stolen.body.code, 'CHAT_NOT_FOUND');
  const otherBooks = await turn('viewer', { question: 'Continue what we were doing yesterday, please explain it', chatId: 'other1' });
  assert.equal(otherBooks.status, 404, 'viewer cannot use a chat from workspace o while in w');
  assert.equal(calls.length, beforeCalls, 'no AI call for a chat that is not yours');
});

test('a new chat turn returns its id, the next turn continues the same chat, and the list holds one chat with four messages', async t => {
  const tables = chatTables();
  tables.chats.clear(); tables.messages.clear();
  const saves: unknown[][] = [];
  const baseQuery = chatQuery(tables, saves);
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('insert into assistant."conversationChats"') && sql.includes('guard')) {
      saves.push(values);
      const ws = String(values[0]), uid = String(values[1]), chatId = String(values[2]);
      const title = String(values[3] ?? ''), createChat = Boolean(values[5]);
      const roles = values[6] as string[], contents = values[7] as string[];
      const at = new Date().toISOString();
      const k = tables.key(ws, uid);
      const existing = (tables.chats.get(k) ?? []).find(c => c.chat_id === chatId);
      if (!existing && createChat) tables.chats.set(k, [...(tables.chats.get(k) ?? []), { chat_id: chatId, title, created_at: at, updated_at: at }]);
      const live = (tables.chats.get(k) ?? []).some(c => c.chat_id === chatId);
      if (live) {
        const current = tables.messages.get(k) ?? [];
        const start = current.reduce((max, m) => Math.max(max, m.seq), 0);
        tables.messages.set(k, [...current, ...roles.map((role, i) => ({ seq: start + i + 1, role: role as 'user' | 'assistant', content: contents[i] ?? '', created_at: at, chat_id: chatId }))]);
      }
      return { rows: [{ inserted: live ? roles.length : 0 }], rowCount: 1 };
    }
    return baseQuery(sql, values);
  };
  const base = await startFloTurnServer(t, query, () => ({ models: { generateContent: async () => ({ text: 'Answer.' }) } }));
  const turn = async (body: Record<string, unknown>) => {
    const r = await fetch(`${base}/assistant/turn`, { method: 'POST', headers: headers('viewer'), body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  const first = await turn({ question: 'First question about March' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.match(String(first.body.chatId), /^[0-9a-f-]{36}$/, 'the first save returns the new chat id');
  const chatId = String(first.body.chatId);
  const second = await turn({ question: 'Second question in that chat', chatId });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.chatId, chatId, 'the second question stays in the same chat');
  assert.equal(saves.length, 2);
  assert.equal(saves[0][2], chatId); assert.equal(saves[1][2], chatId);
  assert.equal(saves[1][5], false, 'the second turn appends to the existing chat');
  const listed = await fetch(`${base}/chats`, { headers: headers('viewer') });
  const listBody = await listed.json() as { chats: Array<{ id: string; title: string }> };
  assert.equal(listed.status, 200);
  assert.deepEqual(listBody.chats.map(c => c.id), [chatId], 'one chat in the list');
  const opened = await fetch(`${base}/chats/${chatId}`, { headers: headers('viewer') });
  const openedBody = await opened.json() as { messages: Array<{ role: string; content: string }> };
  assert.equal(opened.status, 200);
  assert.deepEqual(openedBody.messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant'], 'four messages in the one chat');
});
