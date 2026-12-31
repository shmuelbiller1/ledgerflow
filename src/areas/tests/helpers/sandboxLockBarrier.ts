/** Hold a real binding row lock until each HTTP call is queued behind it.
 * This is a fixture barrier, not a production hook, arbitrary timing assertion or
 * a replacement for the production SERIALIZABLE transaction/retry path.
 * Queue order is not commit order: a serialization retry may let a peer win.
 */
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import type { Pool } from 'pg';

export async function queuedSandboxCalls<T>(pool: Pool, sandboxId: string, calls: Array<() => Promise<T>>): Promise<T[]> {
  const blocker = await pool.connect();
  const pending: Promise<T>[] = [];
  let open = false;
  try {
    await blocker.query('BEGIN');
    open = true;
    const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM sandbox.sandboxes WHERE id = $1 FOR UPDATE', [sandboxId]);
    for (const call of calls) {
      const started = call();
      // Attach a handler immediately; cleanup below still observes every result.
      void started.catch(() => undefined);
      pending.push(started);
      const deadline = Date.now() + 10_000;
      let blocked = 0;
      do {
        const result = await pool.query<{ n: number }>(`WITH RECURSIVE waiters AS (
          SELECT pid, ARRAY[pid] AS path FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
          UNION ALL
          SELECT a.pid, w.path || a.pid FROM pg_stat_activity a JOIN waiters w ON w.pid = ANY(pg_blocking_pids(a.pid))
          WHERE NOT a.pid = ANY(w.path)
        ) SELECT count(DISTINCT pid)::int AS n FROM waiters`, [pid]);
        blocked = result.rows[0].n;
        if (blocked >= pending.length) break;
        await pause(20);
      } while (Date.now() < deadline);
      assert.ok(blocked >= pending.length, `Expected ${pending.length} HTTP transaction(s) waiting on the binding lock, found ${blocked}`);
    }
    await blocker.query('COMMIT');
    open = false;
    return await Promise.all(pending);
  } finally {
    // Release the barrier even when a request or assertion fails, then consume
    // all requests before the test's workspace/server cleanup can start.
    try { if (open) await blocker.query('ROLLBACK'); } finally { blocker.release(); }
    await Promise.allSettled(pending);
  }
}
