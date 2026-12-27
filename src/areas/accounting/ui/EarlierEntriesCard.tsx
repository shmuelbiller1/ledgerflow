import { FileUp } from 'lucide-react';
import { runFeatureAction } from '../../../lib/featureActions';
import { migrationWords } from '../../../locales/areas/migration';
import { useArea } from '../../../locales/useArea';

/** Settings → Import data: the way to the window that brings in another program's entries (a journal or a ledger). */
export default function EarlierEntriesCard() {
  const t = useArea(migrationWords);
  return (
    <section className="ledger-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-6" aria-labelledby="earlier-entries-title">
      <div className="min-w-40 flex-1">
        <h2 id="earlier-entries-title" className="text-sm font-bold text-[var(--text)]">{t('qBOMigrationWizardView.quickbooksSwitcher')}</h2>
        <p className="text-xs text-[var(--muted)]">{t('earlierEntriesCard.what')}</p>
      </div>
      <button type="button" onClick={() => runFeatureAction('bringBooks')} className="btn-tonal min-h-11 inline-flex items-center gap-2 text-sm">
        <FileUp size={16} aria-hidden="true" /> {t('earlierEntriesCard.open')}
      </button>
    </section>
  );
}
