import React, { useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { labelsDiffer } from '../../areas/assets/domain/assetTransfer';
import { ensureDimensionNodesInMap } from '../../lib/dimensionNodeActions';
import { resolveDimensionLabel } from '../../lib/dimensionUtils';
import { saveEmployee } from '../../lib/recordWrites';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { useLedgerStore } from '../../stores/useLedgerStore';
import type { Employee } from '../../types';
import { LineLabels } from '../common/LineLabels';

/** The labels (branch, project…) a person's pay is posted under by each pay run. Optional: with none, pay carries no label. */
export function EmployeeLabelsCell({ employee, canWrite }: { employee: Employee; canWrite: boolean }) {
  const t = useArea(hrWords);
  useLedgerCollections('employees');
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const setEmployees = useLedgerStore(s => s.setEmployees);
  const [open, setOpen] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>(employee.dimensions || {});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const guardedClose = useGuardedClose(labelsDiffer(labels, employee.dimensions), t('employeeLabelsCell.labels'), () => setOpen(false), open);
  const close = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(close, open);
  const savePending = useRef(false);
  const named = Object.entries(employee.dimensions || {}).filter(([, v]) => v).map(([axis, v]) => resolveDimensionLabel(nodes, axis, v)).join(' · ');

  const save = async () => {
    if (savePending.current || busy) return;
    savePending.current = true;
    setBusy(true);
    try {
      const dimensions = (await ensureDimensionNodesInMap(labels)) || {};
      await saveEmployee(employee.workspaceId, employee.id, { dimensions }, employee);
      // the list as it is now: other books may have been opened while this was saved
      setEmployees(useLedgerStore.getState().employees.map(e => (e.id === employee.id ? { ...e, dimensions, updatedAt: new Date().toISOString() } : e)));
      setOpen(false);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { savePending.current = false; setBusy(false); }
  };

  return (
    <>
      <button type="button" disabled={!canWrite} onClick={() => { setLabels(employee.dimensions || {}); setError(''); setOpen(true); }}
        className="btn-quiet min-h-0 min-w-0 px-0 py-0 text-xs font-normal text-[var(--muted)] link-affordance disabled:no-underline">
        {named || t('employeeLabelsCell.noLabels')}<span className="sr-only">{t('employeeLabelsCell.whereTheirPayIsPosted', { name: employee.name })}</span>
      </button>
      {open && (
        <div {...dialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full p-5 space-y-3 text-xs text-left font-sans">
            <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('employeeLabelsCell.title', { name: employee.name })}</h2>
            <p className="text-[var(--muted)]">{t('employeeLabelsCell.eachPayRunPosts')}</p>
            <LineLabels value={labels} onChange={setLabels} />
            {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} disabled={busy} aria-busy={busy} className="btn-quiet text-xs font-semibold link-affordance">{t('directDepositDialog.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void save()} className="btn-primary px-3 font-semibold link-affordance">{busy ? t('payroll.saving') : t('hourlyPayCell.save')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
