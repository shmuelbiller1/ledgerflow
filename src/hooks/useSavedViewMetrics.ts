import { useMemo } from 'react';
import { computeSavedViewMetrics, type ViewMetrics } from '../lib/savedViewMetrics';
import type { SavedView } from '../stores/useSavedViewsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useBookCurrency } from './useBookCurrency';
import { useValuesWithProjects } from '../areas/reports/ui/useLabelValues';
import { useLabelCatalog } from './useLabelCatalog';

/**
 * What each saved view adds up to, by view id. Every view reads every entry, so it is counted again only when the
 * views, the books or the labels change, never because someone typed in a search box beside it (#1333 P1.11).
 */
export function useSavedViewMetrics(views: readonly SavedView[]): Map<string, ViewMetrics> {
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const currency = useBookCurrency();
  const catalog = useLabelCatalog(), nodes = useValuesWithProjects(views.some(view => view.filter?.projectId || view.filter?.labels));
  // the projects are values too when a view asks for one, as in the list it opens
  const labels = useMemo(() => ({ ...catalog, nodes }), [catalog, nodes]);
  return useMemo(() => new Map(views.map(view => [view.id, computeSavedViewMetrics(view, transactions, accounts, [], [], currency, labels)])),
    [views, transactions, accounts, currency, labels]);
}
