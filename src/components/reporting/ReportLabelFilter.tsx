import { useMemo, useState, type ReactElement } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { reportFilterLabels } from '../../lib/dimensionUtils';
import { filterOfRows, type LabelFilterRow, type LabelFilterTexts } from '../../lib/labelFilterRows';
import type { ReportLabelFilterValue } from '../../lib/reportLabelScope';
import { LabelFilterRows } from '../common/LabelFilterRows';
import { fill, useReportText } from './useReportText';

/** The label picker's words in the person's language. */
export function useLabelFilterTexts(): LabelFilterTexts {
  const reportText = useReportText();
  return useMemo(() => ({
    label: reportText('r.label', 'Label'), kind: reportText('r.label-kind', 'Label kind'), value: reportText('r.label-value', 'Label value'),
    all: reportText('r.all', 'All'), example: reportText('r.e-g-tel-aviv', 'e.g. Tel Aviv'), beneath: reportText('r.label-with-beneath', 'With everything under it'),
    add: reportText('r.add-another-label', 'Add another label'), remove: n => fill(reportText('r.remove-label-n', 'Remove label {n}'), { n }),
  }), [reportText]);
}

/**
 * EU-E4: the label filter a report shows when it can honour it — one of the workspace's labels (not Category) and
 * one of its values. A report that cannot honour it does not render this (hidden, never ignored).
 */
/**
 * `dimensions`: the labels the control offers, so a screen resolves the filter against the same list (labelExpression.ts).
 * `several`: the report reads the filter through labelExpression.ts, so it can take more labels and the values under one
 * (#1319 LAB-6); a report that scopes documents by one label (aging, the tax reports) leaves it out.
 */
export function useReportLabelFilter({ several = false }: { several?: boolean } = {}): { filter: ReportLabelFilterValue | null; control: ReactElement | null; dimensions: ReadonlyArray<{ id: string; name?: string }> } {
  // the workspace's labels, else the P&L's usual four (AU-2), so the filter is there before any label is set up
  const workspaceLabels = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const labels = useMemo(() => reportFilterLabels(workspaceLabels), [workspaceLabels]);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const texts = useLabelFilterTexts();
  const [rows, setRows] = useState<LabelFilterRow[]>([]);
  // typed like the P&L's: upper or lower case, the value's name or id (lineHasLabel); a label removed in Settings drops out
  const filter = useMemo(() => filterOfRows(rows.filter(r => labels.some(d => d.id === r.dimensionId))), [rows, labels]);
  return { filter, control: <LabelFilterRows rows={rows} onChange={setRows} labels={labels} nodes={nodes || []} several={several} texts={texts} />, dimensions: labels };
}
