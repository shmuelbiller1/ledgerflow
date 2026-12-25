/**
 * Labels in: writing a checked plan (`planLabelImport`), and taking it back.
 *
 * Label values are never deleted (a code is never reused), so undo archives what the import created or brought
 * back, and removes the label types it added when nothing else uses them. It does not touch entries; a value
 * used on an entry since the import stays on that entry, archived like any other.
 */
import { labelIn } from './canonicalLineDimensions';
import type { DimensionDefinition, DimensionNode } from '../types';
import type { LabelImportPlan } from './labelImport';
import { db } from '../firebase';
import { currentIdentity, useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { collection, getDocs, limit, query, where } from './db/firestore';
import { guestRows, guestSession } from './db/guestDatabase';
import { defaultDimensionNodeAdapter } from './dimensionNodeCore';
import { DEFAULT_WORKSPACE_DIMENSIONS } from './dimensionUtils';
import { isCollectionCapped } from './ledgerCollections';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { saveDimensionNodes } from './recordWrites';
import { saveWorkspaceAxes } from './workspaceSettingsSave';
import { importWords } from '../locales/areas/import-words';

const MAX_VALUES = 10_000;

/**
 * The label types and values saved for this workspace right now, read again before writing: the screen's copy
 * may not have arrived yet, and planning against an empty list would reuse a code that is taken (a save with the
 * same code replaces that value). Null when there are more values than can be read at once. Throws when the books
 * still keep their values on the workspace itself (the old place, not yet moved): planning against the empty new list
 * would hand out codes those values already have.
 */
export async function readSavedLabels(workspaceId: string): Promise<{ axes: DimensionDefinition[]; nodes: DimensionNode[] } | null> {
  const local = useAuthStore.getState().workspaces.find(w => w.id === workspaceId)?.dimensions;
  if (guestSession()) {
    const nodes = guestRows('dimensionNodes').map(row => row.data as unknown as DimensionNode & { workspaceId?: string })
      .filter(node => node.workspaceId === workspaceId);
    return { axes: local?.length ? local : DEFAULT_WORKSPACE_DIMENSIONS, nodes };
  }
  // no database (a build without one): the store is all there is
  if (!db) return { axes: local?.length ? local : DEFAULT_WORKSPACE_DIMENSIONS, nodes: useLedgerStore.getState().dimensionNodes ?? [] };
  const [remote, snap] = await Promise.all([
    defaultDimensionNodeAdapter.readWorkspace(workspaceId),
    getDocs(query(collection(db, 'dimensionNodes'), where('workspaceId', '==', workspaceId), limit(MAX_VALUES + 1))),
  ]);
  if (snap.docs.length > MAX_VALUES) return null;
  if (labelsStillInOldPlace(remote, snap.docs.length)) {
    throw new Error(importWords.t('labelImportApply.theseBooksStillKeepTheir'));
  }
  const axes = remote?.dimensions?.length ? remote.dimensions : local?.length ? local : DEFAULT_WORKSPACE_DIMENSIONS;
  return { axes, nodes: snap.docs.map(d => d.data() as DimensionNode) };
}

/** True when the values are still kept on the workspace document (older books) and none are in the collection yet. */
export function labelsStillInOldPlace(workspace: unknown, savedCount: number): boolean {
  const legacy = (workspace as { dimensionNodes?: unknown } | null | undefined)?.dimensionNodes;
  return savedCount === 0 && Array.isArray(legacy) && legacy.length > 0;
}

/**
 * The sign-in and the open books at the start of a label read or write. `isCurrent()` is false once the user signed in
 * again (even to the same account) or the open books changed at any point, even if they came back to the same ones,
 * so a late answer never fills the screen's copy of other books. Call `done()` when finished.
 */
export function labelWriteScope(): { isCurrent: () => boolean; done: () => void } {
  const identity = currentIdentity();
  const workspaceId = useAuthStore.getState().currentWorkspaceId ?? null;
  let moved = false;
  const done = useAuthStore.subscribe((state, previous) => { if (state.currentWorkspaceId !== previous.currentWorkspaceId) moved = true; });
  return { isCurrent: () => !moved && currentIdentity() === identity && (useAuthStore.getState().currentWorkspaceId ?? null) === workspaceId, done };
}

/** Puts saved values into a loaded list (same label and code replaces). */
export function mergeLabelValues(current: readonly DimensionNode[], saved: readonly DimensionNode[]): DimensionNode[] {
  const key = (node: DimensionNode) => `${node.dimensionId}\u0000${node.id}`;
  const byKey = new Map(saved.map(node => [key(node), node]));
  return [...current.map(node => byKey.get(key(node)) ?? node), ...saved.filter(node => !current.some(existing => key(existing) === key(node)))];
}

/**
 * Whether an entry, invoice or bill of this workspace may carry a label type. True unless all three lists are loaded,
 * complete, current (no failed subscription) and for this workspace, and none of them uses it: a label type is never
 * removed on a guess.
 */
export function labelTypeMayBeInUse(workspaceId: string, axisId: string): boolean {
  const needs = useDataNeedsStore.getState();
  const ledger = useLedgerStore.getState();
  const lists = ['transactions', 'invoices', 'bills'] as const;
  if (needs.loadedWorkspaceId !== workspaceId || lists.some(key => !needs.loaded[key] || needs.failed[key] || isCollectionCapped(ledger.truncatedCollections, key))) return true;
  const has = (labels?: Record<string, string>) => Boolean(labelIn(labels, axisId));
  return (ledger.transactions ?? []).some(entry => has(entry.dimensions)
      || entry.lines?.some(line => has(line.dimensions) || line.splitAllocations?.some(share => has(share.dimensions))))
    || (ledger.invoices ?? []).some(invoice => invoice.items?.some(item => has(item.dimensions)))
    || (ledger.bills ?? []).some(bill => bill.splits?.some(split => has(split.dimensions)));
}

/** What one import wrote, so it can be taken back. */
export interface LabelImportUndo {
  workspaceId: string;
  addedAxisIds: string[];
  /** the values the import created or brought back */
  values: Array<{ id: string; dimensionId: string }>;
}

export interface LabelWrites {
  saveAxes: (workspaceId: string, axes: DimensionDefinition[], opened?: readonly DimensionDefinition[]) => Promise<void>;
  saveNodes: (workspaceId: string, nodes: DimensionNode[]) => Promise<void>;
}

const defaultWrites: LabelWrites = { saveAxes: saveWorkspaceAxes, saveNodes: saveDimensionNodes };

/** A write that stopped part-way. `undo` lists everything that may already be saved. */
export class LabelImportError extends Error {
  constructor(message: string, readonly undo: LabelImportUndo) {
    super(message);
    this.name = 'LabelImportError';
  }
}

/**
 * Writes the plan: first the new label types (added to the current list), then the values (in the command's own
 * chunks of 450). Refuses a plan with problems. Returns what to pass to `undoLabelImport`.
 */
export async function applyLabelImport(
  workspaceId: string, plan: LabelImportPlan, currentAxes: readonly DimensionDefinition[], writes: LabelWrites = defaultWrites,
): Promise<LabelImportUndo> {
  if (plan.problems.length) throw new Error(importWords.t('labelImportApply.nothingWasImportedRowS', { count: plan.problems.length }));
  const values = [...plan.create, ...plan.reactivate];
  const undo: LabelImportUndo = {
    workspaceId,
    addedAxisIds: plan.addAxes.map(axis => axis.id),
    values: values.map(({ id, dimensionId }) => ({ id, dimensionId })),
  };
  try {
    if (plan.addAxes.length) await writes.saveAxes(workspaceId, [...currentAxes, ...plan.addAxes], currentAxes);
    if (values.length) await writes.saveNodes(workspaceId, values);
  } catch (error) {
    throw new LabelImportError((importWords.t('labelImportApply.importStoppedPartWay', { reason: error instanceof Error ? error.message : String(error) })), undo);
  }
  return undo;
}

/**
 * Takes an import back: archives its values (as they are now, so later edits to their names survive) and removes
 * the label types it added, unless another active value or a record may still use one. Returns the label type ids
 * kept for either reason.
 */
export async function undoLabelImport(
  undo: LabelImportUndo, currentAxes: readonly DimensionDefinition[], currentNodes: readonly DimensionNode[], writes: LabelWrites = defaultWrites,
  /** whether records may carry a label type (kept if so); by default every one is assumed used */
  recordsMayUse: (axisId: string) => boolean = () => true,
): Promise<{ keptAxisIds: string[] }> {
  const ours = new Set(undo.values.map(value => `${value.dimensionId}\u0000${value.id}`));
  const archive = currentNodes.filter(node => ours.has(`${node.dimensionId}\u0000${node.id}`) && node.status !== 'archived')
    .map(node => ({ ...node, status: 'archived' as const }));
  if (archive.length) await writes.saveNodes(undo.workspaceId, archive);
  const stillUsed = (axisId: string) => recordsMayUse(axisId)
    || currentNodes.some(node => node.dimensionId === axisId && node.status !== 'archived' && !ours.has(`${node.dimensionId}\u0000${node.id}`));
  const keptAxisIds = undo.addedAxisIds.filter(stillUsed);
  const remove = new Set(undo.addedAxisIds.filter(id => !stillUsed(id)));
  if (remove.size && currentAxes.some(axis => remove.has(axis.id))) {
    await writes.saveAxes(undo.workspaceId, currentAxes.filter(axis => !remove.has(axis.id)), currentAxes);
  }
  return { keptAxisIds };
}
