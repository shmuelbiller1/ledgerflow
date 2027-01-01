import { useMemo } from 'react';
import { ChevronRight, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useDataCheckFindings } from '../../hooks/useDataCheckFindings';
import { getBackupHealth } from '../../lib/ledgerBackupHealth';
import { booksSafety } from '../../lib/booksSafety';
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';

/** EU-H2: "Your books are safe" on the overview — last backup, months closed, problems found, each with a link. Read-only. */
export default function BooksSafeCard() {
  const t = useArea(dashboardWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const goToPage = useUIStore(s => s.goToPage);
  const { findings, loading, failed, partial } = useDataCheckFindings();
  const rows = useMemo(() => (!workspace ? [] : booksSafety({ backup: getBackupHealth(workspace.id), lockDate: workspace.lockDate, findings, partial, failed })), [workspace, findings, partial, failed]);
  // still arriving: nothing yet. A list that failed is said so, and the backup and closing rows stay.
  if ((loading && !failed) || !workspace) return null;
  const allOk = rows.every(r => r.ok);
  return (
    <section aria-labelledby="books-safe-title" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <h2 id="books-safe-title" className="flex items-center gap-2 text-sm font-bold text-[var(--text)]">
        {allOk ? <ShieldCheck aria-hidden="true" size={16} className="text-[var(--pos)]" /> : <AlertTriangle aria-hidden="true" size={16} className="text-[var(--warn-plain)]" />}
        {allOk ? t('booksSafeCard.yourBooksSafe') : t('booksSafeCard.keepingYourBooksSafe')}
      </h2>
      <ul className="mt-2 divide-y divide-[var(--line)]">
        {rows.map(row => (
          <li key={row.id}>
            <button type="button" onClick={() => goToPage(row.page)} className="w-full flex items-center justify-between gap-3 min-h-11 py-2 text-start hover:bg-[var(--elevated)] rounded">
              <span className={`text-sm ${row.ok ? 'text-[var(--text)]' : 'font-semibold text-[var(--warn-plain)]'}`}>{row.text}</span>
              <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-[var(--muted)] rtl:rotate-180" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
