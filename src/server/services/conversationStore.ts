/**
 * Storage for Flo's optional memory and old chats: assistant."memorySettings",
 * assistant."conversationChats" and assistant."conversationMessages".
 * Every read, write and delete names the workspace AND the person; nothing reaches across either.
 * Chats are kept by default for 365 days; using saved history for a new question still needs memory on.
 * Messages and chats older than MEMORY_RETENTION_DAYS are removed by the daily job, and also when that
 * person's chats are next read.
 */
import { randomUUID } from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { tableSource as pgTableSource } from '../db/pg/sandbox';
import type { Runner } from '../db/pg/sql';
import { DEFAULT_MEMORY_SETTINGS, redactSecrets, type MemoryRole, type MemorySettings, type StoredMessage } from './conversationMemory';

export const MEMORY_RETENTION_DAYS = 365;
/** A deleted chat keeps only its empty tombstone for this many hours, at most as long as an answer can take. */
const DELETED_CHAT_RETENTION_HOURS = 24;
/** At most this many originals are read for one turn's context. */
const CONTEXT_ROWS = 400;
/** Most chats returned by one list/search read. */
export const CHAT_LIST_LIMIT = 500;
export const CHAT_TITLE_MAX = 120;
export const CHAT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

type PoolConnection = Runner & { release?: (err?: Error) => void };
type ConnectableRunner = Runner & { connect: () => Promise<PoolConnection> };
const chatLockKey = (workspaceId: string, userId: string) => `${workspaceId}:${userId}:flo-chats`;
/** Same scoped table helper as `db.tableSource()`, for runners that have no data-layer object. */
const tableSource = { tableSource: pgTableSource };

/**
 * Takes the per-person chat lock in its own statement on a runner whose transaction is already open.
 * PostgreSQL evaluates a same-statement lock after the rows it already read, so a following save could miss a
 * delete that was waiting on that lock. The lock is held until that transaction commits, and every later
 * statement sees what the delete committed. Never begins, commits or borrows another connection here.
 */
async function withChatLockInTransaction<T>(runner: Runner, workspaceId: string, userId: string, work: (runner: Runner) => Promise<T>): Promise<T> {
  await runner.query('select pg_advisory_xact_lock(hashtext($1))', [chatLockKey(workspaceId, userId)]);
  return work(runner);
}

/** Opens one transaction on a pool, takes the chat lock inside it, and commits (or rolls back) that transaction. */
async function withPoolChatLock<T>(db: Runner, workspaceId: string, userId: string, work: (runner: Runner) => Promise<T>): Promise<T> {
  const client = await (db as ConnectableRunner).connect();
  try {
    await client.query('begin');
    const result = await withChatLockInTransaction(client, workspaceId, userId, work);
    await client.query('commit');
    return result;
  } catch (err) {
    try { await client.query('rollback'); } catch { /* keep the original error */ }
    throw err;
  } finally {
    client.release?.();
  }
}

/** Legal hold pauses automatic pruning, including chat retention, until the hold is lifted. */
async function workspaceOnLegalHold(db: Runner, workspaceId: string): Promise<boolean> {
  const { rows } = await db.query<{ held: boolean }>(
    `select data->'retention'->>'legalHold' = 'true' as held from ${tableSource.tableSource('workspaces')} where id = $1`, [workspaceId]);
  return rows[0]?.held === true;
}

