import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { pageLabel } from '../../config/pageLabels';
import { currentPage } from '../../lib/pinnedPages';
import { topicLabelForTab } from '../../ui/toolTopics';
import { areaForPage, featureAreaLabel } from '../../lib/featureCatalog';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';

/** Understandable path and back action on every screen (P2.6): workspace → area → page. */
export default function Breadcrumbs() {
  const t = useArea(featureSearch);
  const language = useUIStore(s => s.language);
  const activeTab = useUIStore(s => s.activeTab);
  const activeReportTab = useUIStore(s => s.activeReportTab);
  const activeSettingsTab = useUIStore(s => s.activeSettingsTab);
  const workspaceName = useAuthStore(s => s.getCurrentWorkspace()?.name || '');
  const page = currentPage({ activeTab, activeReportTab, activeSettingsTab });
  const area = topicLabelForTab(page.tab, language) || featureAreaLabel(areaForPage(page), language);
  const label = pageLabel(page, language);
  // Main screens keep the page heading itself; the breadcrumb path is for report and settings subpages.
  if (!page.sub) return null;
  return (
    <nav aria-label={t('breadcrumb.label')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs text-[var(--muted)]">
      <button
        type="button"
        onClick={() => { if (typeof window !== 'undefined') window.history.back(); }}
        aria-label={t('breadcrumb.back')}
        title={t('breadcrumb.back')}
        className="btn-quiet btn-icon min-h-11 shrink-0"
      >
        <ArrowLeft aria-hidden="true" size={15} className="rtl:rotate-180" />
      </button>
      <ol className="flex min-w-0 items-center gap-1 sm:flex-wrap">
        {workspaceName && <li className="hidden max-w-[140px] truncate sm:block" title={workspaceName}>{workspaceName}</li>}
        {workspaceName && <li aria-hidden="true" className="hidden sm:block"><ChevronRight size={12} className="rtl:rotate-180" /></li>}
        <li className="hidden shrink-0 sm:block">{area}</li>
        <li aria-hidden="true" className="hidden sm:block"><ChevronRight size={12} className="rtl:rotate-180" /></li>
        <li aria-current="page" className="min-w-0 truncate font-medium text-[var(--text)]">{label}</li>
      </ol>
    </nav>
  );
}
