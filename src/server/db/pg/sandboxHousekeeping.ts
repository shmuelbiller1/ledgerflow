import type { Firestore } from '../pgFirestore';
import { LIVE_INTERRUPTED_WINDOW, LIVE_TOMBSTONE_RETENTION } from '../../services/assistantTurnExecution';

/**
 * SBX-1 housekeeping: a sandbox expires 7 days after it opens (`expires_at`). Overlay rows of a
 * closed or expired sandbox are deleted; the step list is kept for 30 more days so a person can
 * still see what was drafted, then the binding goes too. Runs from the daily maintenance job and
 * clears expired assistant reply bodies and touches sandbox storage: no real book row is read or written.
 */
export interface SandboxCleanupResult { expired: number; clearedOverlays: number; purged: number }

export async function cleanupSandboxes(db: Firestore, now = new Date()): Promise<SandboxCleanupResult> {
  // Answers have a one-hour delivery window; keep only the execution marker after it.
  await db.pool.query(`update assistant."turnExecutions" set reply = null
    where reply is not null and completed_at < $1::timestamptz - interval '1 hour'`, [now]);
  // Live-read claims have no sandbox cascade to bound them, and their (workspace_id, user_id, turn_id)
  // key is what blocks a late retry from re-executing an expired turn. Compact a completed live claim
  // past its retention to a minimal tombstone (reply nulled) and RETAIN the row: deleting it would free
  // the unique key and let the same turn ID run the model again. The row stays tiny, the table stays
  // bounded in data, and a late retry is still refused as expired. Open and interrupted claims are left
  // for erasure.
  await db.pool.query(`update assistant."turnExecutions" set reply = null
    where scope = 'live' and state = 'completed' and reply is not null
    and completed_at < $1::timestamptz - interval '${LIVE_TOMBSTONE_RETENTION}'`, [now]);
  // Bound interrupted live claims: a live claim still 'running' past this window was interrupted (the
  // request was dropped) and will never complete. Mark it abandoned so it does not linger as a live
  // 'running' record. The row is RETAINED (not deleted) so its turn ID key still blocks a late retry
  // from re-running the model — an abandoned claim is refused as expired, never re-executed. The window
  // is far longer than any provider call, so a claim that is still executing is never abandoned.
  await db.pool.query(`update assistant."turnExecutions" set state = 'abandoned', abandoned_at = now()
    where scope = 'live' and state = 'running' and created_at < $1::timestamptz - interval '${LIVE_INTERRUPTED_WINDOW}'`, [now]);
  const expired = await db.pool.query(`update sandbox.sandboxes set status = 'expired', overlay_bytes = 0
    where status = 'open' and expires_at <= $1`, [now]);
  const { rows: overlays } = await db.pool.query<{ table_name: string }>(`select table_name from information_schema.tables
    where table_schema = 'sandbox' and table_type = 'BASE TABLE' and table_name not in ('sandboxes', 'sandboxSteps')`);
  let clearedOverlays = 0;
  for (const { table_name: table } of overlays) {
    const res = await db.pool.query(`delete from sandbox."${table.replaceAll('"', '""')}"
      where sandbox_id in (select id from sandbox.sandboxes where status <> 'open')`);
    clearedOverlays += res.rowCount ?? 0;
  }
  const purged = await db.pool.query(`delete from sandbox.sandboxes
    where status <> 'open' and expires_at <= $1::timestamptz - interval '30 days'`, [now]);
  return { expired: expired.rowCount ?? 0, clearedOverlays, purged: purged.rowCount ?? 0 };
}
