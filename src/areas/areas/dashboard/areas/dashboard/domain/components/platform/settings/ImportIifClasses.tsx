/**
 * #1477 Q7 (classes): the IIF !CLASS section — classes are the books' Class label, never import records.
 *
 * Shows what the file names, what the books already hold, and adds the values the books lack through
 * the same label-import path the QBO/Xero importers use (src/lib/importLineLabels.ts). Nothing is
 * guessed or written when the plan refuses: a class with a problem is a problem of the whole add,
 * and the books are never handed a class the plan cannot use.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentRole, hasRoleAtLeast } from '../../../hooks/useCurrentRole';
import type { IifClass } from '../../../lib/iifImport';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../../lib/dimensionUtils';

interface ImportIifClassesProps {
  workspaceId: string;
  classes: IifClass[];
  /** Injected by tests: the saved labels the plan reads and writes. */
  labelsIo?: import('../../../lib/importLineLabels').ImportLabelsOptions;
}

interface Preview {
  missing: number;
  unchanged: number;
  problems: Array<{ row: number; message: string }>;
  unreadable: boolean;
  /** why the books' labels could not be read */
  failed?: string;
  needsNewAxis: boolean;
}

export default function ImportIifClasses(props: ImportIifClassesProps) {
  if (props.classes.length === 0) return null;
  return <ClassesInner {...props} />;
}

