import { useState } from 'react';
import { Download, Undo2, Upload } from 'lucide-react';
import AsyncButton from '../../ui/AsyncButton';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { getLocalDateISO } from '../../../lib/calendarDate';
import { downloadCsv } from '../../../lib/csvExport';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../../lib/dimensionUtils';
import { LABEL_VALUES_EXPORT_HEADERS, labelValuesCsvRows, planLabelImport, readLabelCsv, type LabelImportPlan, type LabelImportRow } from '../../../lib/labelImport';
import { applyLabelImport, LabelImportError, labelTypeMayBeInUse, mergeLabelValues, readSavedLabels, undoLabelImport, type LabelImportUndo, type LabelWrites } from '../../../lib/labelImportApply';
import { saveDimensionNodes } from '../../../lib/recordWrites';
import { saveWorkspaceAxes } from '../../../lib/workspaceSettingsSave';
import { identityScope } from '../../../lib/serverAction';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { DimensionDefinition, DimensionNode } from '../../../types';

const SHOWN_PROBLEMS = 10;
const button = 'min-h-11 px-4 py-2 bg-[var(--surface)] hover:bg-[var(--ink)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The dry run in words: what the import would add, nothing saved yet. */
function planSummary(plan: LabelImportPlan): string {
  const parts = [
    plan.addAxes.length ? `${plural(plan.addAxes.length, 'new label', 'new labels')} (${plan.addAxes.map(axis => axis.name).join(', ')})` : '',
    plural(plan.create.length, 'new value', 'new values'),
    plan.reactivate.length ? `${plural(plan.reactivate.length, 'archived value', 'archived values')} brought back` : '',
    `${plural(plan.unchanged, 'row', 'rows')} already here`,
  ].filter(Boolean);
  return parts.join(', ');
}
/** Everything the import would write (label types, values, codes, parents, aliases) and every problem, as one text. */
const planContents = (plan: LabelImportPlan) => JSON.stringify([
  plan.addAxes.map(axis => [axis.id, axis.name]),
  [...plan.create, ...plan.reactivate].map(node => [node.dimensionId, node.id, node.description, node.parentId ?? '', node.aliases ?? [], node.status ?? '']),
  plan.unchanged,
  plan.problems.map(problem => [problem.row, problem.message]),
]);
const sameOutcome = (a: LabelImportPlan, b: LabelImportPlan) => planContents(a) === planContents(b);

/**
 * Labels in and out (Settings → Labels): download every saved label value as a CSV file, and import one. An import is
 * checked whole first (nothing saved), only adds, and can be undone. The label values are read again before
 * saving, so a check made before they arrived never reuses a code that is taken.
 */
