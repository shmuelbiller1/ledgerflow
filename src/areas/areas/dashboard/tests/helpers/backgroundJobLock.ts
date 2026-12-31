/**
 * Test files share one database and run side by side. A worker that takes every company's jobs (the daily job, or the
 * drain an enqueue starts) takes the ones another file has just queued, and that file finds its run done by someone else.
 * So a file that queues jobs holds this lock with the others that do (they each work on their own company), and a test
 * that runs a worker for everybody has it alone: it waits for them, and they wait for it.
 *
 * The number is the one the daily-job tests already use (security-sec13m, workspace-purge-db, retention).
 */
import pg from 'pg';

const KEY = 913013013;

export interface BackgroundJobLock {
  /** runs `work` while no other file has jobs waiting */
  alone<T>(work: () => Promise<T>): Promise<T>;
  release(): Promise<void>;
}

export async function holdBackgroundJobs(): Promise<BackgroundJobLock> {
  const client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
  await client.connect();
  await client.query('select pg_advisory_lock_shared($1)', [KEY]);
  return {
    async alone(work) {
      // given up first: two files that each held it and waited to have it alone would wait for ever
      await client.query('select pg_advisory_unlock_shared($1)', [KEY]);
      await client.query('select pg_advisory_lock($1)', [KEY]);
      try { return await work(); } finally {
        await client.query('select pg_advisory_unlock($1)', [KEY]);
        await client.query('select pg_advisory_lock_shared($1)', [KEY]);
      }
    },
    release: () => client.end(),
  };
}
