import { useId } from 'react';
import { Plus, X } from 'lucide-react';
import type { DimensionNode } from '../../types';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { hasValuesBeneath, MAX_LABEL_ROWS, type LabelFilterRow } from '../../lib/labelFilterRows';
import { fill, useReportText } from '../reporting/useReportText';

const field = 'input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal';
const quiet = 'inline-flex min-h-11 items-center gap-1 self-start text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] normal-case tracking-normal';

/**
 * One label and its value and, where the screen can honour it (`several`), more labels that must all hold and the values
 * under the one chosen. Used by the reports and by saved views, so labels are picked the same way everywhere.
 */
export function LabelFilterRows({ rows, onChange, labels, nodes, several = false, beneathByDefault = false }: {
  rows: readonly LabelFilterRow[]; onChange: (rows: LabelFilterRow[]) => void;
  labels: ReadonlyArray<{ id: string; name?: string }>; nodes: readonly DimensionNode[]; several?: boolean;
  /** whether a value just typed also takes in what is under it */
  beneathByDefault?: boolean;
}) {
  const reportText = useReportText();
  const formId = useId();
  const shown = rows.length ? rows : [{ dimensionId: '', value: '' }];
  const set = (index: number, change: Partial<LabelFilterRow>) => onChange(shown.map((row, i) => (i === index ? { ...row, ...change } : row)));
  const last = shown[shown.length - 1];
  const canAdd = several && shown.length < Math.min(MAX_LABEL_ROWS, labels.length) && Boolean(last.dimensionId && last.value.trim());
  return (
    <div data-filter-group data-testid="report-label-filter" className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">
      {shown.map((row, i) => {
        // the first row keeps the plain names people (and tests) know; the ones after it are numbered
        const nth = (name: string) => (i ? `${name} ${i + 1}` : name);
        const id = `${formId}-${i}`;
        const taken = new Set(shown.filter((_, other) => other !== i).map(other => other.dimensionId));
        const values = nodes.filter(n => n.dimensionId === row.dimensionId && n.status !== 'archived');
        return (
          <div key={id} className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-kind`}>{nth(reportText('r.label', 'Label'))}</label>
            <div className="flex min-w-0 items-center gap-1">
              <select id={`${id}-kind`} aria-label={nth(reportText('r.label-kind', 'Label kind'))} value={row.dimensionId}
                onChange={e => (e.target.value || i ? set(i, { dimensionId: e.target.value, value: '', beneath: false }) : onChange([]))} className={field}>
                <option value="">{reportText('r.all', 'All')}</option>
                {labels.filter(d => !taken.has(d.id)).map(d => <option key={d.id} value={d.id}>{displayDimensionName({ id: d.id, name: d.name || d.id })}</option>)}
              </select>
              {i > 0 && (
                <button type="button" onClick={() => onChange(shown.filter((_, other) => other !== i))} aria-label={fill(reportText('r.remove-label-n', 'Remove label {n}'), { n: i + 1 })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--muted)] hover:text-[var(--text)]"><X aria-hidden="true" size={14} /></button>
              )}
            </div>
            {row.dimensionId && <>
              <label htmlFor={`${id}-value`}>{nth(reportText('r.label-value', 'Label value'))}</label>
              <input id={`${id}-value`} aria-label={nth(reportText('r.label-value', 'Label value'))} list={`${id}-values`} value={row.value} onChange={e => set(i, { value: e.target.value, beneath: beneathByDefault })}
                placeholder={reportText('r.e-g-tel-aviv', 'e.g. Tel Aviv')} className={field} />
              <datalist id={`${id}-values`}>{values.map(v => <option key={v.id} value={v.description} />)}</datalist>
              {several && hasValuesBeneath(row, nodes) && (
                <label className="flex min-h-11 items-center gap-2 font-semibold normal-case tracking-normal">
                  <input type="checkbox" checked={Boolean(row.beneath)} onChange={e => set(i, { beneath: e.target.checked })} />
                  {reportText('r.label-with-beneath', 'With everything under it')}
                </label>
              )}
            </>}
          </div>
        );
      })}
      {canAdd && (
        <button type="button" className={quiet} onClick={() => onChange([...shown, { dimensionId: '', value: '' }])}>
          <Plus aria-hidden="true" size={14} /> {reportText('r.add-another-label', 'Add another label')}
        </button>
      )}
    </div>
  );
}
