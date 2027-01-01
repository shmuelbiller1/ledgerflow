import { useMemo, useState, type ReactElement } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useValuesWithProjects } from '../../areas/reports/ui/useLabelValues';
import { labelKey } from '../../lib/canonicalLineDimensions';
import type { DimensionNode } from '../../types';
import { reportFilterLabels } from '../../lib/dimensionUtils';
import { filterOfRows, type LabelFilterRow } from '../../lib/labelFilterRows';
import type { ReportLabelFilterValue } from '../../lib/reportLabelScope';
import { LabelFilterRows } from '../common/LabelFilterRows';
import { useLabelFilterTexts } from '../common/useLabelFilterTexts';

/**
 * EU-E4: the label filter a report shows when it can honour it — one of the workspace's labels (not Category) and
 * one of its values. A report that cannot honour it does not render this (hidden, never ignored).
 */
/**
 * `dimensions`: the labels the control offers, so a screen resolves the filter against the same list (labelExpression.ts).
 * `nodes`: the labels' values the filter is read with, the projects among them.
 * `several`: the report reads the filter through labelExpression.ts, so it can take more labels and the values under one
 * (#1319 LAB-6); a report that scopes documents by one label (aging, the tax reports) leaves it out.
 */
export function useReportLabelFilter({ several = false }: { several?: boolean } = {}): { filter: ReportLabelFilterValue | null; control: ReactElement | null; dimensions: ReadonlyArray<{ id: string; name?: string; isWorld?: boolean }>; nodes: DimensionNode[] } {
  // the workspace's labels, else the P&L's usual four (AU-2), so the filter is there before any label is set up
  const workspaceLabels = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const labels = useMemo(() => reportFilterLabels(workspaceLabels), [workspaceLabels]);
  const texts = useLabelFilterTexts();
  const [rows, setRows] = useState<LabelFilterRow[]>([]);
  const nodes = useValuesWithProjects(rows.some(row => labelKey(row.dimensionId) === 'project'));
  // typed like the P&L's: upper or lower case, the value's name or id (lineHasLabel); a label removed in Settings drops out
  const filter = useMemo(() => filterOfRows(rows.filter(r => labels.some(d => d.id === r.dimensionId))), [rows, labels]);
  return { filter, control: <LabelFilterRows rows={rows} onChange={setRows} labels={labels} nodes={nodes} several={several} texts={texts} />, dimensions: labels, nodes };
}
