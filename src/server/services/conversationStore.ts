/**
 * Storage for Flo's optional memory: assistant."memorySettings" and assistant."conversationMessages".
 * Every read, write and delete names the workspace AND the person; nothing reaches across either.
 * Messages older than MEMORY_RETENTION_DAYS are deleted when that person's memory is next read.
 */
import type { Firestore } from '../db/firestore';
import type { Runner } from '../db/pg/sql';
import { DEFAULT_MEMORY_SETTINGS, redactSecrets, type MemoryRole, type MemorySettings, type StoredMessage } from './conversationMemory';

export const MEMORY_RETENTION_DAYS = 365;
/** At most this many originals are read for one turn's context. */
const CONTEXT_ROWS = 400;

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

/** Retries for a key collision when several turns save at once (see appendMessages). */
const MAX_APPEND_ATTEMPTS = 50;

/**
 * Appends one turn's messages in a single statement, so a question and its answer stay together and in order.
 * Two turns at once can pick the same next number; the loser gets a key conflict and retries with the new
 * number, so no message is dropped (Codex #1071).
 */
export async function appendMessages(db: Runner, workspaceId: string, userId: string, messages: Array<{ role: MemoryRole; content: string }>,
  guard?: { turnStartedAt: Date }): Promise<void> {
  const rows = messages.map(m => ({ role: m.role, content: redactSecrets(m.content).slice(0, 20000) })).filter(m => m.content.trim());
  if (!rows.length) return;
  for (let attempt = 0; ; attempt++) {
    try {
      // a turn saves only if memory is still on and nothing was changed or deleted since the turn began (Codex #1071)
      await db.query(`insert into assistant."conversationMessages" (workspace_id, user_id, seq, role, content)
        select $1, $2, base.m + r.ord, r.role, r.content
        from (select coalesce(max(seq), 0) as m from assistant."conversationMessages" where workspace_id = $1 and user_id = $2) base,
             unnest($3::text[], $4::text[]) with ordinality as r(role, content, ord)
        where $5::timestamptz is null or exists (select 1 from assistant."memorySettings" s where s.workspace_id = $1 and s.user_id = $2
          and s.enabled and s.updated_at <= $5::timestamptz and (s.cleared_at is null or s.cleared_at < $5::timestamptz))`,
        [workspaceId, userId, rows.map(r => r.role), rows.map(r => r.content), guard?.turnStartedAt ?? null]);
      return;
    } catch (err) {
      // every round of collisions has one winner, so N writers in flight need at most N tries; a short random pause
      // spreads them out. A fixed cap of 5 lost the sixth of six simultaneous turns (main CI, 2 Dec).
      if ((err as { code?: string }).code !== '23505' || attempt >= MAX_APPEND_ATTEMPTS - 1) throw err;
      await new Promise(resolve => setTimeout(resolve, 2 + Math.floor(Math.random() * 8 * Math.min(attempt + 1, 5))));
    }
  }
}

/** Restores archived messages in order, each with its original date (secrets removed again on the way in). */
export async function importMessages(db: Runner, workspaceId: string, userId: string,
  messages: Array<{ role: MemoryRole; content: string; createdAt: string }>): Promise<void> {
  const rows = messages
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && !Number.isNaN(Date.parse(m.createdAt)))
    .map(m => ({ role: m.role, content: redactSecrets(m.content).slice(0, 20000), createdAt: new Date(m.createdAt).toISOString() }))
    .filter(m => m.content.trim());
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    await db.query(`insert into assistant."conversationMessages" (workspace_id, user_id, seq, role, content, created_at)
      select $1, $2, base.m + r.ord, r.role, r.content, r.created_at
      from (select coalesce(max(seq), 0) as m from assistant."conversationMessages" where workspace_id = $1 and user_id = $2) base,
           unnest($3::text[], $4::text[], $5::timestamptz[]) with ordinality as r(role, content, created_at, ord)`,
      [workspaceId, userId, batch.map(r => r.role), batch.map(r => r.content), batch.map(r => r.createdAt)]);
  }
}

/** The newest originals for a turn's context, oldest first; also applies the retention limit. */
/** Removes this person's messages older than the retention limit; run before every read (Codex #1071). */
async function applyRetention(db: Runner, workspaceId: string, userId: string): Promise<void> {
  await db.query(`delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 and created_at < now() - make_interval(days => $3)`,
    [workspaceId, userId, MEMORY_RETENTION_DAYS]);
}

export async function readMessages(db: Runner, workspaceId: string, userId: string, limit = CONTEXT_ROWS): Promise<StoredMessage[]> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ seq: string | number; role: MemoryRole; content: string; created_at: Date | string }>(
    `select seq, role, content, created_at from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 order by seq desc limit $3`,
    [workspaceId, userId, limit]);
  return rows.reverse().map(r => ({ seq: Number(r.seq), role: r.role, content: r.content, createdAt: new Date(r.created_at).toISOString() }));
}

/** How many messages are saved, without reading them (Codex #1071). */
export async function countMessages(db: Runner, workspaceId: string, userId: string): Promise<number> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ n: string }>('select count(*) as n from assistant."conversationMessages" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  return Number(rows[0]?.n ?? 0);
}

/** Every saved message, for the person's export. */
export async function exportMessages(db: Runner, workspaceId: string, userId: string): Promise<Array<StoredMessage & { version: number; provenance: string }>> {
  await applyRetention(db, workspaceId, userId);
  const { rows } = await db.query<{ seq: string | number; role: MemoryRole; content: string; created_at: Date | string; version: number; provenance: string }>(
    `select seq, role, content, created_at, version, provenance from assistant."conversationMessages" where workspace_id = $1 and user_id = $2 order by seq`,
    [workspaceId, userId]);
  return rows.map(r => ({ seq: Number(r.seq), role: r.role, content: r.content, createdAt: new Date(r.created_at).toISOString(), version: r.version, provenance: r.provenance }));
}

/** Deletes this person's saved conversation in this workspace. Returns how many messages went. */
export async function clearMessages(db: Runner, workspaceId: string, userId: string): Promise<number> {
  // marks the moment, so an answer still being written cannot bring the messages back (Codex #1071)
  await db.query(`insert into assistant."memorySettings" (workspace_id, user_id, cleared_at) values ($1, $2, now())
    on conflict (workspace_id, user_id) do update set cleared_at = now()`, [workspaceId, userId]);
  const res = await db.query('delete from assistant."conversationMessages" where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
  return res.rowCount ?? 0;
}

/** Account deletion: everything this person saved, in every workspace. */
export async function forgetPerson(db: Runner, userId: string): Promise<void> {
  await db.query('delete from assistant."turnExecutions" where user_id = $1', [userId]);
  await db.query('delete from assistant."turnResults" where user_id = $1', [userId]);
  await db.query('delete from assistant."conversationMessages" where user_id = $1', [userId]);
  await db.query('delete from assistant."memorySettings" where user_id = $1', [userId]);
}

/** Workspace purge: everyone's memory in that workspace. */
export async function forgetWorkspace(db: Runner, workspaceId: string): Promise<void> {
  await db.query('delete from assistant."turnExecutions" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."turnResults" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."conversationMessages" where workspace_id = $1', [workspaceId]);
  await db.query('delete from assistant."memorySettings" where workspace_id = $1', [workspaceId]);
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
