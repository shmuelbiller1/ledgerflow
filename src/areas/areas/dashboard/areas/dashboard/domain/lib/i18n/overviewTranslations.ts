import type { UiLanguage } from './uiLanguage';
import { fillOnboarding, indexTable, tableRows, tableText, type StringEntry } from './stringTable';
import enOverview from '../../locales/en/overview.json';
import heOverview from '../../locales/he/overview.json';
import { overview } from '../../locales/areas/overview';
import { areaMap } from './fromJson';

/**
 * AI12-N10-01 (#838): the words of the first-hour guide and the first-week checklist, in English and
 * Hebrew.
 *
 * These two screens travel with the Dashboard, which the app already loads in its own chunk, so their
 * copy belongs there rather than in the table the sign-in screen needs in the first download. The
 * English column is the only copy of these sentences: the screens no longer repeat them.
 */
const SCREEN_STRINGS = areaMap(overview, enOverview, heOverview);

export type OverviewStringKey = keyof typeof SCREEN_STRINGS;

export const OVERVIEW_TRANSLATIONS: readonly StringEntry[] = tableRows(SCREEN_STRINGS);

const BY_KEY = indexTable(SCREEN_STRINGS);

/** The sentence for a key in the selected language. */
export function overviewText(key: OverviewStringKey, language: UiLanguage): string {
  return tableText(BY_KEY, key, language);
}

/** `overviewText` with `{name}` placeholders filled: counts stay as given. */
export function overviewTextWith(
  key: OverviewStringKey,
  language: UiLanguage,
  values: Readonly<Record<string, string | number>>,
): string {
  return fillOnboarding(overviewText(key, language), values);
}

export type FirstWeekStepIdLike = 'accounts' | 'opening' | 'bank' | 'bank-line' | 'customer' | 'invoice' | 'payment' | 'profit-and-loss';

const STEP_KEYS: Readonly<Record<FirstWeekStepIdLike, { title: OverviewStringKey; description: OverviewStringKey; action: OverviewStringKey }>> = {
  accounts: { title: 'firstWeek.step.accounts.title', description: 'firstWeek.step.accounts.description', action: 'firstWeek.step.accounts.action' },
  opening: { title: 'firstWeek.step.opening.title', description: 'firstWeek.step.opening.description', action: 'firstWeek.step.opening.action' },
  bank: { title: 'firstWeek.step.bank.title', description: 'firstWeek.step.bank.description', action: 'firstWeek.step.bank.action' },
  'bank-line': { title: 'firstWeek.step.bank-line.title', description: 'firstWeek.step.bank-line.description', action: 'firstWeek.step.bank-line.action' },
  customer: { title: 'firstWeek.step.customer.title', description: 'firstWeek.step.customer.description', action: 'firstWeek.step.customer.action' },
  invoice: { title: 'firstWeek.step.invoice.title', description: 'firstWeek.step.invoice.description', action: 'firstWeek.step.invoice.action' },
  payment: { title: 'firstWeek.step.payment.title', description: 'firstWeek.step.payment.description', action: 'firstWeek.step.payment.action' },
  'profit-and-loss': { title: 'firstWeek.step.profit-and-loss.title', description: 'firstWeek.step.profit-and-loss.description', action: 'firstWeek.step.profit-and-loss.action' },
};

/** The checklist's words for a step, by id (the step list and its completion signals are unchanged). */
export function firstWeekStepText(
  step: { id: string },
  language: UiLanguage,
): { title: string; description: string; action: string } {
  const keys = STEP_KEYS[step.id as FirstWeekStepIdLike];
  if (!keys) return { title: '', description: '', action: '' };
  return {
    title: overviewText(keys.title, language),
    description: overviewText(keys.description, language),
    action: overviewText(keys.action, language),
  };
}
