/**
 * #1625 E19: checks that a correction recorded by a connected app touches only work that same connection recorded.
 * The read happens inside the saving transaction on every recording path, so a change after the draft was shown or
 * between the pre-check and the save is caught.
 */
import type { Firestore } from '../db/firestore';
import type { Runner } from '../db/pg/sql';
import type { StoredStep } from '../db/pg/sandboxReviewStore';
import { isPostable } from '../../lib/txFilters';
import {
  CORRECTION_OWN_WORK_WAIT, correctionOriginProblem, correctionTargetOf,
  type CorrectionApp, type CorrectionTargets,
} from '../../lib/recordingRules';

export interface CorrectionRow {
  id: string;
  data: Record<string, unknown>;
}

export interface CorrectionRead {
  entries: CorrectionRow[];
  /** a record named by the correction does not exist in these books (or has no live posting) */
  missing: boolean;
  /** the audit history of the target records and document, to catch a person's change or approval after recording */
  history?: CorrectionRow[];
}

interface ReadOps {
  doc(collection: string, workspaceId: string, id: string): Promise<CorrectionRow | null>;
  where(collection: string, workspaceId: string, field: string, value: string): Promise<CorrectionRow[]>;
  audit(workspaceId: string, entityIds: readonly string[]): Promise<CorrectionRow[]>;
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

function metadataOf(row: CorrectionRow): Record<string, unknown> {
  return asObject(row.data.metadata) ?? {};
}

/** The live postings of a document or delivery: not reversals, still postable, and not themselves reversed. */
function liveEntries(rows: CorrectionRow[]): CorrectionRow[] {
  const reversed = new Set(rows
    .filter(row => metadataOf(row).isReversal === true)
    .map(row => String(metadataOf(row).reversesTxId ?? metadataOf(row).reversedTransactionId ?? ''))
    .filter(Boolean));
  return rows.filter(row => metadataOf(row).isReversal !== true && isPostable(row.data as never) && !reversed.has(row.id));
}

async function readCorrectionEntries(ops: ReadOps, workspaceId: string, step: Pick<StoredStep, 'command' | 'input'>): Promise<CorrectionRead | null> {
  const target: CorrectionTargets | null = correctionTargetOf(step.command, step.input);
  if (!target) return null;
  const entries: CorrectionRow[] = [];
  let missing = false;
  if (target.entryIds) {
    for (const id of target.entryIds) {
      const row = await ops.doc('transactions', workspaceId, id);
      if (!row || row.data.workspaceId !== workspaceId) { missing = true; continue; }
      entries.push(row);
    }
  }
  if (target.document) {
    const rows = await ops.where('transactions', workspaceId, `metadata.${target.document.metadataKey}`, target.document.id);
    const live = liveEntries(rows);
    if (live.length === 0) missing = true;
    entries.push(...live);
  }
  if (target.delivery) {
    const rows = await ops.where('transactions', workspaceId, 'metadata.orderId', target.delivery.orderId);
    const deliveryRows = rows.filter(row => String(metadataOf(row).deliveryId ?? '') === target.delivery!.deliveryId);
    const live = liveEntries(deliveryRows);
    if (live.length === 0) missing = true;
    entries.push(...live);
  }
  if (target.timeEntryId) {
    const row = await ops.doc('documents', workspaceId, target.timeEntryId);
    if (!row || row.data.workspaceId !== workspaceId || row.data.kind !== 'timeEntry') missing = true;
    else entries.push(row);
  }
  if (missing || entries.length === 0) return { entries, missing, history: [] };
  const historyIds = [...new Set([...entries.map(row => row.id), ...(target.document ? [target.document.id] : [])])];
  const history = await ops.audit(workspaceId, historyIds);
  return { entries, missing, history };
}

function firestoreOps(db: Firestore): ReadOps {
  return {
    async doc(collection, _workspaceId, id) {
      const snap = await db.collection(collection).doc(id).get();
      if (snap.exists === false) return null;
      const data = snap.data() as Record<string, unknown> | undefined;
      return data ? { id, data } : null;
    },
    async where(collection, workspaceId, field, value) {
      const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).where(field, '==', value).get();
      return snap.docs.map(doc => ({ id: doc.id, data: (doc.data() ?? {}) as Record<string, unknown> }));
    },
    async audit(workspaceId, entityIds) {
      if (entityIds.length === 0) return [];
      const found = new Map<string, CorrectionRow>();
      const byEntity = await db.collection('auditLogs')
        .where('workspaceId', '==', workspaceId).where('entityId', 'in', [...entityIds]).get();
      for (const doc of byEntity.docs) found.set(doc.id, { id: doc.id, data: (doc.data() ?? {}) as Record<string, unknown> });
      const byList = await db.collection('auditLogs')
        .where('workspaceId', '==', workspaceId).where('details.ids', 'array-contains-any', [...entityIds]).get();
      for (const doc of byList.docs) found.set(doc.id, { id: doc.id, data: (doc.data() ?? {}) as Record<string, unknown> });
      return [...found.values()];
    },
  };
}

