import { useState } from 'react';
import type { StepCategory } from '../../lib/sandboxReviewContract';

/** Rows on one page. */
export const STEPS_PER_PAGE = 25;
/** Open steps a draft needs before the filter is worth its space. */
export const FILTER_FROM = 6;

/** The order the page shows its sections in. */
export const ORDER: StepCategory[] = ['ready', 'needsInput', 'needsRecheck', 'failed', 'duplicates', 'separateConfirmation', 'completed'];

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
