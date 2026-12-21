/**
 * Read-only month-end close automation measurement over workspace records.
 *
 * Caller must already be authorized: this service is used by the read-only measurement script
 * (`scripts/close-automation-measure.ts`) and tests. It returns counts and one rate, never
 * transaction details, and writes nothing.
 */
import type { Firestore } from '../db/firestore';
import type { Transaction } from '../../types';
import type { BankLineForNoTouch } from '../../lib/practiceAutomation';
import {
  aggregateCloseAutomation,
  assertCloseAutomationMonth,
  measureCloseAutomationWorkspace,
  type CloseAutomationSummary,
  type CloseAutomationWorkspaceResult,
} from '../../lib/closeAutomationMeasurement';

/** Measure one workspace's month. Returns null rate when the month has no bank-feed lines. */
export async function measureWorkspaceCloseAutomation(
  db: Firestore,
  workspaceId: string,
  month: string,
): Promise<CloseAutomationWorkspaceResult> {
  assertCloseAutomationMonth(month);
  const ws = (await db.collection('workspaces').doc(workspaceId).get()).data();
  const snap = await db.collection('bankLines').where('workspaceId', '==', workspaceId).get();
  const txSnap = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
  const bankLines = snap.docs
    .filter(d => String((d.data() as { date?: unknown }).date || '').slice(0, 7) === month)
    .map(d => ({ ...(d.data() as BankLineForNoTouch), id: d.id }));
  const transactions = txSnap.docs.map(d => ({ ...(d.data() as Transaction), id: d.id }));
  return measureCloseAutomationWorkspace({
    workspaceId,
    workspaceName: String(ws?.name || workspaceId),
    bankLines,
    transactions,
  }, month);
}

/** Measure a month across the named workspaces, or every workspace when none are named. */
export async function measureCloseAutomation(
  db: Firestore,
  options: { month: string; workspaceIds?: readonly string[] },
): Promise<CloseAutomationSummary> {
  assertCloseAutomationMonth(options.month);
  let ids: string[];
  if (options.workspaceIds?.length) {
    ids = [...new Set(options.workspaceIds)];
  } else {
    const all = await db.collection('workspaces').get();
    ids = all.docs.map(d => d.id);
  }
  const results: CloseAutomationWorkspaceResult[] = [];
  for (const id of ids) results.push(await measureWorkspaceCloseAutomation(db, id, options.month));
  return aggregateCloseAutomation(options.month, results);
}
