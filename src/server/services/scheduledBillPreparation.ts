import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { workspaceRole } from '../../lib/periodLock';
import { startEvidenceIntakeRun } from './agentRuns';

/** `scheduledWorkflows.prepareBills`: the runs are started as `byUid`, the person who turned it on, for files added since `at`. */
interface PrepareBillsSetting { enabled?: boolean; byUid?: string; at?: string }

const MAX_FILES = 50;
const WRITERS = ['owner', 'accountant', 'bookkeeper'];

/**
 * Once a day, and only where a person turned it on: start one preparation run for the new scanned files of a workspace.
 * It is the same run a person starts from the Vault, so it makes draft bills only and posts nothing. A file that was in
 * any run before, is linked, waits for a supplier's accept or was added before the switch is left alone. The person's
 * access is read again each day, here and at every write.
 */
export async function startScheduledBillPreparation(db: Firestore, now = new Date()): Promise<{ workspaces: number; started: number; files: number; skipped: number; errors: number }> {
  const result = { workspaces: 0, started: 0, files: 0, skipped: 0, errors: 0 };
  const found = await db.readRows<{ id: string; data: Record<string, unknown> }>(
    `select id, data from ${db.tableSource('workspaces')} where data->'scheduledWorkflows'->'prepareBills'->>'enabled' = 'true' order by id`, []);
  for (const { id: workspaceId, data } of found) {
    result.workspaces++;
    const { byUid, at } = (data.scheduledWorkflows as { prepareBills: PrepareBillsSetting }).prepareBills;
    if (data.deletedAt || !byUid || !at || !WRITERS.includes(String(workspaceRole(data as never, byUid)))) { result.skipped++; continue; }
    try {
      const files = await db.readRows<{ id: string }>(
        `select d.id from ${db.tableSource('documents')} d
          where d.workspace_id = $1 and d.data->>'createdAt' >= $2
            and d.data->>'fileUrl' ~* '^data:[^,]*;base64,'
            and btrim(coalesce(d.data->'metadata'->>'ocrText', '')) <> ''
            and coalesce(d.data->>'linkedId', '') = '' and coalesce(d.data->>'linkedTransactionId', '') = ''
            and coalesce(d.data->>'source', '') <> 'vendor_portal' and coalesce(d.data->>'deleteAfter', '') = ''
            and not exists (select 1 from ${db.tableSource('agentRuns')} r where r.workspace_id = $1 and r.data->'documentIds' ? d.id)
          order by d.data->>'createdAt', d.id limit $3`, [workspaceId, at, MAX_FILES]);
      if (files.length === 0) continue;
      const documentIds = files.map(file => file.id);
      const key = crypto.createHash('sha256').update(documentIds.join('\n')).digest('hex').slice(0, 32);
      const { created } = await startEvidenceIntakeRun(db, { workspaceId, actorUser: { uid: byUid } as RequestUser, documentIds, idempotencyKey: `scheduled:${key}`, now });
      if (created) { result.started++; result.files += documentIds.length; }
    } catch (error) {
      // one workspace must not stop the others
      result.errors++;
      console.error(`[scheduledBillPreparation] failed for workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}
