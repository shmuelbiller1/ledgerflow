import { displayDimensionName } from '../../lib/dimensionUtils';
/**
 * Labels on one document line (BF-09): Project, Location, Property… on an invoice line or a bill
 * line, posted with that line's revenue or expense so reports by label include it. Folded away by
 * default ("Labels", with what is set); it opens by itself when the line's account needs a label
 * (Z-12, Settings → Dimensions → Required labels) and says which one is missing. The values offered
 * are the workspace's own (Settings → Dimensions); new labels can also be saved or renamed inline.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { DEFAULT_WORKSPACE_DIMENSIONS, resolveDimensionLabel } from '../../lib/dimensionUtils';
import { requiredLabelWarnings } from '../../lib/requiredLabels';
import { locationChoices } from '../../areas/sales/domain/usualInvoice';
import { DimensionValueActions, InlineAddDimensionAxis } from './DimensionValueActions';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

/**
 * Renders expandable dimension inputs and inline label creation/rename actions for a single document line.
 */
export function LineLabels({ value, onChange, onPatch, accountId, date, lineNumber }: {
  value?: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  /** Optional single-axis updater that merges onto the latest line state without overwriting concurrent edits. */
  onPatch?: (dimensionId: string, text: string) => void;
  accountId?: string;
  /** the document's date: a required-label rule applies from its own date on */
  date?: string;
  /** the document line it belongs to, said to a screen reader; left out where there is only one thing to label */
  lineNumber?: number;
}) {
  const t = useArea(commonWords);
  const id = useId();
  const dimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions) || DEFAULT_WORKSPACE_DIMENSIONS;
  const nodes = useLedgerStore(s => s.dimensionNodes || []);
  const accounts = useLedgerStore(s => s.accounts || []);
  const axes = dimensions.filter(d => d.id !== 'category');
  const axisName = (key: string) => { const axis = axes.find(a => a.id.toLowerCase() === key); return axis ? displayDimensionName(axis) : key; };
  const labels = value || {};
  const labelsRef = useRef(labels);
  const onChangeRef = useRef(onChange);
  const onPatchRef = useRef(onPatch);

  useEffect(() => {
    labelsRef.current = labels;
    onChangeRef.current = onChange;
    onPatchRef.current = onPatch;
  });

  const warnings = requiredLabelWarnings([{ accountId: accountId || '', dimensions: labels }], date || '9999-12-31', dimensions, accounts)
    .map(w => w.replace(/ \(line 1\)$/, ''));
  const [open, setOpen] = useState(false);
  const shown = open || warnings.length > 0;
  const set = Object.entries(labels).filter(([, v]) => v);
  if (axes.length === 0) return null;

  /** Updates a single dimension value against the freshest line state. */
  const change = (dimensionId: string, text: string) => {
    if (onPatchRef.current) {
      onPatchRef.current(dimensionId, text);
      return;
    }
    const next = { ...labelsRef.current };
    const key = dimensionId.toLowerCase();
    if (text.trim()) next[key] = text; else delete next[key];
    onChangeRef.current(next);
  };

  return (
    <div className="space-y-1 text-xs">
      <button type="button" aria-expanded={shown} aria-controls={`${id}-labels`} onClick={() => setOpen(!open)}
        className="font-semibold text-[var(--muted)] hover:text-[var(--text)] link-affordance">
        {t('lineLabels.labels')}{lineNumber !== undefined && <span className="sr-only"> {t('lineLabels.line', { lineNumber })}</span>}
        {set.length > 0 && <span className="font-normal">: {set.map(([k, v]) => `${axisName(k)} ${resolveDimensionLabel(nodes, k, v)}`).join(' · ')}</span>}
      </button>
      {warnings.length > 0 && <p role="status" className="text-[var(--warn)] dark:text-[var(--warn)]">{warnings.map(serverAnswer).join('; ')}</p>}
      {shown && (
        <div id={`${id}-labels`} className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {axes.map(axis => {
              const axisKey = axis.id.toLowerCase();
              const listId = `${id}-${axis.id}`;
              const known = nodes.filter(n => n.dimensionId === axis.id && n.status !== 'archived');
              // the workspace's own values; a Location shop saved twice is offered once (step 9)
              const offered = axisKey === 'location' ? locationChoices(nodes) : known.map(n => ({ id: n.id, description: n.description }));
              const currentValue = labels[axisKey] || '';
              return (
                <div key={axis.id}>
                  <label htmlFor={`${listId}-input`} className="block text-[var(--muted)]">{displayDimensionName(axis)}{lineNumber !== undefined && <span className="sr-only"> {t('lineLabels.line', { lineNumber })}</span>}</label>
                  <input id={`${listId}-input`} list={listId} value={currentValue} onChange={e => change(axis.id, e.target.value)}
                    className="input-field mt-0.5 w-full px-2 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
                  <datalist id={listId}>{offered.map(n => <option key={n.id} value={n.id}>{n.description}</option>)}</datalist>
                  <DimensionValueActions
                    dimensionId={axis.id}
                    dimensionName={displayDimensionName(axis)}
                    value={currentValue}
                    lineNumber={lineNumber}
                    onSelectNode={node => change(axis.id, node.id)}
                    onRenamed={node => { if (labelsRef.current[axisKey]) change(axis.id, node.id); }}
                  />
                </div>
              );
            })}
          </div>
          <InlineAddDimensionAxis />
        </div>
      )}
    </div>
  );
}
