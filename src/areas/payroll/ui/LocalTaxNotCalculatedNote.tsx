import React from 'react';
import { hrWords } from '../../../locales/areas/hr';
import { useArea } from '../../../locales/useArea';

/**
 * Review #1062 / PY-01: local taxes the payroll figures leave out because the employee's records cannot place
 * them (a county the employee record does not name, never inferred). Shown on the pay run preview and on a
 * posted run, so nobody reads the withholding as complete; nothing renders when every local tax is in.
 */
export function LocalTaxNotCalculatedNote({ people }: { people: ReadonlyArray<{ id: string; name: string; notCalculated?: readonly string[] }> }) {
  const t = useArea(hrWords);
  const missing = people.filter(p => (p.notCalculated || []).length > 0);
  if (missing.length === 0) return null;
  return (
    <div role="note" data-testid="local-tax-not-calculated" className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)] dark:text-[var(--warn)]">
      <p className="font-semibold">{t('localTaxNotCalculatedNote.localTaxNotIncludedThese')}</p>
      <ul className="mt-1 list-disc ps-4">
        {missing.map(p => <li key={p.id}><bdi>{p.name}</bdi>: {(p.notCalculated || []).join('; ')}</li>)}
      </ul>
      <p className="mt-1">{t('localTaxNotCalculatedNote.recordEmployeesCountyWithholdThrough')}</p>
    </div>
  );
}
