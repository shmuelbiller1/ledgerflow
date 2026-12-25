import { useEffect } from 'react';
import { BRAND } from '../config/brand';
import { localized } from '../locales/config';
import { pageLabel } from '../config/pageLabels';
import { currentPage } from '../lib/pinnedPages';
import { useUIStore } from '../stores/useUIStore';

/**
 * The browser tab, the history and a saved PDF carry the name of the page that is open (P2-50): "Invoices | …". The
 * name of the page only, never a customer or an amount, because a tab is seen by whoever looks at the screen.
 * Called where the open page is shown: the list of pages is large, and the sign-in screen must not load it.
 */
export function useBrowserTitle(): void {
  const activeTab = useUIStore(state => state.activeTab);
  const activeReportTab = useUIStore(state => state.activeReportTab);
  const activeSettingsTab = useUIStore(state => state.activeSettingsTab);
  const language = useUIStore(state => state.language);
  useEffect(() => {
    const before = document.title;
    const page = pageLabel(currentPage({ activeTab, activeReportTab, activeSettingsTab }), language);
    document.title = `${page} | ${localized({ en: BRAND.name, he: BRAND.nameHe }, language)}`;
    return () => { document.title = before; };
  }, [activeTab, activeReportTab, activeSettingsTab, language]);
}