function runnerOps(db: Firestore, runner: Runner): ReadOps {
  return {
    async doc(collection, workspaceId, id) {
      const { rows } = await runner.query<CorrectionRow>(
        `select id, data from ${db.tableSource(collection)} where id = $1 and workspace_id = $2`, [id, workspaceId]);
      return rows[0] ?? null;
    },
    async where(collection, workspaceId, field, value) {
      const { rows } = await runner.query<CorrectionRow>(
        `select id, data from ${db.tableSource(collection)} where workspace_id = $1 and data #>> $2::text[] = $3`,
        [workspaceId, field.split('.'), value]);
      return rows;
    },
    async audit(workspaceId, entityIds) {
      if (entityIds.length === 0) return [];
      const { rows } = await runner.query<CorrectionRow>(
        `select id, data from ${db.tableSource('auditLogs')} where workspace_id = $1 and (
           data->>'entityId' = any($2::text[])
           or coalesce(data->'details'->'ids', '[]'::jsonb) ?| $2::text[]
           or exists (select 1 from jsonb_array_elements(coalesce(data->'details'->'changes', '[]'::jsonb)) c where c->>'id' = any($2::text[]))
         )`, [workspaceId, entityIds]);
      return rows;
    },
  };
}

/** The reason the correction must wait, reading the target records from the live books. Null when this app recorded them. */
export async function readCorrectionEntriesForStep(db: Firestore, workspaceId: string, step: Pick<StoredStep, 'command' | 'input'>): Promise<CorrectionRead | null> {
  const target = correctionTargetOf(step.command, step.input);
  if (!target) return null;
  return readCorrectionEntries(firestoreOps(db), workspaceId, step);
}

/** Pure check over already-read records and their history: all must exist, carry this connection's own `app_record`
 * origin, and have no change or approval by a person (or another connection) since they were recorded. */
export function correctionOwnWorkProblem(read: CorrectionRead | null, app: CorrectionApp | undefined): string | null {
  if (!app?.appId) return CORRECTION_OWN_WORK_WAIT;
  if (!read || read.missing || read.entries.length === 0) return CORRECTION_OWN_WORK_WAIT;
  for (const row of read.entries) {
    const problem = correctionOriginProblem(row.data, app);
    if (problem) return problem;
  }
  for (const row of read.history ?? []) {
    const details = asObject(row.data.details);
    if (correctionOriginProblem({ entryOrigin: details?.entryOrigin }, app)) return CORRECTION_OWN_WORK_WAIT;
  }
  return null;
}

/** Check on the pre-check path (inside the prepare decision). */
export async function correctionTargetProblem(db: Firestore, workspaceId: string, step: Pick<StoredStep, 'command' | 'input'>, app: CorrectionApp | undefined): Promise<string | null> {
  if (!correctionTargetOf(step.command, step.input)) return null;
  const read = await readCorrectionEntriesForStep(db, workspaceId, step);
  return correctionOwnWorkProblem(read, app);
}

/** Read target records and check ownership inside the recording transaction (raw runner connection). */
export async function correctionReadWithRunner(db: Firestore, runner: Runner, workspaceId: string, step: Pick<StoredStep, 'command' | 'input'>): Promise<CorrectionRead | null> {
  if (!correctionTargetOf(step.command, step.input)) return null;
  return readCorrectionEntries(runnerOps(db, runner), workspaceId, step);
}

export async function correctionTargetProblemWithRunner(db: Firestore, runner: Runner, workspaceId: string, step: Pick<StoredStep, 'command' | 'input'>, app: CorrectionApp | undefined): Promise<string | null> {
  if (!correctionTargetOf(step.command, step.input)) return null;
  const read = await correctionReadWithRunner(db, runner, workspaceId, step);
  return correctionOwnWorkProblem(read, app);
}
