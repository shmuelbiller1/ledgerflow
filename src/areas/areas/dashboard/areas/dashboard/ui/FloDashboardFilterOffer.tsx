import React, { useState } from 'react';
import { useArea } from '../../../locales/useArea';
import { dashboardWords } from '../../../locales/areas/dashboard';
import { EMPTY_DASHBOARD_FILTER, readDashboardFilter, writeDashboardFilter, type DashboardFilter } from '../domain/dashboardFilter';
import type { DashboardFilterOffer } from '../../../lib/floTurn';

/**
 * FILTERS: the dashboard filter Flo offered, shown in the chat with Show it on the dashboard.
 *
 * The server checked the filter against the books and answered with what it would do; nothing was written and
 * the books are not touched. The filter is kept in this person's browser (the same key the dashboard reads)
 * and only when they press the button, so a filter is never applied behind their back. The page is asked to
 * re-read the filter through the `lf-dashboard-filter` event. An offer with `clear` removes the filter
 * instead: "back to normal", every figure the whole books again.
 */
export function FloDashboardFilterOffer({ offer, uid, workspaceId }: { offer: DashboardFilterOffer; uid?: string | null; workspaceId: string }) {
  const t = useArea(dashboardWords);
  const [done, setDone] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  const apply = () => {
    if (offer.clear) {
      writeDashboardFilter(uid ?? null, workspaceId, EMPTY_DASHBOARD_FILTER);
      try { window.dispatchEvent(new CustomEvent('lf-dashboard-filter', { detail: readDashboardFilter(uid ?? null, workspaceId) })); } catch { /* the dashboard reads the stored filter on its next render */ }
      setDone(true);
      return;
    }
    const next: DashboardFilter = {
      range: offer.filter.range,
      ...(offer.filter.period ? { period: offer.filter.period } : {}),
      ...(offer.filter.labels ? { labels: offer.filter.labels } : {}),
      ...(offer.filter.accountIds.length ? { accountIds: offer.filter.accountIds } : {}),
    };
    writeDashboardFilter(uid ?? null, workspaceId, next);
    try { window.dispatchEvent(new CustomEvent('lf-dashboard-filter', { detail: readDashboardFilter(uid ?? null, workspaceId) })); } catch { /* the dashboard reads the stored filter on its next render */ }
    setDone(true);
  };

  const figureNames: Record<string, string> = {
    cash: t('dashboardWidgets.cash'), owedToYou: t('dashboardWidgets.owedYou'),
    youOwe: t('dashboardWidgets.youOwe'), profit: t('dashboardWidgets.profit'),
  };
  const figureList = (names: string[]) => names.map(name => figureNames[name] || name).join(', ');
  const parts = offer.clear ? [t('dashboardWidgets.filterOfferClear')] : [
    t('dashboardWidgets.filterOfferPeriod', { startDate: offer.period.startDate, endDate: offer.period.endDate }),
    ...(offer.filter.labels ? [offer.filter.labels] : []),
    ...(offer.filter.accounts.length ? [offer.filter.accounts.map(a => a.name).join(', ')] : []),
  ];

  return (
    <div role="group" aria-label={t('dashboardWidgets.filterOfferTitle')} className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]" data-testid="flo-dashboard-filter-offer">
      <p className="font-semibold" data-testid="flo-dashboard-filter-title">{t('dashboardWidgets.filterOfferTitle')}</p>
      <p className="text-[var(--muted)]" data-testid="flo-dashboard-filter-summary">{parts.join(' · ')}</p>
      {!offer.clear && offer.follows.length > 0 && <p className="text-[var(--muted)]">{t('dashboardWidgets.filterOfferFigures', { figures: figureList(offer.follows) })}</p>}
      {offer.cannotNarrow.length > 0 && <p className="text-[var(--muted)]">{t('dashboardWidgets.filterOfferCannot', { figures: figureList(offer.cannotNarrow) })}</p>}
      {done ? (
        <p role="status" data-testid="flo-dashboard-filter-done">{t('dashboardWidgets.filterOfferApplied')} {t('dashboardWidgets.filterOfferNever')}</p>
      ) : (
        <>
          <p className="text-[var(--muted)]">{t('dashboardWidgets.filterOfferNever')}</p>
          <div className="flex gap-2">
            <button type="button" onClick={apply} className="btn-primary" data-testid="flo-dashboard-filter-apply">{t(offer.clear ? 'dashboardWidgets.filterOfferClearApply' : 'dashboardWidgets.filterOfferApply')}</button>
            <button type="button" onClick={() => setDismissed(true)} className="btn-quiet" data-testid="flo-dashboard-filter-dismiss">{t('dashboardWidgets.filterOfferDismiss')}</button>
          </div>
        </>
      )}
    </div>
  );
}
