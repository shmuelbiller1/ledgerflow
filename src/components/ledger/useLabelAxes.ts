import { useMemo } from 'react';
import { recordWords } from '../../locales/areas/record-words';
import { useArea } from '../../locales/useArea';
import { displayDimensionName, reportFilterLabels } from '../../lib/dimensionUtils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import type { DimensionDefinition, DimensionNode } from '../../types';

export interface LabelAxis { id: string; name: string; values: Array<{ id: string; name: string }> }

/** The workspace's labels that have values to choose, besides the project (a record of its own) and the category (an account). */
export function useLabelAxes(): LabelAxis[] {
  const t = useArea(recordWords); // the built-in names follow the language
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const nodes = useLedgerStore(s => s.dimensionNodes) as DimensionNode[];
  return useMemo(() => (void t, reportFilterLabels(workspace?.dimensions as DimensionDefinition[] | undefined)
    .filter(axis => axis.id !== 'project')
    .map(axis => ({
      id: axis.id,
      name: displayDimensionName({ id: axis.id, name: axis.name || axis.id }),
      values: nodes.filter(node => node.dimensionId === axis.id && node.status !== 'archived')
        .map(node => ({ id: node.id, name: node.description || node.id }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter(axis => axis.values.length > 0)), [workspace?.dimensions, nodes, t]);
}
