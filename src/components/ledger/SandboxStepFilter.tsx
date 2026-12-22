import React, { useId, useState } from 'react';
import { useAssistantText, type AssistantString } from '../intelligence/assistantText';
import type { ReviewStep, StepCategory } from '../../lib/sandboxReviewContract';

/** Rows on one page. */
export const STEPS_PER_PAGE = 25;
/** Open steps a draft needs before the filter is worth its space. */
export const FILTER_FROM = 6;

const CATEGORY_NAME: Record<StepCategory, AssistantString> = {
  ready: 'Ready', needsInput: 'Needs your input', needsRecheck: 'Changed since review', failed: 'Could not be rebuilt',
  duplicates: 'Duplicates', separateConfirmation: 'Separate confirmation', completed: 'Completed',
};
/** The order the page shows its sections in. */
const ORDER = Object.keys(CATEGORY_NAME) as StepCategory[];

export interface StepFilter {
  text: string;
  category: StepCategory | '';
  page: number;
  /** Every step the filter finds, on all pages. */
  matching: string[];
  /** The part of them on this page. */
  shown: string[];
  pages: number;
  change: (next: { text?: string; category?: StepCategory | ''; page?: number }) => void;
}

/** Filters and pages the whole draft in the order of its sections. `resetKey` is the draft: another one starts unfiltered. */
export function useStepFilter(categories: Record<StepCategory, string[]>, textOf: (id: string) => string, resetKey: string): StepFilter {
  const [state, setState] = useState<{ key: string; text: string; category: StepCategory | ''; page: number }>({ key: resetKey, text: '', category: '', page: 0 });
  const now = state.key === resetKey ? state : { key: resetKey, text: '', category: '' as const, page: 0 };
  const wanted = now.text.trim().toLowerCase();
  const matching = ORDER.filter(category => !now.category || category === now.category).flatMap(category => categories[category])
    .filter(id => !wanted || textOf(id).toLowerCase().includes(wanted));
  const pages = Math.max(1, Math.ceil(matching.length / STEPS_PER_PAGE));
  const page = Math.min(now.page, pages - 1);
  return {
    text: now.text, category: now.category, page, pages, matching,
    shown: matching.slice(page * STEPS_PER_PAGE, (page + 1) * STEPS_PER_PAGE),
    change: next => setState({ ...now, page: 0, ...next }),
  };
}

const button = 'btn-tonal text-xs min-h-9 px-2.5';

/** Finds steps, and selects this page or everything the filter finds: the two are named apart, with their counts. */
export function StepFilterBar({ filter, steps, selected, disabled, onSelect }: {
  filter: StepFilter; steps: ReviewStep[]; selected: ReadonlySet<string>; disabled: boolean; onSelect: (ids: string[]) => void;
}) {
  const t = useAssistantText();
  const id = useId();
  // a step the books moved under is confirmed by selecting it, so it is only ever selected one at a time
  const selectable = new Set(steps.filter(step => step.state === 'pending' || step.state === 'failed').map(step => step.id));
  const rechecks = new Set(steps.filter(step => step.state === 'needs-recheck').map(step => step.id));
  const single = filter.matching.filter(step => rechecks.has(step)).length;
  const page = filter.shown.filter(step => selectable.has(step));
  const all = filter.matching.filter(step => selectable.has(step));
  const found = new Set(filter.matching);
  const hidden = [...selected].filter(step => !found.has(step)).length;
  const add = (ids: string[]) => onSelect([...new Set([...selected, ...ids])]);
  return (
    <div role="group" aria-label={t('Find steps')} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={`${id}-text`} className="block text-xs text-[var(--muted)] mb-1">{t('Search these steps')}</label>
          <input id={`${id}-text`} type="search" className="input-field text-sm min-h-9 py-1" value={filter.text} onChange={e => filter.change({ text: e.target.value })} />
        </div>
        <div>
          <label htmlFor={`${id}-category`} className="block text-xs text-[var(--muted)] mb-1">{t('Show')}</label>
          <select id={`${id}-category`} className="input-field text-sm min-h-9 py-1" value={filter.category} onChange={e => filter.change({ category: e.target.value as StepCategory | '' })}>
            <option value="">{t('All steps')}</option>
            {ORDER.map(category => <option key={category} value={category}>{t(CATEGORY_NAME[category])}</option>)}
          </select>
        </div>
        <button type="button" className={button} disabled={disabled || page.length === 0} onClick={() => add(page)}>{t('Select this page ({count})', { count: page.length })}</button>
        <button type="button" className={button} disabled={disabled || all.length === 0} onClick={() => add(all)}>{t('Select all {count} found, on every page', { count: all.length })}</button>
        <button type="button" className={button} disabled={disabled || selected.size === 0} onClick={() => onSelect([])}>{t('Clear selection')}</button>
      </div>
      <p role="status" className="text-xs text-[var(--muted)]">
        {t('{found} of {total} steps found · {selected} selected', { found: filter.matching.length, total: steps.length, selected: selected.size })}
        {single > 0 && <> · {t('{count} changed since review: read and select each one yourself', { count: single })}</>}
        {hidden > 0 && <> · {t('{count} selected but not in this list', { count: hidden })}</>}
      </p>
    </div>
  );
}

export function StepPager({ filter }: { filter: StepFilter }) {
  const t = useAssistantText();
  if (filter.pages < 2) return null;
  return (
    <nav aria-label={t('Pages of steps')} className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
      <button type="button" className={button} disabled={filter.page === 0} onClick={() => filter.change({ page: filter.page - 1 })}>{t('Previous page')}</button>
      <span>{t('Page {page} of {pages}', { page: filter.page + 1, pages: filter.pages })}</span>
      <button type="button" className={button} disabled={filter.page >= filter.pages - 1} onClick={() => filter.change({ page: filter.page + 1 })}>{t('Next page')}</button>
    </nav>
  );
}
