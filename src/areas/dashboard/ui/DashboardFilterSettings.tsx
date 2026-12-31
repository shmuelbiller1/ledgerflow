import React, { useId, useState } from 'react';
import type { ChartAccount } from '../../../types';
import { useSavedViewsStore } from '../../../stores/useSavedViewsStore';
import type { DashboardFilter, DashboardFigure } from '../domain/dashboardFilter';
import { filterNarrows, filterShape, figureAnswer } from '../domain/dashboardFilter';
import { useArea } from '../../../locales/useArea';
import { dashboardWords } from '../../../locales/areas/dashboard';

/**
 * FILTERS: the page where a person chooses what the dashboard's big numbers follow (docs/design/FILTERS.md).
 * Dates, a saved view, accounts. A filter changes only what is shown, never the books.
 */
export default function DashboardFilterSettings({ filter, accounts, onChange, onReset, labels }: {
  filter: DashboardFilter;
  accounts: readonly ChartAccount[];
  onChange: (next: DashboardFilter) => void;
  onReset: () => void;
  labels?: string;
}) {
  const t = useArea(dashboardWords);
  const id = useId();
  const views = useSavedViewsStore(s => s.views);
  const [open, setOpen] = useState(false);
  const active = filterNarrows(filter);
  const shape = filterShape(filter, views.find(view => view.id === filter.viewId));
  const answers: Record<DashboardFigure, ReturnType<typeof figureAnswer>> = {
    cash: figureAnswer('cash', shape), owedToYou: figureAnswer('owedToYou', shape),
    youOwe: figureAnswer('youOwe', shape), profit: figureAnswer('profit', shape),
  };
  const names: Record<DashboardFigure, string> = {
    cash: t('dashboardWidgets.cash'), owedToYou: t('dashboardWidgets.owedYou'),
    youOwe: t('dashboardWidgets.youOwe'), profit: t('dashboardWidgets.profit'),
  };
  const narrowed = (Object.keys(answers) as DashboardFigure[]).filter(figure => answers[figure] === 'follows');
  const cannot = (Object.keys(answers) as DashboardFigure[]).filter(figure => answers[figure] === 'cannotNarrow');
  const toggleAccount = (accountId: string) => {
    const current = filter.accountIds || [];
    const next = current.includes(accountId) ? current.filter(one => one !== accountId) : [...current, accountId];
    onChange({ ...filter, accountIds: next.length ? next : undefined });
  };
  return <section aria-label={t('dashboardWidgets.chooseWhatShows')} className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => setOpen(open => !open)} aria-expanded={open} aria-controls={`${id}-panel`} className="btn-tonal min-h-11">
        {t('dashboardWidgets.chooseWhatShows')}
      </button>
      {active && <button type="button" onClick={onReset} className="btn-tonal min-h-11">{t('dashboardWidgets.resetFilter')}</button>}
    </div>
    {open && <div id={`${id}-panel`} className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-sm">
      <label className="flex flex-wrap items-center gap-2" htmlFor={`${id}-view`}>
        <span className="text-[var(--muted)]">{t('dashboardWidgets.filterView')}</span>
        <select id={`${id}-view`} value={filter.viewId || ''} onChange={event => onChange({ ...filter, viewId: event.target.value || undefined })} className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]">
          <option value="">{t('dashboardWidgets.filterNoView')}</option>
          {views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
        </select>
      </label>
      <fieldset>
        <legend className="text-[var(--muted)]">{t('dashboardWidgets.filterAccounts')}</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {accounts.map(account => <label key={account.id} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-2">
            <input type="checkbox" checked={(filter.accountIds || []).includes(account.id)} onChange={() => toggleAccount(account.id)} />
            <bdi>{account.name}</bdi>
          </label>)}
        </div>
      </fieldset>
      {labels && <p className="text-xs text-[var(--muted)]">{t('dashboardWidgets.filterLabels', { labels })}</p>}
      <p className="text-[var(--muted)]" role="status">
        {narrowed.length > 0 && <>{t('dashboardWidgets.filterFollows', { figures: narrowed.map(figure => names[figure]).join(', ') })} </>}
        {cannot.length > 0 && <>{t('dashboardWidgets.filterCannotNarrow', { figures: cannot.map(figure => names[figure]).join(', ') })}</>}
        {narrowed.length === 0 && cannot.length === 0 && t('dashboardWidgets.filterNothingSet')}
      </p>
      <p className="text-xs text-[var(--muted)]">{t('dashboardWidgets.filterShownOnly')}</p>
    </div>}
  </section>;
}