function ClassesInner({ workspaceId, classes, labelsIo }: ImportIifClassesProps) {
  const t = useArea(settingsWords);
  const role = useCurrentRole();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [done, setDone] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const canAddLabelType = hasRoleAtLeast(role, 'accountant');

  useEffect(() => {
    let current = true;
    void (async () => {
      const { readSavedLabels } = await import('../../../lib/labelImportApply');
      const { planLabelImport } = await import('../../../lib/labelImport');
      const saved = await (labelsIo?.readSaved ?? readSavedLabels)(workspaceId);
      if (!current) return;
      if (!saved) {
        setPreview({ missing: -1, unchanged: 0, problems: [], unreadable: true, needsNewAxis: false });
        return;
      }
      const rows = classes.map(c => ({ row: c.row, label: 'Class', name: c.name, ...(c.parent ? { parent: c.parent } : {}) }));
      const plan = planLabelImport(rows, saved.axes ?? DEFAULT_WORKSPACE_DIMENSIONS, saved.nodes ?? []);
      setPreview({
        missing: plan.create.length + plan.reactivate.length,
        unchanged: plan.unchanged,
        problems: plan.problems,
        unreadable: false,
        needsNewAxis: plan.addAxes.length > 0,
      });
    })().catch((err: unknown) => {
      if (current) setPreview({ missing: -1, unchanged: 0, problems: [], unreadable: false, failed: (err as Error)?.message || settingsWords.t('importIifClasses.labelsBooksCouldNotRead'), needsNewAxis: false });
    });
    return () => { current = false; };
  }, [workspaceId, classes, refreshKey, labelsIo]);

  const total = classes.length;
  const shown = classes.slice(0, 20);

  const addClasses = async (): Promise<boolean> => {
    if (busy || pending.current || !preview || preview.problems.length > 0) return false;
    pending.current = true;
    setBusy(true);
    setDone(null);
    try {
      const { prepareImportLabels } = await import('../../../lib/importLineLabels');
      const rows = classes.map(c => ({ row: c.row, label: 'Class', name: c.name, ...(c.parent ? { parent: c.parent } : {}) }));
      const result = await prepareImportLabels(workspaceId, rows, { canAddLabelType, ...labelsIo });
      const message = result.summary ? t('importIifClasses.added', { summary: result.summary }) : t('importIifClasses.everyClassFileAlreadyBooks');
      setDone(message);
      toast.success(message);
      setRefreshKey(k => k + 1);
      return true;
    } catch (err) {
      const message = (err as Error).message || t('importIifClasses.couldNotImportClasses');
      toast.error(message);
      setDone(message);
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const problems = preview?.problems ?? [];
  const needsNewAxis = preview?.needsNewAxis ?? false;
  const addable = !!preview && !preview.unreadable && !preview.failed && problems.length === 0 && preview.missing > 0 && (canAddLabelType || !needsNewAxis);

  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-2" aria-labelledby="iif-classes-heading" data-testid="iif-classes-section">
      <h3 id="iif-classes-heading" className="text-sm font-bold text-[var(--text)]">{t('importIifClasses.classesFile')}</h3>
      <p className="text-xs text-[var(--muted)]">
        {total === 1 ? t('importIifClasses.1ClassReadFromFile') : t('importIifClasses.classesReadFromFileBooks', { total })}
      </p>

      <ul className="text-xs text-[var(--muted)] space-y-0.5" aria-label={t('importIifClasses.classesFile')}>
        {shown.map(c => (
          <li key={c.row}>
            <span className="font-medium text-[var(--text)]">{c.name}</span>
            {c.parent && <span> · {t('importIifClasses.under', { parent: c.parent })}</span>}
            {c.description && <span className="text-[var(--faint)]"> · {c.description}</span>}
          </li>
        ))}
        {total > shown.length && <li>{t('importIifClasses.more', { count: total - shown.length })}</li>}
      </ul>

      {preview && !preview.unreadable && !preview.failed && (
        <p className="text-xs text-[var(--muted)]">
          {preview.missing > 0
            ? (preview.missing === 1 ? t('importIifClasses.1ValueMissingFromBooks', { unchanged: preview.unchanged }) : t('importIifClasses.valuesMissingFromBooksAlready', { missing: preview.missing, unchanged: preview.unchanged }))
            : t('importIifClasses.everyClassFileAlreadyBooks')}
        </p>
      )}

      {preview?.failed && (
        <div role="alert" className="text-xs text-[var(--neg)] flex flex-wrap items-center gap-3">
          <p>{preview.failed}</p>
          <button type="button" className="btn-tonal min-h-11 px-4 font-bold" onClick={() => { setPreview(null); setRefreshKey(k => k + 1); }}>{t('importIifClasses.readLabelsAgain')}</button>
        </div>
      )}

      {preview?.unreadable && (
        <p className="text-xs text-[var(--neg)]">{t('importIifClasses.booksHoldMoreThan10')}</p>
      )}

      {problems.length > 0 && (
        <div className="text-xs text-[var(--neg)] space-y-0.5" role="alert" aria-label={t('importIifClasses.classRowsCannotUsed')}>
          <p className="font-semibold">{t('importIifClasses.theseClassesCannotUsedNothing')}</p>
          <ul className="space-y-0.5">
            {problems.map(problem => (
              <li key={`${problem.row}-${problem.message}`}><span className="font-mono">{t('importIifClasses.line', { row: problem.row })}</span>: {problem.message}</li>
            ))}
          </ul>
        </div>
      )}

      {needsNewAxis && !canAddLabelType && (
        <p className="text-xs text-[var(--neg)]">{t('importIifClasses.addingNewLabelNeedsOwner')}</p>
      )}

      <button
        type="button"
        disabled={busy || !addable}
        aria-busy={busy || undefined}
        onClick={() => { void addClasses(); }}
        className="px-4 py-2 rounded-lg bg-[var(--brass)] text-sm font-bold text-[var(--on-brass)] disabled:opacity-50 inline-flex items-center gap-2"
      >
        {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
        {busy ? t('importIifClasses.adding')
          : !preview ? t('importIifClasses.readingLabelsBooks')
          : preview.missing > 0 ? (preview.missing === 1 ? t('importIifClasses.add1MissingClassValue') : t('importIifClasses.addMissingClassValues', { missing: preview.missing }))
            : preview.missing < 0 ? t('importIifClasses.classesCannotAddedNow') : t('importIifClasses.everyClassFileAlreadyBooks2')}
      </button>

      {done && <p className="text-xs text-[var(--muted)]" role="status">{done}</p>}

      <p className="text-xs text-[var(--faint)]">
        {t('importIifClasses.classLabelsAddedBooksOnce')}
      </p>
    </section>
  );
}
