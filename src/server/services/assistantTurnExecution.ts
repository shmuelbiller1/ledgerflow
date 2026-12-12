/** Durable claims for Flo turns, draft-capable sandbox turns and live-read turns alike.
 * Never take over or rerun an abandoned claim. */
import { createHmac, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Runner } from '../db/pg/sql';
import { CommandRefusal } from '../utils/commandExecutor';

export type TurnScope = 'sandbox' | 'live';

export interface TurnExecution {
  workspaceId: string; userId: string; turnId: string; attemptId: string;
  scope: TurnScope;
  /** Null for a live-read claim: a live turn has no sandbox to bind to. */
  sandboxId: string | null;
}
interface Existing {
  sandbox_id: string | null; scope: TurnScope; request_hash: string; state: 'running' | 'completed' | 'abandoned';
  response_status: number | null; reply: Record<string, unknown> | null; fresh: boolean;
}
export type Claim = { kind: 'claimed'; execution: TurnExecution }
  | { kind: 'replay'; status: number; reply: Record<string, unknown> }
  | { kind: 'pending' | 'expired' | 'mismatch' };

// Same key + validated request, not the question itself, is retained. Scope is checked separately.
export function turnRequestHash(question: string): string {
  const salt = process.env.SYSTEM_SALT;
  if (!salt) throw new Error('SYSTEM_SALT is required for turn execution');
  return createHmac('sha256', salt).update(JSON.stringify({ question })).digest('hex');
}

/**
 * Live-read claims have no sandbox whose deletion could cascade them away, so their row count is bounded
 * by a renewable window instead of by sandbox lifetime: only claims created within this window count toward
 * the limit, while older tombstones remain for deduplication. Keeps a long-lived viewer from locking out.
 */
export const LIVE_LIMIT_WINDOW = '1 hour';

/**
 * Live claims have no sandbox cascade, so their tombstones must be bounded without ever freeing the
 * (workspace_id, user_id, turn_id) key. Housekeeping compacts a completed live claim past this age to a
 * minimal tombstone (reply nulled) and RETAINS the row, so the unique key still blocks a late retry from
 * re-executing the expired turn ID. Deleting the row would let the same turn ID claim again — this window
 * is the age at which the row is compacted, not deleted. Open and interrupted live claims are never
 * compacted here (erasure handles those).
 */
export const LIVE_TOMBSTONE_RETENTION = '7 days';

/**
 * A live claim still in 'running' after this window was interrupted (the request was dropped) and will
 * never complete on its own. Housekeeping abandons it so it does not linger as a live 'running' record.
 * The window is far longer than any provider call, so a claim that is still executing is never abandoned;
 * the retained row still blocks its turn ID from re-running the model.
 */
export const LIVE_INTERRUPTED_WINDOW = '2 hours';

/** Classify an already-claimed row against this request: mismatch, in-progress, replay, or expired. */
function classifyExisting(old: Existing, binding: Omit<TurnExecution, 'attemptId'>, hash: string): Claim {
  return old.scope !== binding.scope
    || old.sandbox_id !== (binding.sandboxId ? binding.sandboxId.toLowerCase() : null)
    || old.request_hash !== hash
    ? { kind: 'mismatch' }
    : old.state === 'running' ? { kind: 'pending' }
    : old.state === 'abandoned' ? { kind: 'expired' }
    : old.fresh && old.reply && old.response_status ? { kind: 'replay', reply: old.reply, status: old.response_status }
    : { kind: 'expired' };
}

/**
 * Serialize the claim; for a sandbox turn, the sandbox row and its per-sandbox limit; for a live-read
 * turn, the person's per-workspace live claim limit. No model runs under a lock.
 */
