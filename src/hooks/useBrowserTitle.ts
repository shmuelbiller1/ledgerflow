import { useEffect } from 'react';
import { BRAND } from '../config/brand';
import { pageLabel } from '../config/pageLabels';
import { currentPage } from '../lib/pinnedPages';
import { useUIStore } from '../stores/useUIStore';

/**
 * The browser tab, the history and a saved PDF carry the name of the page that is open (P2-50): "Invoices | …". The
 * name of the page only, never a customer or an amount, because a tab is seen by whoever looks at the screen.
 */
export function useBrowserTitle(inTheBooks: boolean): void {
  const activeTab = useUIStore(state => state.activeTab);
  const activeReportTab = useUIStore(state => state.activeReportTab);
  const activeSettingsTab = useUIStore(state => state.activeSettingsTab);
  const language = useUIStore(state => state.language);
  useEffect(() => {
    if (!inTheBooks) return;
    const before = document.title;
    const page = pageLabel(currentPage({ activeTab, activeReportTab, activeSettingsTab }), language);
    document.title = `${page} | ${language === 'he' ? BRAND.nameHe : BRAND.name}`;
    return () => { document.title = before; };
  }, [inTheBooks, activeTab, activeReportTab, activeSettingsTab, language]);
}
