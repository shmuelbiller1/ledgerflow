import type { Runner } from './sql';

/**
 * Saves run beside each other, and PostgreSQL stops one of two that read and wrote the same index page, even when they
 * belong to different companies (40001). A save that keeps being stopped takes a turn: it waits until the saves under way
 * have ended and lets no other begin until it has ended itself, so nothing can stop it (ANY-19).
 *
 * Every save therefore holds a light lock on one table (`auditLogs`, which every database has) from its first statement;
 * a turn takes the lock that excludes it. The light lock never makes two ordinary saves wait. LOCK TABLE is used because
 * it does not fix the transaction's view of the data: after a wait, the save sees what the others saved.
 *
 * A callback must read through its transaction, not through `db`: during a turn the saves that wait hold the pool's
 * connections. A database update that changes `auditLogs` itself now makes every save wait, so keep it short.
 */
const TABLE = 'public."auditLogs"';
const BEGIN = 'begin isolation level serializable';
const codeOf = (err: unknown) => (err as { code?: string }).code;
const NO_SUCH_TABLE = '42P01';
const WAITED_TOO_LONG = '55P03';
/** A role that may only read the history, or only add lines to it, may not be allowed these locks. */
const NOT_ALLOWED = '42501';

export async function beginBesideOthers(runner: Runner): Promise<void> {
  try {
    // one message to the database, as a plain "begin" is
    await runner.query(`${BEGIN}; lock table ${TABLE} in row share mode`);
  } catch (err) {
    if (![NO_SUCH_TABLE, NOT_ALLOWED].includes(codeOf(err) || '')) throw err;
    await runner.query('rollback');
    await runner.query(BEGIN);
  }
}

/** Waiting is bounded, because new saves queue behind it; when the time is up the save goes on beside the others. */
export async function beginOwnTurn(runner: Runner, waitMs = 2_000): Promise<void> {
  await runner.query(BEGIN);
  await runner.query(`set local lock_timeout = '${Math.trunc(waitMs)}ms'`);
  // Should the server stop in the middle of its turn, the database gives the turn up by itself.
  await runner.query("set local idle_in_transaction_session_timeout = '10s'");
  try {
    await runner.query(`lock table ${TABLE} in exclusive mode`);
    await runner.query('set local lock_timeout to default');
  } catch (err) {
    if (![WAITED_TOO_LONG, NO_SUCH_TABLE, NOT_ALLOWED].includes(codeOf(err) || '')) throw err;
    await runner.query('rollback');
    await beginBesideOthers(runner);
  }
}
