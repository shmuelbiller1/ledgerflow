import React from 'react';
import type { LabelAxis } from './useLabelAxes';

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
