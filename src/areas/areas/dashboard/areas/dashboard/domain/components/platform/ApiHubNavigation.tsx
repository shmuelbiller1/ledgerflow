

import { cn } from '../../lib/utils';


import type { useApiHubModel } from './useApiHubModel';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';
export function ApiHubNavigation({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 const { activeTab, setActiveTab, loadBillingStatus, fetchLogs } = model;
 return (<div className="flex bg-[var(--ink)] border border-[var(--line)] p-1.5 rounded-xl gap-1 mb-6 max-w-4xl shrink-0 overflow-x-auto">
        <button
          onClick={() => setActiveTab('overview')}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'overview' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.overview')}
        </button>
        <button
          onClick={() => setActiveTab('keys')}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'keys' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.authKeys')}
        </button>
        <button
          onClick={() => setActiveTab('docs')}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'docs' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.docs')}
        </button>
        <button
          onClick={() => setActiveTab('sandbox')}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'sandbox' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold text-[var(--pos)] font-black" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.playgroundSandbox')}
        </button>
        <button
          onClick={() => {
            setActiveTab('logs');
            fetchLogs();
          }}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'logs' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold text-[var(--brass-text)]" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.apiLogs')}
        </button>
        <button
          onClick={() => {
            setActiveTab('billing');
            loadBillingStatus();
          }}
          className={cn(
            "flex-1 py-1 px-3 text-xs font-black uppercase tracking-wider rounded-lg transition-all text-center whitespace-nowrap cursor-pointer",
            activeTab === 'billing' ? "bg-[var(--surface)] text-[var(--text)] shadow-2xs border border-[var(--line)] font-bold text-[var(--brass-text)]" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {t('apiHubNavigation.computeMetering')}
        </button>
      </div>);
}