export function LabelImportExport({ onAxesChanged, io = { readSaved: readSavedLabels, writes: { saveAxes: saveWorkspaceAxes, saveNodes: saveDimensionNodes } } }: {
  onAxesChanged: (axes: DimensionDefinition[]) => void;
  /** where saved labels are read and written (tests hand in their own) */
  io?: { readSaved: typeof readSavedLabels; writes: LabelWrites };
}) {
  const role = useCurrentRole();
  const canWrite = hasRoleAtLeast(role, 'bookkeeper');
  const canAdmin = hasRoleAtLeast(role, 'accountant');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const savedAxes = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const incomplete = useLedgerStore(s => Boolean(s.truncatedCollections?.dimensionNodes));
  const axes = savedAxes?.length ? savedAxes : DEFAULT_WORKSPACE_DIMENSIONS;
  const [file, setFile] = useState<{ name: string; rows: LabelImportRow[]; plan: LabelImportPlan } | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'done'; text: string } | null>(null);
  const [undo, setUndo] = useState<LabelImportUndo | null>(null);

  const setStores = (axesNow: DimensionDefinition[], saved: DimensionNode[]) => {
    useLedgerStore.getState().setDimensionNodes(mergeLabelValues(useLedgerStore.getState().dimensionNodes ?? [], saved));
    useAuthStore.setState(state => ({ workspaces: state.workspaces.map(w => (w.id === workspaceId ? { ...w, dimensions: axesNow } : w)) }));
    onAxesChanged(axesNow);
  };

  const choose = async (picked: File | undefined) => {
    setMessage(null);
    setFile(null);
    if (!picked) return;
    try {
      const rows = readLabelCsv(await picked.text());
      if (!rows.length) { setMessage({ kind: 'error', text: `${picked.name} has no label rows.` }); return; }
      setFile({ name: picked.name, rows, plan: planLabelImport(rows, axes, nodes ?? []) });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  const runImport = async () => {
    if (!file || !workspaceId) return;
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    try {
      const saved = await io.readSaved(workspaceId);
      if (!scope.isCurrent()) return;
      if (!saved) { setMessage({ kind: 'error', text: 'These books have more than 10,000 label values, so the import cannot check which codes are taken. Nothing was imported.' }); return; }
      const plan = planLabelImport(file.rows, saved.axes, saved.nodes);
      if (!sameOutcome(plan, file.plan)) {
        setFile({ ...file, plan });
        setMessage({ kind: 'error', text: 'The labels changed since the check, so nothing was imported. Look at the new check below and press Import again.' });
        return;
      }
      const done = await applyLabelImport(workspaceId, plan, saved.axes, io.writes);
      if (!scope.isCurrent()) return;
      setStores([...saved.axes, ...plan.addAxes], [...plan.create, ...plan.reactivate]);
      setUndo(done);
      setFile(null);
      setMessage({ kind: 'done', text: `Imported from ${file.name}: ${planSummary(plan)}.` });
    } catch (error) {
      if (!scope.isCurrent()) return;
      if (error instanceof LabelImportError) setUndo(error.undo);
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  const runUndo = async () => {
    if (!undo || undo.workspaceId !== workspaceId) return;
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    try {
      const saved = await io.readSaved(undo.workspaceId);
      if (!scope.isCurrent()) return;
      if (!saved) { setMessage({ kind: 'error', text: 'These books have more than 10,000 label values, so the undo cannot read them. Archive the values by hand.' }); return; }
      const { keptAxisIds } = await undoLabelImport(undo, saved.axes, saved.nodes, io.writes, axisId => labelTypeMayBeInUse(undo.workspaceId, axisId));
      if (!scope.isCurrent()) return;
      const ours = new Set(undo.values.map(value => `${value.dimensionId}\u0000${value.id}`));
      const archived = saved.nodes.filter(node => ours.has(`${node.dimensionId}\u0000${node.id}`)).map(node => ({ ...node, status: 'archived' as const }));
      const removed = new Set(undo.addedAxisIds.filter(id => !keptAxisIds.includes(id)));
      setStores(saved.axes.filter(axis => !removed.has(axis.id)), archived);
      setUndo(null);
      setMessage({ kind: 'done', text: `Import undone: ${plural(archived.length, 'value', 'values')} archived${keptAxisIds.length ? `; kept the label(s) ${keptAxisIds.join(', ')}, which other values or records may still use` : ''}.` });
    } catch (error) {
      if (!scope.isCurrent()) return;
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  // the saved labels, read now: the screen's list may be capped or still loading, and a file that silently lacks
  // values would read back as if they never existed
  const download = async () => {
    if (!workspaceId) return;
    setMessage(null);
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    try {
      const saved = await io.readSaved(workspaceId);
      if (!scope.isCurrent()) return;
      if (!saved) { setMessage({ kind: 'error', text: 'These books have more than 10,000 label values, too many for one file. Nothing was downloaded.' }); return; }
      downloadCsv(`labels-${getLocalDateISO()}.csv`, [...LABEL_VALUES_EXPORT_HEADERS], labelValuesCsvRows(saved.axes, saved.nodes));
    } catch (error) {
      if (!scope.isCurrent()) return;
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  const plan = file?.plan;
  const needsAdmin = Boolean(plan?.addAxes.length) && !canAdmin;
  const nothingToDo = Boolean(plan) && !plan!.create.length && !plan!.reactivate.length && !plan!.addAxes.length;
  return (
    <section aria-labelledby="label-file-heading" className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5">
      <h3 id="label-file-heading" className="text-sm font-bold text-[var(--text)]">Import or export labels</h3>
      <p className="text-sm text-[var(--muted)]">
        A CSV file with the columns Label and Name, and if you like Code, Parent and Aliases (separated by ;). An import only adds: values already here are left as they are, and nothing changes on any entry.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <AsyncButton type="button" className={button} onClick={download} disabled={!workspaceId}>
          <Download className="h-4 w-4" aria-hidden="true" /> Download labels (CSV)
        </AsyncButton>
        {canWrite && (
          <label className={button}>
            <Upload className="h-4 w-4" aria-hidden="true" /> Check a label file
            <input type="file" accept=".csv,text/csv" aria-label="Label file (CSV)" className="sr-only" disabled={incomplete}
              onChange={event => { void choose(event.target.files?.[0]); event.target.value = ''; }} />
          </label>
        )}
      </div>
      {incomplete && canWrite && (
        <p role="status" className="text-sm text-[var(--muted)]">Not every label value is loaded, so importing is off until they are.</p>
      )}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className="text-sm text-[var(--text)]">{message.text}</p>}
      {plan && file && (
        <div data-testid="label-import-check" className="space-y-2 rounded-xl border border-[var(--line)] p-4">
          <p className="text-sm text-[var(--text)]">Check of {file.name}: {planSummary(plan)}. Nothing has been saved yet.</p>
          {plan.problems.length > 0 && (
            <>
              <p className="text-sm font-bold text-[var(--text)]">{plural(plan.problems.length, 'row needs', 'rows need')} fixing before anything can be imported:</p>
              <ul className="list-disc pl-5 text-sm text-[var(--text)]">
                {plan.problems.slice(0, SHOWN_PROBLEMS).map(problem => <li key={`${problem.row}:${problem.message}`}>Row {problem.row}: {problem.message}</li>)}
              </ul>
              {plan.problems.length > SHOWN_PROBLEMS && <p className="text-sm text-[var(--muted)]">and {plan.problems.length - SHOWN_PROBLEMS} more.</p>}
            </>
          )}
          {needsAdmin && <p className="text-sm text-[var(--text)]">Adding a label needs an owner or accountant.</p>}
          <div className="flex flex-wrap gap-2">
            <AsyncButton type="button" className={button} onClick={runImport} disabled={plan.problems.length > 0 || needsAdmin || nothingToDo}>
              Import
            </AsyncButton>
            <button type="button" className={button} onClick={() => setFile(null)}>Cancel</button>
          </div>
        </div>
      )}
      {undo && canWrite && (
        <AsyncButton type="button" className={button} onClick={runUndo}>
          <Undo2 className="h-4 w-4" aria-hidden="true" /> Undo this import
        </AsyncButton>
      )}
    </section>
  );
}
