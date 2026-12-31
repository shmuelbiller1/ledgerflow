/**
 * QuickBooks / Xero classes and locations → LedgerFlow labels on each line (AI #5 batch, 7 Dec).
 *
 * An import names labels by their words: a QuickBooks Class or Location column, a Xero tracking category
 * (TrackingName1 = "Region", TrackingOption1 = "North"). Each pick goes onto the line's own `dimensions`, as
 * the label value's code, never on the whole entry, so a two-line entry may carry two different values
 * (ARCH-5's per-line rule then reports each line under its own value).
 *
 * The words are matched like the label file (`planLabelImport`): a label type by id or name, a value by name or
 * alias, case- and accent-form-blind. What the books lack is added (values in chunks of 450), so a re-import of
 * the same file adds nothing. Nothing here moves money: the lines' amounts and accounts are untouched.
 */
import type { DimensionDefinition, DimensionNode } from '../types';
import { labelFold, labelValueKey, planLabelImport, type LabelImportPlan, type LabelImportRow } from './labelImport';
import { applyLabelImport, labelWriteScope, mergeLabelValues, readSavedLabels, type LabelImportUndo, type LabelWrites } from './labelImportApply';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { importWords } from '../locales/areas/import-words';

/** One label a source line names: the label type's words and the value's words. */
export interface LineLabelPick { label: string; value: string }

/** The picks of a whole file, as label rows (one per distinct label and value, at the first row naming it). */
export function lineLabelRows(lines: ReadonlyArray<{ row: number; picks: readonly LineLabelPick[] }>): LabelImportRow[] {
  const seen = new Set<string>();
  const rows: LabelImportRow[] = [];
  for (const { row, picks } of lines) {
    for (const pick of picks) {
      const label = pick.label.trim(); const name = pick.value.trim();
      if (!label || !name) continue;
      const key = `${labelFold(label)}\u0000${labelFold(name)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ row, label, name });
    }
  }
  return rows;
}

/** A line's labels as `{ labelTypeId: valueCode }`, from a plan of the same picks; undefined when it names none. */
export function lineLabels(plan: Pick<LabelImportPlan, 'axisIds' | 'valueIds'>, picks: readonly LineLabelPick[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const pick of picks) {
    if (!pick.label.trim() || !pick.value.trim()) continue;
    const axisId = plan.axisIds.get(labelFold(pick.label));
    const valueId = axisId ? plan.valueIds.get(labelValueKey(axisId, pick.value.trim())) : undefined;
    if (axisId && valueId) out[axisId] = valueId;
  }
  return Object.keys(out).length ? out : undefined;
}

export interface ImportLabelsOptions {
  /** an owner or accountant: only they may add a label type */
  canAddLabelType: boolean;
  readSaved?: typeof readSavedLabels;
  writes?: LabelWrites;
}

export interface PreparedImportLabels {
  plan: LabelImportPlan;
  /** null when the books already had every label the file names */
  undo: LabelImportUndo | null;
  /** e.g. "2 label values in Class, 1 new label (Region)"; empty when nothing was added */
  summary: string;
}

/**
 * Makes sure the books have every label the file names, before its entries or drafts are saved. Reads the saved
 * labels again (the screen's copy may not have arrived), plans, and saves what is missing. Throws, saving
 * nothing, when a name cannot be used or a new label type needs an owner or accountant.
 */
export async function prepareImportLabels(workspaceId: string, rows: readonly LabelImportRow[], options: ImportLabelsOptions): Promise<PreparedImportLabels> {
  const empty: LabelImportPlan = { addAxes: [], create: [], reactivate: [], unchanged: 0, problems: [], axisIds: new Map(), valueIds: new Map() };
  if (!rows.length) return { plan: empty, undo: null, summary: '' };
  const scope = labelWriteScope();
  try {
    return await prepareWithScope(workspaceId, rows, options, scope.isCurrent);
  } finally {
    scope.done();
  }
}

async function prepareWithScope(workspaceId: string, rows: readonly LabelImportRow[], options: ImportLabelsOptions, isCurrent: () => boolean): Promise<PreparedImportLabels> {
  const saved = await (options.readSaved ?? readSavedLabels)(workspaceId);
  if (!saved) throw new Error(importWords.t('importLineLabels.workspaceHasMoreThan10'));
  const plan = planLabelImport(rows, saved.axes, saved.nodes);
  if (plan.problems.length) {
    const first = plan.problems[0];
    throw new Error(importWords.t('importLineLabels.rowNothingWasImported', { row: first.row, message: first.message }));
  }
  if (plan.addAxes.length && !options.canAddLabelType) {
    throw new Error((plan.addAxes.length === 1 ? importWords.t('importLineLabels.fileUsesLabelBooksDo', { addAxes: plan.addAxes.map(axis => axis.name).join(', ') }) : importWords.t('importLineLabels.fileUsesLabelsBooksDo', { addAxes: plan.addAxes.map(axis => axis.name).join(', ') })));
  }
  if (!plan.addAxes.length && !plan.create.length && !plan.reactivate.length) return { plan, undo: null, summary: '' };
  const undo = await applyLabelImport(workspaceId, plan, saved.axes, options.writes);
  const axesNow = [...saved.axes, ...plan.addAxes];
  // the labels are saved either way; only the screen's copy is skipped once the user is in other books
  if (!isCurrent()) return { plan, undo, summary: importLabelsSummary(plan, axesNow) };
  useLedgerStore.getState().setDimensionNodes(mergeLabelValues(useLedgerStore.getState().dimensionNodes ?? [], [...plan.create, ...plan.reactivate]));
  if (plan.addAxes.length) useAuthStore.setState(state => ({ workspaces: state.workspaces.map(w => (w.id === workspaceId ? { ...w, dimensions: axesNow } : w)) }));
  return { plan, undo, summary: importLabelsSummary(plan, axesNow) };
}

function importLabelsSummary(plan: LabelImportPlan, axes: readonly DimensionDefinition[]): string {
  const nameOf = (id: string) => axes.find(axis => axis.id === id)?.name ?? id;
  const perAxis = new Map<string, number>();
  for (const node of [...plan.create, ...plan.reactivate] as DimensionNode[]) perAxis.set(node.dimensionId, (perAxis.get(node.dimensionId) ?? 0) + 1);
  const parts = [...perAxis].map(([axisId, count]) => (count === 1 ? importWords.t('importLineLabels.oneLabelValue', { name: nameOf(axisId) }) : importWords.t('importLineLabels.labelValues', { count, name: nameOf(axisId) })));
  if (plan.addAxes.length) parts.push(plan.addAxes.length === 1 ? importWords.t('importLineLabels.1NewLabel', { addAxes: plan.addAxes.map(axis => axis.name).join(', ') }) : importWords.t('importLineLabels.newLabels', { count: plan.addAxes.length, addAxes: plan.addAxes.map(axis => axis.name).join(', ') }));
  return parts.join(', ');
}
