import React, { Suspense } from 'react';
import { motion } from 'motion/react';
import { Loader2 } from 'lucide-react';
import { VIEW_COMPONENTS } from '../../config/registry';
import { useBrowserTitle } from '../../hooks/useBrowserTitle';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { checkNewRecordAccess, checkPageAccess, pageAccessMessage, type PageAccessResult } from '../../areas/platform/domain/pageAccess';
import { TAX_CAPABILITY_TABLE } from '../../lib/tax/capability';
import { layoutWords } from '../../locales/areas/layout';
import { pageAccessWords } from '../../locales/areas/page-access';
import { useArea } from '../../locales/useArea';
import { wordsReady } from '../../locales/load';
import { hasUnsavedDocumentWork } from '../../lib/pwaUpdateManager';
import { createRetryableLazy } from '../../lib/lazyWithRetry';

const TaxCapabilityNotice = createRetryableLazy(() => import('../reporting/TaxCapabilityNotice'));

interface MainViewSwitcherProps {
  activeTab: string;
}

const MainViewSwitcher = React.memo(({ activeTab }: MainViewSwitcherProps) => {
  const t = useArea(layoutWords);
  const accessWords = useArea(pageAccessWords);
  const Component = VIEW_COMPONENTS[activeTab];
  // #99: each screen starts fresh when the user switches books, so no list, draft or timer from the
  // previous workspace survives into the next (the key change remounts the screen)
  const workspaceKey = useAuthStore(s => `${s.user?.uid ?? ''}:${s.currentWorkspaceId ?? ''}`);
  // C-55/C-60: capability badge on tax screens, with the tax-profile facts banner when profiles exist.
  const taxProfiles = useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles);
  const language = useUIStore(s => s.language);
  const developerMode = useUIStore(s => s.developerMode);
  const isAdmin = useAuthStore(s => s.isAdmin);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const role = useCurrentRole();
  const newRecord = useUIStore(s => s.newRecord);
  // a screen keeps some of its words (a sorted list, a chosen label): in another language it starts again, once that
  // language is here — but never over typed work, which would be lost
  const [shown, setShown] = React.useState(language);
  React.useEffect(() => {
    if (shown === language) return undefined;
    let left = false;
    void wordsReady(language).then(() => { if (!left && !hasUnsavedDocumentWork()) setShown(language); });
    return () => { left = true; };
  }, [shown, language]);
  useCommandDispatcher();
  useBrowserTitle();
  const context = { role, isAdmin, developerMode, modules };
  const pageAccess = checkPageAccess({ tab: activeTab }, context);
  const createAccess = newRecord ? checkNewRecordAccess(newRecord, context) : null;
  const denial: PageAccessResult | null = !pageAccess.allowed ? pageAccess : createAccess && !createAccess.allowed ? createAccess : null;

  // The one gate every route passes before a screen mounts: typed hash, saved link, pin,
  // Alt+number, bookmark, command palette and back/forward all end at this render.
  if (denial) {
    return (
      <div className="relative flex-1 flex flex-col w-full min-h-full">
        <div className="flex-1 flex items-center justify-center p-6">
          <div role="alert" className="max-w-md rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 text-center">
            <h2 className="text-lg font-semibold text-[var(--text)]">{accessWords('pageAccess.title')}</h2>
            <p className="mt-2 text-sm text-[var(--muted)]">{pageAccessMessage(denial, language)}</p>
          </div>
        </div>
      </div>
    );
  }
  
  return (
    <div className="relative flex-1 flex flex-col w-full min-h-full">
      <ViewErrorBoundary key={`${activeTab}:${workspaceKey}:${shown}`} viewName={activeTab}>
        <Suspense fallback={
          <div className="min-h-full flex flex-col items-center justify-center space-y-6 flex-1">
            <Loader2 className="animate-spin text-[var(--faint)]" size={32} />
            <div className="text-center space-y-2">
              <span className="text-sm font-medium text-[var(--muted)]">{t('mainViewSwitcher.loading')}</span>
            </div>
          </div>
        }>
          <motion.div
            key={`${activeTab}:${workspaceKey}`}
            initial={{ y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -5 }}
            transition={{ duration: 0.2 }}
            className="flex-1 flex flex-col w-full min-h-full"
          >
            {Component ? (
              <>
                {TAX_CAPABILITY_TABLE[activeTab] && (
                  <TaxCapabilityNotice screenId={activeTab} profiles={taxProfiles} />
                )}
                <Component />
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="text-4xl mb-4">🚧</div>
                  <h2 className="text-xl font-medium text-[var(--text)]">{t('mainViewSwitcher.moduleUnderConstruction')}</h2>
                  <p className="text-[var(--muted)] mt-2 text-sm">{t('mainViewSwitcher.viewCurrentlyBeingUpdated', { activeTab })}</p>
                </div>
              </div>
            )}
          </motion.div>
        </Suspense>
      </ViewErrorBoundary>
    </div>
  );
});

MainViewSwitcher.displayName = 'MainViewSwitcher';
export default MainViewSwitcher;
