import React, { useMemo } from 'react';
import { displayDimensionName, reportFilterLabels } from '../../lib/dimensionUtils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import type { DimensionDefinition, DimensionNode } from '../../types';

export interface LabelAxis { id: string; name: string; values: Array<{ id: string; name: string }> }

/** The workspace's labels that have values to choose, besides the project (a record of its own) and the category (an account). */
export function useLabelAxes(): LabelAxis[] {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const nodes = useLedgerStore(s => s.dimensionNodes) as DimensionNode[];
  return useMemo(() => reportFilterLabels(workspace?.dimensions as DimensionDefinition[] | undefined)
    .filter(axis => axis.id !== 'project')
    .map(axis => ({
      id: axis.id,
      name: displayDimensionName({ id: axis.id, name: axis.name || axis.id }),
      values: nodes.filter(node => node.dimensionId === axis.id && node.status !== 'archived')
        .map(node => ({ id: node.id, name: node.description || node.id }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter(axis => axis.values.length > 0), [workspace?.dimensions, nodes]);
}

/** One list per label. A value the list does not hold (archived, or not set up yet) is shown as it is stored. */
export function LabelSelects({ axes, idPrefix, values, disabled, className, labelClassName, onChange }: {
  axes: LabelAxis[]; idPrefix: string; values: Record<string, string>; disabled: boolean; className: string; labelClassName: string;
  onChange: (axisId: string, value: string) => void;
}) {
  return <>{axes.map(axis => {
    const id = `${idPrefix}-${axis.id}`;
    const value = values[axis.id] ?? '';
    return (
      <div key={axis.id}>
        <label htmlFor={id} className={labelClassName}>{axis.name}</label>
        <select id={id} className={`input-field ${className}`} value={value} disabled={disabled} onChange={e => onChange(axis.id, e.target.value)}>
          <option value="">—</option>
          {value && !axis.values.some(row => row.id === value) && <option value={value}>{value}</option>}
          {axis.values.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </div>
    );
  })}</>;
}