export async function claimTurn(pool: Pool, binding: Omit<TurnExecution, 'attemptId'>, question: string): Promise<Claim> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (binding.scope === 'sandbox') {
      const { rows: sandbox } = await client.query(`select id from sandbox.sandboxes
        where id = $1 and workspace_id = $2 and person_id = $3 and status = 'open' and expires_at > statement_timestamp() for update`,
      [binding.sandboxId, binding.workspaceId, binding.userId]);
      if (!sandbox.length) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
    } else {
      // A live claim takes no sandbox row to lock, so serialize the limit check and insert per
      // person/workspace: two concurrent requests with different turn IDs must not both read 999 and
      // both insert (the unique index does not conflict for different IDs). Held through commit.
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`turn-live-limit:${binding.workspaceId}:${binding.userId}`]);
    }
    const hash = turnRequestHash(question), attemptId = randomUUID();
    const selectClaim = () => client.query<Existing>(`select sandbox_id::text, scope, request_hash, state, response_status, reply,
      completed_at >= now() - interval '1 hour' as fresh from assistant."turnExecutions"
      where workspace_id = $1 and user_id = $2 and turn_id = $3`, [binding.workspaceId, binding.userId, binding.turnId]);
    const { rows: [old] } = await selectClaim();
    let result: Claim;
    if (old) {
      result = classifyExisting(old, binding, hash);
    } else {
      // A live-read claim has no sandbox row to count against; only claims within the renewable window
      // count, so the limit resets as old tombstones age out while tombstones stay for deduplication.
      const { rows: [count] } = await client.query<{ n: number }>(binding.scope === 'sandbox'
        ? 'select count(*)::int as n from assistant."turnExecutions" where sandbox_id = $1'
        : `select count(*)::int as n from assistant."turnExecutions" where workspace_id = $1 and user_id = $2 and scope = $3 and created_at > now() - interval '${LIVE_LIMIT_WINDOW}'`,
      binding.scope === 'sandbox' ? [binding.sandboxId] : [binding.workspaceId, binding.userId, binding.scope]);
      if (count.n >= 1000) throw new CommandRefusal(binding.scope === 'sandbox'
        ? 'This draft has reached its turn limit. Open a new draft.'
        : 'This workspace has reached its turn limit. Try again later.', 409, 'TURN_LIMIT');
      // Reuse across sandboxes, workspaces or scopes may race: the person/turn unique index permits only one winner.
      const inserted = await client.query(`insert into assistant."turnExecutions" (workspace_id,user_id,turn_id,sandbox_id,scope,request_hash,attempt_id)
        values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
      [binding.workspaceId, binding.userId, binding.turnId, binding.sandboxId, binding.scope, hash, attemptId]);
      if (inserted.rowCount === 1) {
        result = { kind: 'claimed', execution: { ...binding, attemptId } };
      } else {
        // A concurrent claim won the insert. Re-read and classify it before responding, so an identical
        // concurrent retry reports in-progress (recoverable) instead of a terminal mismatch.
        const { rows: [winner] } = await selectClaim();
        result = winner ? classifyExisting(winner, binding, hash) : { kind: 'mismatch' };
      }
    }
    await client.query('commit');
    return result;
  } catch (error) { await client.query('rollback'); throw error; }
  finally { client.release(); }
}

/** Run inside the same transaction and after the sandbox lock, before each draft write. */
export async function markTurnDraft(runner: Runner, execution: TurnExecution): Promise<void> {
  const result = await runner.query(`update assistant."turnExecutions" set draft_count = draft_count + 1
    where workspace_id = $1 and user_id = $2 and turn_id = $3 and sandbox_id is not distinct from $4 and scope = $5 and attempt_id = $6 and state = 'running'`,
  [execution.workspaceId, execution.userId, execution.turnId, execution.sandboxId, execution.scope, execution.attemptId]);
  if (result.rowCount !== 1) throw new CommandRefusal('Turn execution is no longer active. Review the draft.', 409, 'TURN_INTERRUPTED');
}

export async function completeTurn(runner: Runner, execution: TurnExecution, status: number, reply: Record<string, unknown>): Promise<void> {
  const result = await runner.query(`update assistant."turnExecutions" set state = 'completed', response_status = $7, reply = $8::jsonb, completed_at = now()
    where workspace_id = $1 and user_id = $2 and turn_id = $3 and sandbox_id is not distinct from $4 and scope = $5 and attempt_id = $6 and state = 'running'`,
  [execution.workspaceId, execution.userId, execution.turnId, execution.sandboxId, execution.scope, execution.attemptId, status, JSON.stringify(reply)]);
  // A live-read claim has no draft to review; only a sandbox turn can have drafted changes.
  if (result.rowCount !== 1) throw new CommandRefusal(execution.scope === 'live'
    ? 'The turn execution is no longer active. Start a new question to get a fresh answer.'
    : 'Turn execution is no longer active. Review the draft.', 409, 'TURN_INTERRUPTED');
}

export async function readExecution(runner: Runner, binding: Omit<TurnExecution, 'attemptId'>): Promise<Exclude<Claim, { kind: 'claimed' }> | null> {
  const { rows: [old] } = await runner.query<Existing>(`select sandbox_id::text, scope, request_hash, state, response_status, reply,
    completed_at >= now() - interval '1 hour' as fresh from assistant."turnExecutions"
    where workspace_id = $1 and user_id = $2 and turn_id = $3 and sandbox_id is not distinct from $4 and scope = $5`,
  [binding.workspaceId, binding.userId, binding.turnId, binding.sandboxId, binding.scope]);
  if (!old) return null;
  return old.state === 'running' ? { kind: 'pending' }
    : old.state === 'abandoned' ? { kind: 'expired' }
    : old.fresh && old.reply && old.response_status ? { kind: 'replay', status: old.response_status, reply: old.reply } : { kind: 'expired' };
}
