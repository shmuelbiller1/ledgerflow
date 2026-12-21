/**
 * FLO-Q (#1456): the reads behind the developer pages — the window the overview totals, one answer's trace,
 * the feedback queue, the stored opportunity queue and its decisions.
 *
 * Read-only apart from `decideOpportunity` (a queue state change). Separated from `floQualityService`, which
 * owns the writes of a turn, so the write path stays small enough to read in one sitting; the collections and
 * the `floOpportunities` key shape live in one place (`FLO_COLLECTIONS`, `opportunityId`).
 */
import type { Firestore } from '../db/firestore';
import { groupOpportunities, signalFingerprint } from '../../lib/floQuality/signals';
import type { FloExecutionRecord } from '../../lib/floQuality/types';
import { FLO_COLLECTIONS, opportunityId } from './floQualityService';


export interface ExecutionQuery { from: string; workspaceId?: string; limit?: number; offset?: number }

export async function listFloExecutions(db: Firestore, query: ExecutionQuery): Promise<FloExecutionRecord[]> {
  const limit = Math.min(1000, Math.max(1, query.limit ?? 500));
  const offset = Math.max(0, Math.trunc(query.offset ?? 0));
  const collection = db.collection(FLO_COLLECTIONS.executions);
  const base = query.workspaceId
    ? collection.where('workspaceId', '==', query.workspaceId).where('createdAt', '>=', query.from)
    : collection.where('createdAt', '>=', query.from);
  const snap = await base.orderBy('createdAt', 'desc').offset(offset).limit(limit).get();
  return snap.docs.map(doc => doc.data() as unknown as FloExecutionRecord).filter(record => record && record.executionId);
}

export interface WindowRead<T> { rows: T[]; truncated: boolean }

/**
 * Every execution in the window, read in pages, so the overview is a total of the period rather than of
 * its first 500 rows. `truncated` says the cap was reached; the page then says so instead of pretending.
 */
export async function listFloExecutionsWindow(db: Firestore, query: ExecutionQuery,
  options: { pageSize?: number; maxPages?: number } = {}): Promise<WindowRead<FloExecutionRecord>> {
  const pageSize = Math.min(1000, Math.max(1, options.pageSize ?? 1000));
  const maxPages = Math.min(50, Math.max(1, options.maxPages ?? 20));
  const rows: FloExecutionRecord[] = [];
  for (let page = 0; page < maxPages; page++) {
    const batch = await listFloExecutions(db, { ...query, limit: pageSize, offset: page * pageSize });
    rows.push(...batch);
    if (batch.length < pageSize) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export async function getFloExecution(db: Firestore, executionId: string): Promise<FloExecutionRecord | null> {
  const snap = await db.collection(FLO_COLLECTIONS.executions).doc(executionId).get();
  return snap.exists ? (snap.data() as unknown as FloExecutionRecord) : null;
}

export async function listFloFeedback(db: Firestore, query: { from: string; workspaceId?: string; limit?: number; offset?: number }): Promise<Array<Record<string, unknown>>> {
  const limit = Math.min(1000, Math.max(1, query.limit ?? 200));
  const offset = Math.max(0, Math.trunc(query.offset ?? 0));
  const collection = db.collection(FLO_COLLECTIONS.feedback);
  const base = query.workspaceId
    ? collection.where('workspaceId', '==', query.workspaceId).where('createdAt', '>=', query.from)
    : collection.where('createdAt', '>=', query.from);
  const snap = await base.orderBy('createdAt', 'desc').offset(offset).limit(limit).get();
  return snap.docs.map(doc => doc.data() as Record<string, unknown>);
}

/** Every rating in the window, in pages (see `listFloExecutionsWindow`). */
export async function listFloFeedbackWindow(db: Firestore, query: { from: string; workspaceId?: string },
  options: { pageSize?: number; maxPages?: number } = {}): Promise<WindowRead<Record<string, unknown>>> {
  const pageSize = Math.min(1000, Math.max(1, options.pageSize ?? 500));
  const maxPages = Math.min(50, Math.max(1, options.maxPages ?? 20));
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 0; page < maxPages; page++) {
    const batch = await listFloFeedback(db, { ...query, limit: pageSize, offset: page * pageSize });
    rows.push(...batch);
    if (batch.length < pageSize) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export async function listProposalOutcomes(db: Firestore, executionId: string): Promise<Array<Record<string, unknown>>> {
  const snap = await db.collection(FLO_COLLECTIONS.proposalOutcomes).where('executionId', '==', executionId).limit(200).get();
  return snap.docs.map(doc => doc.data() as Record<string, unknown>);
}

/** The stored queue, optionally only one workspace's and only rows seen in the window. */
export async function listFloOpportunities(db: Firestore, query: { workspaceId?: string; from?: string } = {}): Promise<Array<Record<string, unknown>>> {
  const collection = db.collection(FLO_COLLECTIONS.opportunities);
  const snap = query.workspaceId
    ? await collection.where('workspaceId', '==', query.workspaceId).orderBy('lastSeen', 'desc').limit(500).get()
    : await collection.orderBy('lastSeen', 'desc').limit(500).get();
  const rows: Array<Record<string, unknown>> = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  return query.from ? rows.filter(row => String(row.lastSeen ?? '') >= String(query.from)) : rows;
}

export async function decideOpportunity(db: Firestore, input: {
  id: string; status: 'open' | 'investigating' | 'test_created' | 'issue_assigned' | 'resolved';
  actorUid: string; issueUrl?: string; regressionCaseId?: string; assignee?: string;
}): Promise<void> {
  const ref = db.collection(FLO_COLLECTIONS.opportunities).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Opportunity not found'), { status: 404 });
  await ref.set({
    status: input.status, updatedAt: new Date().toISOString(), updatedBy: input.actorUid,
    ...(input.issueUrl ? { issueUrl: input.issueUrl } : {}),
    ...(input.regressionCaseId ? { regressionCaseId: input.regressionCaseId } : {}),
    ...(input.assignee ? { assignee: input.assignee } : {}),
  }, { merge: true });
}

/**
 * Recompute groups from a window and merge the stored queue states, so a change of detector never loses
 * a row. `stored` must already be scoped (one workspace, one window) when the caller filters: a group the
 * window did not produce is never added from another workspace's queue.
 */
export function opportunitiesFrom(
  records: readonly FloExecutionRecord[],
  stored: ReadonlyArray<Record<string, unknown>> = [],
  options: { storedOnly?: boolean; workspaceId?: string } = {},
): Array<Record<string, unknown>> {
  const groups = groupOpportunities(records);
  const byFingerprint = new Map(stored.map(row => [String(row.fingerprint), row]));
  const merged = groups.map(group => {
    const row = byFingerprint.get(group.fingerprint);
    byFingerprint.delete(group.fingerprint);
    return {
      ...group,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      id: row?.id ?? opportunityId(options.workspaceId ?? String(records.find(record => record.signals.some(signal => signalFingerprint(signal) === group.fingerprint))?.workspaceId ?? 'system'), group.fingerprint),
      status: row?.status ?? 'open',
      ...(row?.assignee ? { assignee: row.assignee } : {}),
      ...(row?.issueUrl ? { issueUrl: row.issueUrl } : {}),
      ...(row?.regressionCaseId ? { regressionCaseId: row.regressionCaseId } : {}),
    };
  });
  // A filtered page shows what its own window found; the unfiltered queue keeps its older rows too.
  return options.storedOnly === false ? merged : [...merged, ...byFingerprint.values()];
}

