import React, { Suspense } from 'react';
import { motion } from 'motion/react';
import { Loader2 } from 'lucide-react';
import { VIEW_COMPONENTS } from '../../config/registry';
import { useBrowserTitle } from '../../hooks/useBrowserTitle';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import { useAuthStore } from '../../stores/useAuthStore';
import { TAX_CAPABILITY_TABLE } from '../../lib/tax/capability';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { wordsReady } from '../../locales/load';
import { useUIStore } from '../../stores/useUIStore';
import { hasUnsavedDocumentWork } from '../../lib/pwaUpdateManager';
import { createRetryableLazy } from '../../lib/lazyWithRetry';

const TaxCapabilityNotice = createRetryableLazy(() => import('../reporting/TaxCapabilityNotice'));

interface MainViewSwitcherProps {
  activeTab: string;
}

const MainViewSwitcher = React.memo(({ activeTab }: MainViewSwitcherProps) => {
  const t = useArea(layoutWords);
  const Component = VIEW_COMPONENTS[activeTab];
  // #99: each screen starts fresh when the user switches books, so no list, draft or timer from the
  // previous workspace survives into the next (the key change remounts the screen)
  const workspaceKey = useAuthStore(s => `${s.user?.uid ?? ''}:${s.currentWorkspaceId ?? ''}`);
  // C-55/C-60: capability badge on tax screens, with the tax-profile facts banner when profiles exist.
  const taxProfiles = useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles);
  // a screen keeps some of its words (a sorted list, a chosen label): in another language it starts again, once that
  // language is here — but never over typed work, which would be lost
  const language = useUIStore(s => s.language);
  const [shown, setShown] = React.useState(language);
  React.useEffect(() => {
    if (shown === language) return undefined;
    let left = false;
    void wordsReady(language).then(() => { if (!left && !hasUnsavedDocumentWork()) setShown(language); });
    return () => { left = true; };
  }, [shown, language]);
  useCommandDispatcher();
  useBrowserTitle();
  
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
