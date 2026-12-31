import type React from 'react';
import { useUIStore } from '../../../stores/useUIStore';
import type { PinnedPage } from '../../../lib/pinnedPages';

export function movePaletteResultFocus(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const buttons = Array.from(event.currentTarget.closest('[role="region"]')?.querySelectorAll<HTMLButtonElement>('[data-palette-result]') ?? []);
  if (!buttons.length) return;
  event.preventDefault();
  const at = buttons.indexOf(event.currentTarget);
  const next = event.key === 'ArrowDown' ? (at + 1) % buttons.length : (at <= 0 ? buttons.length - 1 : at - 1);
  buttons[next]?.focus();
}

/** Open the search-only destinations: report period, help article, page or setting, nav-only record. */
export function handleSearchPaletteNavigation(item: {
  type: string;
  payload?: unknown;
  record?: unknown;
  nav?: { tab?: string; sub?: string };
}, reset: () => void, close: () => void): boolean {
  if (item.type === 'figure') {
    const report = item.payload as { sub: string; startDate: string; endDate: string };
    useUIStore.getState().openReportPeriod(report.sub, report.startDate, report.endDate);
    reset();
    close();
    return true;
  }
  if (item.type === 'help') {
    useUIStore.getState().openHelpFocus(item.payload as { articleId?: string; query: string });
    reset();
    close();
    return true;
  }
  if (item.type === 'page' || item.type === 'setting') {
    useUIStore.getState().goToPage(item.payload as PinnedPage);
    reset();
    close();
    return true;
  }
  if (item.type === 'record' && !item.record && item.nav?.tab) {
    useUIStore.getState().goToPage({ tab: item.nav.tab, ...(item.nav.sub ? { sub: item.nav.sub } : {}) });
    reset();
    close();
    return true;
  }
  return false;
}
