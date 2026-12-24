/**
 * The one-time setup credit (owner, 24 Dec 2026): every person gets 25 cents of AI, once, to set up their business.
 *
 * It belongs to the person, not to the workspace, so a second workspace brings no second credit. It is a pot of its own:
 * setup never uses up the month's credits, and questions to Flo never use up the setup credit. What was used is the sum of the
 * person's own setup rows among the AI traces; there is no balance to change by hand.
 */
import { randomUUID } from 'node:crypto';
import { RESERVED_SETUP_CREDITS, SETUP_AI_CREDITS } from '../../lib/aiCredits';
import type { Firestore } from '../db/firestore';

export const SETUP_TRACE = 'BUSINESS_SETUP';
/** A hold whose setup never ended (the server stopped) is given back after this time. */
const HOLD_MS = 10 * 60_000;
/** A failed plan costs the person nothing but costs us, so one person may have only this many of them in 24 hours. */
export const FAILED_SETUPS_A_DAY = 5;

interface Runner { query: <T extends Record<string, unknown>>(sql: string, values: unknown[]) => Promise<{ rows: T[] }> }

export async function setupCreditsUsed(db: Firestore, uid: string, now = new Date(), runner: Runner = db.pool as unknown as Runner): Promise<number> {
  const { rows } = await runner.query<{ used: string }>(
    `select coalesce(sum((data->>'aiCredits')::numeric) filter (where not (coalesce(data->'assistantTurn'->>'reserved', '') = 'true'
              and data->>'timestamp' < $3)), 0)::text as used
       from ${db.tableSource('billingLedgerTraces')} where data->>'uid' = $1 and data->>'algorithmName' = $2`,
    [uid, SETUP_TRACE, new Date(now.getTime() - HOLD_MS).toISOString()]);
  return Number(rows[0]?.used ?? 0);
}

export const setupCreditsLeft = (used: number) => Math.max(0, Math.floor(SETUP_AI_CREDITS - used));

/** Plans that failed in the last 24 hours, also those the server never finished; one being worked on now is not a failure. */
async function failedSetups(db: Firestore, uid: string, now: Date, runner: Runner): Promise<number> {
  const { rows } = await runner.query<{ failed: number }>(
    `select count(*)::int as failed from ${db.tableSource('billingLedgerTraces')}
      where data->>'uid' = $1 and data->>'algorithmName' = $2 and data->>'timestamp' >= $3 and data->'assistantTurn'->>'ok' = 'false'
        and (coalesce(data->'assistantTurn'->>'reserved', '') <> 'true' or data->>'timestamp' < $4)`,
    [uid, SETUP_TRACE, new Date(now.getTime() - 24 * 60 * 60_000).toISOString(), new Date(now.getTime() - HOLD_MS).toISOString()]);
  return Number(rows[0]?.failed ?? 0);
}

/** Holds credit before the model is called, one person at a time, so two setups at once cannot both spend the last of it. */
export async function reserveSetupCredit(db: Firestore, workspaceId: string, uid: string, now = new Date()): Promise<{ id: string } | 'credit-used' | 'too-many-failed'> {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local lock_timeout = '5s'`);
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`setup-credit:${uid}`]);
    const left = SETUP_AI_CREDITS - await setupCreditsUsed(db, uid, now, client as unknown as Runner);
    if (left < 1) { await client.query('rollback'); return 'credit-used'; }
    if (await failedSetups(db, uid, now, client as unknown as Runner) >= FAILED_SETUPS_A_DAY) { await client.query('rollback'); return 'too-many-failed'; }
    const id = `trace-${randomUUID()}`;
    const row = { id, workspaceId, uid, algorithmName: SETUP_TRACE, timestamp: now.toISOString(), calls: [], aiCredits: Math.min(RESERVED_SETUP_CREDITS, left),
      assistantTurn: { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false } };
    await client.query(`insert into ${db.tableSource('billingLedgerTraces')} (id, data) values ($1, $2::jsonb)`, [id, JSON.stringify(row)]);
    await client.query('commit');
    return { id };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
