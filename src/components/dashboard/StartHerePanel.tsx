import { useState } from 'react';
import { X } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { featureCatalog } from '../../lib/featureCatalog';
import { runFeatureAction } from '../../lib/featureActions';
import type { FeatureActionId } from '../../lib/featureSearch';
import { isStartHereDismissed, dismissStartHere } from '../../lib/startHereDismissal';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';

const JOBS: ReadonlyArray<{ key: string; actionId: FeatureActionId }> = [
  { key: 'startHere.jobs.sendInvoice', actionId: 'newInvoice' },
  { key: 'startHere.jobs.recordExpense', actionId: 'recordExpense' },
  { key: 'startHere.jobs.importBank', actionId: 'importBank' },
  { key: 'startHere.jobs.bringBooks', actionId: 'bringBooks' },
  { key: 'startHere.jobs.severalCompanies', actionId: 'severalCompanies' },
];

/** Ask what the person wants to do first, then open that exact screen or action (EASY-3). */
export default function StartHerePanel() {
  const t = useArea(featureSearch);
  const language = useUIStore(s => s.language);
  const developerMode = useUIStore(s => s.developerMode);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const isOwner = useAuthStore(s => s.isAdmin);
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const hasEntries = useLedgerStore(s => s.transactions.length > 0);
  const role = useCurrentRole();
  const interceptionKey = `${uid}:${workspaceId}`;
  const [closedKey, setClosedKey] = useState(() => isStartHereDismissed(uid, workspaceId) ? interceptionKey : null);
  // A business with years of books does not need the first-day question.
  if (hasEntries || closedKey === interceptionKey || isStartHereDismissed(uid, workspaceId)) return null;
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  return (
    <section aria-labelledby="start-here-title" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="start-here-title" className="text-sm font-semibold text-[var(--text)]">{t('startHere.title')}</h2>
          <p className="mt-1 text-xs text-[var(--muted)]">{t('startHere.description')}</p>
        </div>
        <button
          type="button"
          aria-label={t('startHere.close')}
          title={t('startHere.close')}
          onClick={() => { dismissStartHere(uid, workspaceId); setClosedKey(interceptionKey); }}
          className="btn-quiet btn-icon min-h-11 min-w-11 shrink-0"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {JOBS.map(job => {
          const entry = catalog.find(item => item.actionId === job.actionId);
          const available = Boolean(entry && entry.availability === 'available');
          const label = t(job.key as Parameters<typeof t>[0]);
          return (
            <button
              key={job.actionId}
              type="button"
              disabled={!available}
              title={!available ? t('guidance.permission') : undefined}
              onClick={() => { if (available) runFeatureAction(job.actionId); }}
              className="btn-tonal min-h-11"
            >{label}</button>
          );
        })}
      </div>
      {!JOBS.every(job => catalog.find(item => item.actionId === job.actionId)?.availability === 'available') && (
        <p className="text-xs text-[var(--muted)]">{t('guidance.permission')}</p>
      )}
    </section>
  );
}
