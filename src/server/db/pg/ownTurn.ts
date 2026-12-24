import type { Runner } from './sql';

/** What a save that writes the history holds from before it reads the last line: it lets others save, but not take a turn. */
export const joinHistoryWriters = (runner: Runner) => runner.query('lock table public."auditLogs" in row exclusive mode');

/**
 * Lets this save finish before any other save commits. A save writes the history (`auditLogs`) as one of its last steps, so
 * holding that table lets others read and prepare but not commit first, and only a save that commits first can stop this
 * one. It is held for this one save only. LOCK TABLE must be the first statement: the transaction's view of the data is
 * then taken after the wait, so it includes what the others saved. Waiting is bounded, because new saves queue behind it;
 * a wait that runs out just goes on beside the others.
 */
export async function waitForOwnTurn(runner: Runner, waitMs = 2_000): Promise<void> {
  // Should the server stop in the middle of its turn, the database gives the turn up by itself.
  await runner.query("set local idle_in_transaction_session_timeout = '10s'");
  await runner.query(`set local lock_timeout = '${Math.trunc(waitMs)}ms'`);
  await runner.query('savepoint own_turn');
  try {
    await runner.query('lock table public."auditLogs" in share row exclusive mode');
  } catch (err) {
    const code = (err as { code?: string }).code;
    // 55P03: someone is writing for longer than that. 42P01: a database without the history table.
    if (code !== '55P03' && code !== '42P01') throw err;
    await runner.query('rollback to savepoint own_turn');
  }
  await runner.query('set local lock_timeout to default');
}
