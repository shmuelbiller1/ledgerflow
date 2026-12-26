import { randomUUID } from 'node:crypto';
import { Firestore } from '../../server/db/firestore';

const TABLES = ['billingLedgerTraces', 'backgroundJobs', 'agentRuns', 'documents'];

/** Create a disposable workspace for an AI-credit database test. */
export async function createAiCreditWorkspace(db: Firestore, prefix: string, fields: Record<string, unknown> = {}) {
  const workspaceId = `${prefix}-${randomUUID()}`;
  const ws = { id: workspaceId, currency: 'USD', plan: 'free', rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } }, ...fields };
  await db.collection('workspaces').doc(workspaceId).set(ws);
  return { workspaceId, ws };
}

/** Remove every disposable workspace and the rows keyed to it. */
export async function deleteAiCreditWorkspaces(db: Firestore, workspaceIds: readonly string[]): Promise<void> {
  for (const table of TABLES) {
    await db.pool.query(`delete from ${db.tableSource(table)} where workspace_id = any($1)`, [workspaceIds]).catch(() => undefined);
  }
  for (const id of workspaceIds) await db.collection('workspaces').doc(id).delete().catch(() => undefined);
}

/** One connected database and disposable workspace, cleaned up when `cleanup` runs. */
export async function setupAiCreditWorkspace(prefix: string, fields: Record<string, unknown> = {}) {
  const db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 2 });
  const { workspaceId, ws } = await createAiCreditWorkspace(db, prefix, fields);
  const cleanup = async () => {
    await deleteAiCreditWorkspaces(db, [workspaceId]);
    await db.pool.end();
  };
  return { db, workspaceId, ws, cleanup };
}
