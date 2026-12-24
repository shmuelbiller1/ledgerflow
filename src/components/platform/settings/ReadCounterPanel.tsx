import React, { useSyncExternalStore } from 'react';
import { onReadCounts, readCounts, readVersion, resetReadCounts } from '../../../lib/db/readCounter';
import { RowTable } from '../../ui/RowTable';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';

/** C-17: rows this tab read from the database, per table (shown with the developer switch on). */
export default function ReadCounterPanel() {
  const t = useArea(settingsAccessWords);
  useSyncExternalStore(onReadCounts, readVersion);
  const rows = readCounts();
  const total = rows.reduce((s, r) => s + r.rows, 0);
  return (
    <section aria-labelledby="reads-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id="reads-title" className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('readCounterPanel.rowsReadTab')}</h2>
        <button type="button" onClick={resetReadCounts} className="text-xs font-semibold text-[var(--muted)] hover:underline">{t('readCounterPanel.startAgain')}</button>
      </div>
      <p className="text-xs text-[var(--muted)]">{t('readCounterPanel.rowsAllSinceTabOpened', { total })}</p>
      {rows.length > 0 && (
        <RowTable
          caption={(<>{t('readCounterPanel.rowsReadPerTable')}</>)}
          rows={rows}
          rowKey={r => r.table}
          bodyClassName=""
          columns={[
            { header: t('readCounterPanel.table'), className: "text-left font-mono font-normal py-0.5", headClassName: "text-left py-1", cell: (r) => r.table },
            { header: t('readCounterPanel.rows'), align: 'right', className: "font-mono", headClassName: "py-1", cell: (r) => r.rows },
            { header: t('readCounterPanel.reads'), align: 'right', className: "font-mono", headClassName: "py-1", cell: (r) => r.reads },
          ]}
        />
      )}
    </section>
  );
}
