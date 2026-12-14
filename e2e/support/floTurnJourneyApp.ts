import type { AddressInfo } from 'node:net';
import type { Request } from 'express';

/**
 * FLO-12 unmocked browser-to-PostgreSQL failure journey.
 *
 * A real Express server that mounts the production `createSandboxPersonRouter` against the isolated
 * test PostgreSQL, with a scripted model client injected through the router's own `modelClient`
 * dependency (the same seam `flo12-reminder-http` uses). Nothing is stubbed at the HTTP boundary:
 * the browser's `/api/**` calls are proxied here, so the turn claim, the draft commit and the
 * interrupted-turn recovery all run against real PostgreSQL rows.
 *
 * The model client is scripted to draft a step (which commits to the sandbox in PostgreSQL) and
 * then throw on the next model call, so the turn's `runTurn` rejects and the handler answers
 * 503 `TURN_UNCERTAIN` — the recovery state a dropped connection produces. A third model call
 * (the retry turn) returns a plain text answer, so the recovery path is exercised end to end.
 *
 * Authentication is injected at this boundary; this does not certify hosted sign-in.
 */
async function start() {
  const workspaceId = process.env.FLO_TURN_WORKSPACE_ID!;
  const uid = process.env.FLO_TURN_TEST_UID!;
  const url = process.env.LF_TEST_DATABASE_URL;
  if (!url) throw new Error('FLO-12 turn journey requires LF_TEST_DATABASE_URL (isolated test Postgres).');
  process.env.DATABASE_URL = url;
  const [{ default: express }, { getDb }, { createSandboxPersonRouter }, { openSandbox }] = await Promise.all([
    import('express'),
    import('../../src/server/db/firestore'),
    import('../../src/server/routes/sandboxRoutes'),
    import('../../src/server/commands/sandboxReview'),
  ]);
  const db = getDb();
  const owner = { uid, email: 'owner@example.test', aal: 'aal2' };
  // Safety net: a previous run that crashed before cleanup can leave this person's open sandboxes
  // behind, which would trip the three-sandbox limit. The server gets a unique uid per test case
  // (floTurnJourneyServer), so this cleanup — keyed by that uid — only touches this case's rows and
  // cannot invalidate a concurrently running viewport case.
  await db.pool.query('delete from sandbox."sandboxSteps" where sandbox_id in (select id from sandbox.sandboxes where person_id = $1)', [uid]);
  await db.pool.query('delete from sandbox.sandboxes where person_id = $1', [uid]);
  await db.collection('workspaces').doc(workspaceId).set({
    uid, name: 'FLO-12 turn books', members: [uid], currency: 'USD', timezone: 'UTC',
  });
  // A minimal chart so the draft preview has an account to name; tasks.create itself does not post.
  await db.collection('chartAccounts').doc(`${workspaceId}-bank`).set({
    id: `${workspaceId}-bank`, workspaceId, name: 'Bank', type: 'asset', category: 'Cash', code: 'bank', currency: 'USD',
  });
  const sandbox = await openSandbox({ user: owner } as Request, workspaceId, db);

  // Scripted model client: the first turn drafts a reminder task (which commits to the sandbox in
  // PostgreSQL) and returns a text answer; the retry turn returns a plain text answer. The reply
  // storage for the first turn is then failed (a controlled fault injection, the same technique the
  // FLO-12 idempotency suite uses) so `completeTurn` throws after the draft committed — the handler
  // answers 503 `TURN_UNCERTAIN`, the recovery state a dropped connection produces. The draft stays
  // committed in PostgreSQL and the browser reloads it.
  const replies: Array<Record<string, unknown>> = [
    { functionCalls: [{ name: 'propose_batch', args: { steps: [{ command: 'tasks.create', input: { task: { assignee: uid, title: 'Chase overdue invoice', due: '2026-12-31' } } }] } }] },
    { text: 'The reminder task is ready for review.' },
  ];
  let modelCalls = 0;
  // Set when the first turn's final answer is produced: the next `completeTurn` (reply storage)
  // must fail, simulating a storage failure after the draft committed.
  let failComplete = false;
  const originalQuery = db.pool.query;
  db.pool.query = new Proxy(originalQuery, {
    apply(target, self, args) {
      if (failComplete && typeof args[0] === 'string' && args[0].includes("set state = 'completed'")) {
        failComplete = false;
        throw new Error('injected reply storage failure');
      }
      return Reflect.apply(target, self, args);
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
    Object.assign(req, { user: owner });
    next();
  }, createSandboxPersonRouter(db, {
    turnRateLimit: (_req, _res, next) => next(),
    modelClient: () => ({
      models: {
        generateContent: async () => {
          const next = replies[Math.min(modelCalls, replies.length - 1)];
          modelCalls++;
          // The first turn's final answer (the second model call) arms the reply-storage failure.
          if (modelCalls === 2) failComplete = true;
          return next;
        },
      },
    }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = async () => {
    try {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      // Sandbox rows live in the `sandbox` schema, which the public-table scan below does not cover.
      await db.pool.query('delete from sandbox."sandboxSteps" where sandbox_id in (select id from sandbox.sandboxes where workspace_id = $1)', [workspaceId]);
      await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      const tables = await db.pool.query<{ table_name: string }>(`select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name) where c.table_schema = 'public' and c.column_name = 'workspace_id' and t.table_type = 'BASE TABLE' and c.table_name <> 'workspaces'`);
      for (const { table_name: table } of tables.rows) await db.pool.query(`delete from public."${table.replaceAll('"', '""')}" where workspace_id = $1`, [workspaceId]);
      await db.pool.query('delete from public."workspaces" where id = $1', [workspaceId]);
    } finally { await db.terminate(); }
  };
  return { base, sandboxId: sandbox.id, close };
}

// Run through TSX rather than Playwright's browser transformer: production JSON imports remain unchanged.
try {
  const host = await start();
  process.send?.({ ready: host.base, sandboxId: host.sandboxId });
  let closing = false;
  process.on('message', async (message: { id: number; command: 'close' }) => {
    try {
      if (message.command === 'close') { await host.close(); closing = true; process.send?.({ id: message.id, value: true }, () => process.exit(0)); }
    } catch (error) { process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) }); }
  });
  process.on('disconnect', () => { if (!closing) void host.close().finally(() => process.exit(0)); });
} catch (error) { process.send?.({ error: error instanceof Error ? error.stack : String(error) }, () => process.exit(1)); }