async function heldWorkspaceIds(db: Runner): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select id from ${tableSource.tableSource('workspaces')} where data->'retention'->>'legalHold' = 'true'`);
  return rows.map(row => row.id);
}

const isMissingRelation = (err: unknown) => (err as { code?: string }).code === '42P01';

/** Before the chat update runs, the new table is not there yet; account and workspace deletion must still work. */
async function deleteChatRowsIfPresent(db: Runner, sql: string, values: unknown[]): Promise<void> {
  try { await db.query(sql, values); } catch (err) { if (!isMissingRelation(err)) throw err; }
}

async function chatTableExists(db: Runner): Promise<boolean> {
  const { rows } = await db.query<{ present: boolean }>("select to_regclass('assistant.\"conversationChats\"') is not null as present");
  return Boolean(rows[0]?.present);
}

/** What memory really sent: how many of this person's answers carried remembered history, and how much. */
export interface MemoryUsage { turns: number; tokens: number; averageTokens: number; lastUsedAt: string | null }
export interface ChatSummary { id: string; title: string; createdAt: string; updatedAt: string }
export interface StoredChatMessage extends StoredMessage { chatId: string }
export interface SaveChatTurnResult { saved: boolean; chatId: string | null }

/** A chat's name comes from its first question, without an AI call. Secrets are removed first. */
export function chatTitleFromQuestion(question: string): string {
  const flat = redactSecrets(question).replace(/\s+/g, ' ').trim();
  return flat.length > CHAT_TITLE_MAX ? `${flat.slice(0, CHAT_TITLE_MAX - 1).trimEnd()}…` : flat;
}

export function cleanChatTitle(title: string): string {
  return redactSecrets(title).replace(/\s+/g, ' ').trim().slice(0, CHAT_TITLE_MAX);
}

export async function readMemorySettings(db: Runner, workspaceId: string, userId: string): Promise<MemorySettings> {
  const { rows } = await db.query<{ enabled: boolean; compress_after_days: number; budget_tokens: number }>(
    'select enabled, compress_after_days, budget_tokens from assistant."memorySettings" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  const r = rows[0];
  return r ? { enabled: r.enabled, compressAfterDays: r.compress_after_days as MemorySettings['compressAfterDays'], budgetTokens: r.budget_tokens as MemorySettings['budgetTokens'] }
    : { ...DEFAULT_MEMORY_SETTINGS };
}

export async function saveMemorySettings(db: Runner, workspaceId: string, userId: string, s: MemorySettings): Promise<void> {
  await db.query(`insert into assistant."memorySettings" (workspace_id, user_id, enabled, compress_after_days, budget_tokens, updated_at)
    values ($1, $2, $3, $4, $5, now())
    on conflict (workspace_id, user_id) do update set enabled = excluded.enabled, compress_after_days = excluded.compress_after_days,
      budget_tokens = excluded.budget_tokens, updated_at = now()`, [workspaceId, userId, s.enabled, s.compressAfterDays, s.budgetTokens]);
}

/** Old chats are kept by default. This is separate from whether Flo may use them for a new question. */
export async function readKeepChats(db: Runner, workspaceId: string, userId: string): Promise<boolean> {
  const { rows } = await db.query<{ keep_chats: boolean }>(
    'select keep_chats from assistant."memorySettings" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  return rows[0]?.keep_chats ?? true;
}

/** Turning keeping off stops new saves; existing chats stay until the person deletes them. */
async function saveKeepChatsUnderLock(runner: Runner, workspaceId: string, userId: string, keep: boolean): Promise<void> {
  await runner.query(`insert into assistant."memorySettings" (workspace_id, user_id, keep_chats, chats_updated_at, updated_at)
    values ($1, $2, $3, now(), now())
    on conflict (workspace_id, user_id) do update set keep_chats = excluded.keep_chats, chats_updated_at = now(), updated_at = now()`,
  [workspaceId, userId, keep]);
}

/** For a registered command: takes the lock on the command's already-open transaction and never opens another. */
export async function saveKeepChatsInTransaction(runner: Runner, workspaceId: string, userId: string, keep: boolean): Promise<void> {
  await withChatLockInTransaction(runner, workspaceId, userId, r => saveKeepChatsUnderLock(r, workspaceId, userId, keep));
}

/** For a pool caller: opens one transaction, takes the lock inside it, and saves. */
export async function saveKeepChats(db: Runner, workspaceId: string, userId: string, keep: boolean): Promise<void> {
  await withPoolChatLock(db, workspaceId, userId, r => saveKeepChatsUnderLock(r, workspaceId, userId, keep));
}

/** A chat counts as an earlier one when it is at least this old, so a second question of the same sitting does not. */
const EARLIER_CHAT_MS = 12 * 60 * 60_000;

/**
 * Whether to ask this person, now, if Flo should remember their conversations (`docs/PLAN.md` §22). Yes once: they came back
 * after an earlier chat in these books and never chose. The row that keeps memory off is written by the same statement, so
 * two questions at once, another device, or a card that was ignored never ask again.
 */
export async function askAboutMemoryOnce(db: Pick<Firestore, 'pool' | 'tableSource'>, workspaceId: string, userId: string, now = new Date()): Promise<boolean> {
  const { rows } = await db.pool.query(`insert into assistant."memorySettings" (workspace_id, user_id, enabled)
    select $1, $2, false where exists (select 1 from ${db.tableSource('billingLedgerTraces')}
      where workspace_id = $1 and data->>'uid' = $2 and data->>'algorithmName' = 'ASSISTANT_TURN' and data->>'timestamp' < $3)
    on conflict (workspace_id, user_id) do nothing returning user_id`, [workspaceId, userId, new Date(now.getTime() - EARLIER_CHAT_MS).toISOString()]);
  return rows.length > 0;
}

/** Retries for a key collision when several turns save at once (see saveChatTurn). */
const MAX_APPEND_ATTEMPTS = 50;

/**
 * Saves one turn's messages in a single statement, so a question and its answer stay together and in order.
 * The chat is created only by the first turn of a new chat; continuing an old chat appends to it only while
 * it is still live. An advisory lock per person serialises writes, deletes and "delete all", so a turn
 * answered while a chat is deleted cannot bring it back. Two turns at once can pick the same next number;
 * the loser gets a key conflict and retries with the new number, so no message is dropped (Codex #1071).
 */
export async function saveChatTurn(db: Runner, workspaceId: string, userId: string, input: {
  chatId: string;
  /** New chats get a title from their first question; existing chats keep their name. */
  createChat: boolean;
  title?: string;
  messages: Array<{ role: MemoryRole; content: string }>;
  turnStartedAt?: Date | null;
}): Promise<SaveChatTurnResult> {
  const rows = input.messages.map(m => ({ role: m.role, content: redactSecrets(m.content).slice(0, 20000) })).filter(m => m.content.trim());
  if (!rows.length || !CHAT_ID_PATTERN.test(input.chatId)) return { saved: false, chatId: input.createChat ? null : await chatIsLive(db, workspaceId, userId, input.chatId) ? input.chatId : null };
  const turnAt = input.turnStartedAt ?? null;
  const title = cleanChatTitle(input.title ?? '');
  for (let attempt = 0; ; attempt++) {
    try {
      const saved = await withPoolChatLock(db, workspaceId, userId, async runner => {
        const result = await runner.query(`with guard as (
          select (
            not exists (select 1 from assistant."memorySettings" s where s.workspace_id = $1 and s.user_id = $2)
            or exists (select 1 from assistant."memorySettings" s where s.workspace_id = $1 and s.user_id = $2
              and s.keep_chats
              and ($5::timestamptz is null or s.chats_updated_at <= $5::timestamptz)
              and ($5::timestamptz is null or s.chats_cleared_at is null or s.chats_cleared_at < $5::timestamptz))
          ) as ok
        ),
        newchat as (
          insert into assistant."conversationChats" (workspace_id, user_id, chat_id, title, created_at, updated_at)
          select $1, $2, $3, $4, coalesce($5::timestamptz, now()), coalesce($5::timestamptz, now()) from guard where ok and $6::boolean
          on conflict (workspace_id, user_id, chat_id) do nothing
          returning chat_id
        ),
        livechat as (
          select c.chat_id from assistant."conversationChats" c, guard g
          where c.workspace_id = $1 and c.user_id = $2 and c.chat_id = $3 and c.deleted_at is null and g.ok
          union all
          select chat_id from newchat
        ),
        base as (
          select coalesce(max(seq), 0) as m from assistant."conversationMessages" where workspace_id = $1 and user_id = $2
        ),
        inserted as (
          insert into assistant."conversationMessages" (workspace_id, user_id, chat_id, seq, role, content, created_at)
          select $1, $2, $3, base.m + r.ord, r.role, r.content, coalesce($5::timestamptz, now())
          from base, unnest($7::text[], $8::text[]) with ordinality as r(role, content, ord)
          where exists (select 1 from livechat)
          returning seq
        ),
        updated as (
          update assistant."conversationChats" c
          set updated_at = greatest(c.updated_at, coalesce($5::timestamptz, now()))
          where c.workspace_id = $1 and c.user_id = $2 and c.chat_id = $3 and c.deleted_at is null and exists (select 1 from inserted)
          returning chat_id
        )
        select (select count(*) from inserted)::int as inserted`,
        [workspaceId, userId, input.chatId, title, turnAt, input.createChat, rows.map(r => r.role), rows.map(r => r.content)]);
        return Number(result.rows[0]?.inserted ?? 0) > 0;
      });
      if (saved) return { saved: true, chatId: input.chatId };
      return { saved: false, chatId: input.createChat ? null : await chatIsLive(db, workspaceId, userId, input.chatId) ? input.chatId : null };
    } catch (err) {
      // every round of collisions has one winner, so N writers in flight need at most N tries; a fixed pause that
      // grows with the attempt spreads them out. A fixed cap of 5 lost the sixth of six simultaneous turns (main CI, 2 Dec).
      if ((err as { code?: string }).code !== '23505' || attempt >= MAX_APPEND_ATTEMPTS - 1) throw err;
      await new Promise(resolve => setTimeout(resolve, 2 + 6 * Math.min(attempt + 1, 5)));
    }
  }
}

async function chatIsLive(db: Runner, workspaceId: string, userId: string, chatId: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from assistant."conversationChats" where workspace_id = $1 and user_id = $2 and chat_id = $3 and deleted_at is null', [workspaceId, userId, chatId]);
  return rows.length > 0;
}

/** Backward-compatible wrapper: saves messages in the one older chat ('legacy'). */
export async function appendMessages(db: Runner, workspaceId: string, userId: string, messages: Array<{ role: MemoryRole; content: string }>,
  guard?: { turnStartedAt?: Date | null }): Promise<void> {
  await saveChatTurn(db, workspaceId, userId, { chatId: 'legacy', createChat: true, title: '', messages, turnStartedAt: guard?.turnStartedAt ?? null });
}

/** Restores archived chats in their original order and with their dates. */
export async function importChats(db: Runner, workspaceId: string, userId: string,
  chats: Array<{ id: string; title: string; createdAt: string; updatedAt: string }>): Promise<void> {
  const rows = chats
    .filter(c => CHAT_ID_PATTERN.test(c.id) && !Number.isNaN(Date.parse(c.createdAt)) && !Number.isNaN(Date.parse(c.updatedAt)))
    .map(c => ({ id: c.id, title: cleanChatTitle(c.title), createdAt: new Date(c.createdAt).toISOString(), updatedAt: new Date(c.updatedAt).toISOString() }));
  for (const c of rows) {
    await db.query(`insert into assistant."conversationChats" (workspace_id, user_id, chat_id, title, created_at, updated_at)
      values ($1, $2, $3, $4, $5, $6)
      on conflict (workspace_id, user_id, chat_id) do update set title = excluded.title, created_at = excluded.created_at,
        updated_at = excluded.updated_at, deleted_at = null`, [workspaceId, userId, c.id, c.title, c.createdAt, c.updatedAt]);
  }
}

/** Restores archived messages in order, each with its original date (secrets removed again on the way in). */
export async function importMessages(db: Runner, workspaceId: string, userId: string,
  messages: Array<{ role: MemoryRole; content: string; createdAt: string; chatId?: string }>): Promise<void> {
  const rows = messages
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && !Number.isNaN(Date.parse(m.createdAt)))
    .map(m => ({ role: m.role, content: redactSecrets(m.content).slice(0, 20000), createdAt: new Date(m.createdAt).toISOString(), chatId: CHAT_ID_PATTERN.test(m.chatId ?? '') ? m.chatId! : 'legacy' }))
    .filter(m => m.content.trim());
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    await db.query(`insert into assistant."conversationMessages" (workspace_id, user_id, chat_id, seq, role, content, created_at)
      select $1, $2, r.chat_id, base.m + r.ord, r.role, r.content, r.created_at
      from (select coalesce(max(seq), 0) as m from assistant."conversationMessages" where workspace_id = $1 and user_id = $2) base,
           unnest($3::text[], $4::text[], $5::text[], $6::timestamptz[]) with ordinality as r(chat_id, role, content, created_at, ord)`,
      [workspaceId, userId, batch.map(r => r.chatId), batch.map(r => r.role), batch.map(r => r.content), batch.map(r => r.createdAt)]);
  }
}

/** Removes this person's messages and empty/old chats older than the retention limit; run before every read. */
async function applyRetention(db: Runner, workspaceId: string, userId: string): Promise<void> {
  if (await workspaceOnLegalHold(db, workspaceId)) return;
  await withPoolChatLock(db, workspaceId, userId, async runner => {
    await runner.query(`delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2
      and created_at < now() - make_interval(days => $3)`,
    [workspaceId, userId, MEMORY_RETENTION_DAYS]);
    if (!(await chatTableExists(runner))) return;
    await runner.query(`with oldchats as (
        delete from assistant."conversationChats" where workspace_id = $1 and user_id = $2
          and ((deleted_at is null and updated_at < now() - make_interval(days => $3))
            or (deleted_at is not null and deleted_at < now() - make_interval(hours => $4)))
        returning chat_id
      )
      delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2
        and chat_id in (select chat_id from oldchats)`,
    [workspaceId, userId, MEMORY_RETENTION_DAYS, DELETED_CHAT_RETENTION_HOURS]);
  });
}

export async function readMessages(db: Runner, workspaceId: string, userId: string, limit = CONTEXT_ROWS): Promise<StoredMessage[]> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ seq: string | number; role: MemoryRole; content: string; created_at: Date | string }>(
    `select seq, role, content, created_at from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 order by seq desc limit $3`,
    [workspaceId, userId, limit]);
  return rows.reverse().map(r => ({ seq: Number(r.seq), role: r.role, content: r.content, createdAt: new Date(r.created_at).toISOString() }));
}

/** The live chats of this person in this workspace, newest first; `q` searches name and saved message text. */
export async function listChats(db: Runner, workspaceId: string, userId: string, q = '', limit = CHAT_LIST_LIMIT): Promise<ChatSummary[]> {
  await applyRetention(db, workspaceId, userId);
  const search = q.trim().slice(0, 200);
  // Typed % and _ stay literal; only the search's own outer wildcards are wildcards.
  const pattern = search.replace(/[\\%_]/g, ch => `\\${ch}`);
  const capped = Math.max(1, Math.min(CHAT_LIST_LIMIT, Math.trunc(limit)));
  const { rows } = search
    ? await db.query<{ chat_id: string; title: string; created_at: Date | string; updated_at: Date | string }>(
      `select c.chat_id, c.title, c.created_at, c.updated_at from assistant."conversationChats" c
       where c.workspace_id = $1 and c.user_id = $2 and c.deleted_at is null
         and (c.title ilike '%' || $3 || '%' escape E'\\\\' or exists (
           select 1 from assistant."conversationMessages" m
           where m.workspace_id = c.workspace_id and m.user_id = c.user_id and m.chat_id = c.chat_id
             and m.content ilike '%' || $3 || '%' escape E'\\\\'))
       order by c.updated_at desc, c.chat_id desc limit $4`, [workspaceId, userId, pattern, capped])
    : await db.query<{ chat_id: string; title: string; created_at: Date | string; updated_at: Date | string }>(
      `select chat_id, title, created_at, updated_at from assistant."conversationChats"
       where workspace_id = $1 and user_id = $2 and deleted_at is null
       order by updated_at desc, chat_id desc limit $3`, [workspaceId, userId, capped]);
  return rows.map(r => ({ id: r.chat_id, title: r.title, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() }));
}

async function readChatRow(db: Runner, workspaceId: string, userId: string, chatId: string): Promise<ChatSummary | null> {
  const { rows } = await db.query<{ chat_id: string; title: string; created_at: Date | string; updated_at: Date | string }>(
    `select chat_id, title, created_at, updated_at from assistant."conversationChats"
     where workspace_id = $1 and user_id = $2 and chat_id = $3 and deleted_at is null`, [workspaceId, userId, chatId]);
  const r = rows[0];
  return r ? { id: r.chat_id, title: r.title, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() } : null;
}

/** One old chat and its messages only, or null when it is deleted or belongs to someone else. */
export async function readChat(db: Runner, workspaceId: string, userId: string, chatId: string, limit = CONTEXT_ROWS): Promise<{ chat: ChatSummary; messages: StoredChatMessage[] } | null> {
  if (!CHAT_ID_PATTERN.test(chatId)) return null;
  await applyRetention(db, workspaceId, userId);
  const chat = await readChatRow(db, workspaceId, userId, chatId);
  if (!chat) return null;
  const { rows } = await db.query<{ seq: string | number; role: MemoryRole; content: string; created_at: Date | string }>(
    `select seq, role, content, created_at from assistant."conversationMessages"
     where workspace_id = $1 and user_id = $2 and chat_id = $3 order by seq desc limit $4`, [workspaceId, userId, chatId, limit]);
  return { chat, messages: rows.reverse().map(r => ({ seq: Number(r.seq), role: r.role, content: r.content, createdAt: new Date(r.created_at).toISOString(), chatId })) };
}

/** Renames one live chat of this person. Returns null when it is gone. */
export async function renameChat(db: Runner, workspaceId: string, userId: string, chatId: string, title: string): Promise<ChatSummary | null> {
  if (!CHAT_ID_PATTERN.test(chatId)) return null;
  const clean = cleanChatTitle(title);
  if (!clean) return null;
  const { rows } = await db.query<{ chat_id: string; title: string; created_at: Date | string; updated_at: Date | string }>(
    `update assistant."conversationChats" set title = $4
     where workspace_id = $1 and user_id = $2 and chat_id = $3 and deleted_at is null
     returning chat_id, title, created_at, updated_at`, [workspaceId, userId, chatId, clean]);
  const r = rows[0];
  return r ? { id: r.chat_id, title: r.title, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() } : null;
}

async function deleteChatUnderLock(runner: Runner, workspaceId: string, userId: string, chatId: string): Promise<{ found: boolean; deleted: number }> {
  const marked = await runner.query(`update assistant."conversationChats" set deleted_at = now(), updated_at = now(), title = ''
    where workspace_id = $1 and user_id = $2 and chat_id = $3 and deleted_at is null
    returning chat_id`, [workspaceId, userId, chatId]);
  if ((marked.rowCount ?? 0) === 0) return { found: false, deleted: 0 };
  const gone = await runner.query('delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 and chat_id = $3',
    [workspaceId, userId, chatId]);
  return { found: true, deleted: gone.rowCount ?? 0 };
}

/** For a registered command: takes the lock on the command's already-open transaction and never opens another. */
export async function deleteChatInTransaction(runner: Runner, workspaceId: string, userId: string, chatId: string): Promise<{ found: boolean; deleted: number }> {
  if (!CHAT_ID_PATTERN.test(chatId)) return { found: false, deleted: 0 };
  return withChatLockInTransaction(runner, workspaceId, userId, r => deleteChatUnderLock(r, workspaceId, userId, chatId));
}

/** For a pool caller: opens one transaction, takes the lock inside it, and deletes one chat. */
export async function deleteChat(db: Runner, workspaceId: string, userId: string, chatId: string): Promise<{ found: boolean; deleted: number }> {
  if (!CHAT_ID_PATTERN.test(chatId)) return { found: false, deleted: 0 };
  return withPoolChatLock(db, workspaceId, userId, r => deleteChatUnderLock(r, workspaceId, userId, chatId));
}

/** How many messages are saved, without reading them (Codex #1071). */
export async function countMessages(db: Runner, workspaceId: string, userId: string): Promise<number> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ n: string }>('select count(*) as n from assistant."conversationMessages" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * OPEN-480: what this person's memory really sent so far, beside the estimate the settings screen shows.
 * Only settled assistant turns of this person in this workspace, and only the stored count of remembered
 * history tokens per turn — never the question, the answer or any book content.
 */
export async function memoryUsage(db: Pick<Firestore, 'pool' | 'tableSource' | 'readRows'>, workspaceId: string, userId: string): Promise<MemoryUsage> {
  const rows = await db.readRows<{ turns: number; tokens: string; last_at: string | null }>(
    `select count(*)::int as turns, coalesce(sum((data->'assistantTurn'->>'memoryHistoryTokens')::bigint), 0)::text as tokens,
            max(data->>'timestamp') as last_at
       from ${db.tableSource('billingLedgerTraces')}
      where workspace_id = $1 and data->>'uid' = $2 and data->>'algorithmName' = 'ASSISTANT_TURN'
        and data->'assistantTurn'->>'reserved' is distinct from 'true'
        and data->'assistantTurn' ? 'memoryHistoryTokens'`,
    [workspaceId, userId]);
  const row = rows[0];
  const turns = Number(row?.turns ?? 0);
  const tokens = Number(row?.tokens ?? 0);
  return { turns, tokens, averageTokens: turns > 0 ? Math.round(tokens / turns) : 0, lastUsedAt: row?.last_at ?? null };
}

/** Every live chat of this person, for export and restore. */
export async function exportChats(db: Runner, workspaceId: string, userId: string): Promise<ChatSummary[]> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ chat_id: string; title: string; created_at: Date | string; updated_at: Date | string }>(
    `select chat_id, title, created_at, updated_at from assistant."conversationChats"
     where workspace_id = $1 and user_id = $2 and deleted_at is null order by updated_at desc, chat_id desc`, [workspaceId, userId]);
  return rows.map(r => ({ id: r.chat_id, title: r.title, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() }));
}

/** Every saved message, for the person's export. */
export async function exportMessages(db: Runner, workspaceId: string, userId: string): Promise<Array<StoredMessage & { chatId: string; version: number; provenance: string }>> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ seq: string | number; role: MemoryRole; content: string; created_at: Date | string; chat_id: string; version: number; provenance: string }>(
    `select seq, role, content, created_at, chat_id, version, provenance from assistant."conversationMessages"
     where workspace_id = $1 and user_id = $2 order by seq`, [workspaceId, userId]);
  return rows.map(r => ({ seq: Number(r.seq), role: r.role, content: r.content, createdAt: new Date(r.created_at).toISOString(), chatId: r.chat_id, version: r.version, provenance: r.provenance }));
}

async function clearMessagesUnderLock(runner: Runner, workspaceId: string, userId: string): Promise<number> {
  // marks the moment, so an answer still being written cannot bring the messages or chats back (Codex #1071)
  await runner.query(`insert into assistant."memorySettings" (workspace_id, user_id, cleared_at, chats_cleared_at, chats_updated_at)
    values ($1, $2, now(), now(), now())
    on conflict (workspace_id, user_id) do update set cleared_at = now(), chats_cleared_at = now(), chats_updated_at = now()`,
  [workspaceId, userId]);
  const gone = await runner.query('delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 returning 1', [workspaceId, userId]);
  await runner.query('delete from assistant."conversationChats" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  return gone.rowCount ?? 0;
}

/** For a registered command: takes the lock on the command's already-open transaction and never opens another. */
export async function clearMessagesInTransaction(runner: Runner, workspaceId: string, userId: string): Promise<number> {
  return withChatLockInTransaction(runner, workspaceId, userId, r => clearMessagesUnderLock(r, workspaceId, userId));
}

/** Deletes this person's saved conversation and chats in this workspace. Returns how many messages went. */
export async function clearMessages(db: Runner, workspaceId: string, userId: string): Promise<number> {
  return withPoolChatLock(db, workspaceId, userId, r => clearMessagesUnderLock(r, workspaceId, userId));
}

/** Account deletion: everything this person saved, in every workspace. */
export async function forgetPerson(db: Runner, userId: string): Promise<void> {
  await db.query('delete from assistant."turnExecutions" where user_id = $1', [userId]);
  await db.query('delete from assistant."turnResults" where user_id = $1', [userId]);
  await db.query('delete from assistant."conversationMessages" where user_id = $1', [userId]);
  await deleteChatRowsIfPresent(db, 'delete from assistant."conversationChats" where user_id = $1', [userId]);
  await db.query('delete from assistant."memorySettings" where user_id = $1', [userId]);
}

/** Workspace purge: everyone's memory and chats in that workspace. */
export async function forgetWorkspace(db: Runner, workspaceId: string): Promise<void> {
  await db.query('delete from assistant."turnExecutions" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."turnResults" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."conversationMessages" where workspace_id = $1', [workspaceId]);
  await deleteChatRowsIfPresent(db, 'delete from assistant."conversationChats" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."memorySettings" where workspace_id = $1', [workspaceId]);
}

/** Daily sweep for people who never come back: messages and chats past 365 days go without a read. */
export async function pruneExpiredConversations(db: Runner, now = new Date()): Promise<{ messages: number; chats: number }> {
  const cutoff = new Date(now.getTime() - MEMORY_RETENTION_DAYS * 86_400_000).toISOString();
  const deletedCutoff = new Date(now.getTime() - DELETED_CHAT_RETENTION_HOURS * 3_600_000).toISOString();
  const held = await heldWorkspaceIds(db);
  const messages = await db.query('delete from assistant."conversationMessages" where created_at < $1 and not (workspace_id = any($2::text[]))', [cutoff, held]);
  let messageCount = messages.rowCount ?? 0;
  let chats = 0;
  try {
    const gone = await db.query<{ chats: number; messages: number }>(`with oldchats as (
        delete from assistant."conversationChats"
        where ((deleted_at is null and updated_at < $1) or (deleted_at is not null and deleted_at < $2))
          and not (workspace_id = any($3::text[]))
        returning workspace_id, user_id, chat_id
      ), gone as (
        delete from assistant."conversationMessages" m using oldchats c
        where m.workspace_id = c.workspace_id and m.user_id = c.user_id and m.chat_id = c.chat_id returning 1
      )
      select (select count(*) from oldchats)::int as chats, (select count(*) from gone)::int as messages`, [cutoff, deletedCutoff, held]);
    chats = Number(gone.rows[0]?.chats ?? 0);
    messageCount += Number(gone.rows[0]?.messages ?? 0);
  } catch (err) {
    if (!isMissingRelation(err)) throw err;
  }
  return { messages: messageCount, chats };
}

/** How long a finished Flo reply waits for a person whose connection dropped. */
export const TURN_RESULT_TTL_MINUTES = 60;

/**
 * Keeps a finished reply under the turn id the browser chose, so a browser that lost the connection
 * (a sleeping laptop, a locked phone) can fetch it when the person comes back. Old replies go first.
 */
export async function saveTurnResult(db: Runner, workspaceId: string, userId: string, turnId: string, reply: Record<string, unknown>): Promise<void> {
  await db.query(`delete from assistant."turnResults" where created_at < now() - make_interval(mins => $1)`, [TURN_RESULT_TTL_MINUTES]);
  await db.query(`insert into assistant."turnResults" (workspace_id, user_id, turn_id, reply) values ($1, $2, $3, $4::jsonb)
    on conflict (workspace_id, user_id, turn_id) do update set reply = excluded.reply, created_at = now()`,
  [workspaceId, userId, turnId, JSON.stringify(reply)]);
}

/** The reply of this person's turn in this workspace, or null while it is still running (or after an hour). */
export async function readTurnResult(db: Runner, workspaceId: string, userId: string, turnId: string): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query<{ reply: Record<string, unknown> }>(
    `select reply from assistant."turnResults" where workspace_id = $1 and user_id = $2 and turn_id = $3
      and created_at >= now() - make_interval(mins => $4)`, [workspaceId, userId, turnId, TURN_RESULT_TTL_MINUTES]);
  return rows[0]?.reply ?? null;
}

/** Used by tests and code that needs a fresh chat id; the id itself names no person or book data. */
export const newChatId = () => randomUUID();
