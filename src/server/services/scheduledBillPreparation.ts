import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { workspaceRole } from '../../lib/periodLock';
import { automationStopped, booksAtRest, type ScheduledWorkSwitch } from '../../lib/scheduledWork';
import { normalizeEvidenceSource, type EvidenceSourceDocument } from '../integrations/evidenceIntake';
import { NIGHT_KEY } from '../jobs/backgroundJobs';
import { startEvidenceIntakeRun } from './agentRuns';
import { addDays, RUN_KEPT_DAYS } from './agentRunWorkerSupport';
import { isAssistantWorldScoped } from './agentOperations';

const MAX_FILES = 50;
/** Files that turn out to be unusable are looked past, up to this many a day. */
const MAX_LOOKED_AT = 200;
const WRITERS = ['owner', 'accountant', 'bookkeeper'];

/**
 * Once a day, and only where a person turned it on: start one preparation run for the new scanned files of a workspace.
 * It is the same run a person starts from the Vault, so it makes draft bills only and posts nothing. A file that was in
 * any run before, is linked, waits for a supplier's accept or was added before the switch is left alone. So is a file
 * older than runs are kept: past that nothing says any more whether a person stopped its run. One unusable file never
 * holds up the others. The person's access is read again each day, here and at every write.
 */
export async function startScheduledBillPreparation(db: Firestore, now = new Date()): Promise<{ workspaces: number; started: number; files: number; skipped: number; errors: number }> {
  const result = { workspaces: 0, started: 0, files: 0, skipped: 0, errors: 0 };
  const found = await db.readRows<{ id: string; data: Record<string, unknown> }>(
    `select id, data from ${db.tableSource('workspaces')} where data->'scheduledWorkflows'->'prepareBills'->>'enabled' = 'true' order by id`, []);
  for (const { id: workspaceId, data } of found) {
    result.workspaces++;
    const { byUid, at } = (data.scheduledWorkflows as { prepareBills: ScheduledWorkSwitch }).prepareBills;
    if (booksAtRest(data) || automationStopped(data) || isAssistantWorldScoped(data) || !byUid || !at || !WRITERS.includes(String(workspaceRole(data as never, byUid)))) { result.skipped++; continue; }
    try {
      const one = await prepareWorkspaceBills(db, { workspaceId, byUid, since: at, now });
      result.started += one.started;
      result.files += one.files;
    } catch (error) {
      // one workspace must not stop the others
      result.errors++;
      console.error(`[scheduledBillPreparation] failed for workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** One workspace's new scanned files, started as the same evidence run a person starts from the Vault. */
export async function prepareWorkspaceBills(
  db: Firestore,
  input: { workspaceId: string; byUid: string; since: string; now: Date },
): Promise<{ started: number; files: number; runId?: string; more?: boolean }> {
  const { workspaceId, byUid, since, now } = input;
  const files = await db.readRows<{ id: string }>(
    `select d.id from ${db.tableSource('documents')} d
      where d.workspace_id = $1 and d.data->>'createdAt' >= $2 and d.data->>'createdAt' > $3 and d.data->>'createdAt' <= $4
        and d.data->>'fileUrl' ~* '^data:[^,]*;base64,'
        and btrim(coalesce(d.data->'metadata'->>'ocrText', '')) <> ''
        and coalesce(d.data->>'linkedId', '') = '' and coalesce(d.data->>'linkedTransactionId', '') = ''
        and coalesce(d.data->>'source', '') <> 'vendor_portal' and coalesce(d.data->>'deleteAfter', '') = ''
        and not exists (select 1 from ${db.tableSource('agentRuns')} r where r.workspace_id = $1 and r.data->'documentIds' ? d.id)
      order by d.data->>'createdAt', d.id limit $5`, [workspaceId, since, addDays(now.toISOString(), -RUN_KEPT_DAYS), now.toISOString(), MAX_LOOKED_AT]);
  const documentIds: string[] = [];
  let more = false;
  for (const { id } of files) {
    if (documentIds.length === MAX_FILES) { more = true; break; }
    if (await usable(db, workspaceId, id)) documentIds.push(id);
  }
  if (documentIds.length === 0) return { started: 0, files: 0, more };
  const key = crypto.createHash('sha256').update(documentIds.join('\n')).digest('hex').slice(0, 32);
  const { run, created } = await startEvidenceIntakeRun(db, { workspaceId, actorUser: { uid: byUid } as RequestUser, documentIds, idempotencyKey: `${NIGHT_KEY}${key}`, now });
  return created ? { started: 1, files: documentIds.length, runId: run.id, more } : { started: 0, files: 0, runId: run.id, more };
}

/** The check a run makes of all its files before it starts, for one file: a run with an unusable file never starts. */
async function usable(db: Firestore, workspaceId: string, id: string): Promise<boolean> {
  const doc = (await db.collection('documents').doc(id).get()).data() as EvidenceSourceDocument | undefined;
  if (!doc) return false;
  return normalizeEvidenceSource(db, { workspaceId, doc: { ...doc, id }, link: null }).then(() => true, () => false);
}
