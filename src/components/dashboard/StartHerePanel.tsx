import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { featureCatalog } from '../../lib/featureCatalog';
import { runFeatureAction } from '../../lib/featureActions';
import type { FeatureActionId } from '../../lib/featureSearch';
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
  const role = useCurrentRole();
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  return (
    <section aria-labelledby="start-here-title" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
      <div>
        <h2 id="start-here-title" className="text-sm font-semibold text-[var(--text)]">{t('startHere.title')}</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">{t('startHere.description')}</p>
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
