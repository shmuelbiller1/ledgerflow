import { BASE_LANGUAGE, localeOf } from '../locales/config';
import { chosenLanguage } from '../locales/table';

/**
 * The place whose dates and numbers match the language on the screen: Hebrew ones in Hebrew, Spanish
 * ones in Spanish, and in English the browser's own English (a UK browser keeps day/month) or US
 * English when the browser speaks another language.
 */
export function screenLocale(): string {
  const language = chosenLanguage();
  if (language !== BASE_LANGUAGE) return localeOf(language);
  const own = typeof navigator === 'undefined' ? '' : navigator.language || '';
  return /^en(-|$)/i.test(own) ? own : 'en-US';
}

/** `2026-09` → "September 2026", in the language the screens are showing. */
export function monthTitle(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(year, (index || 1) - 1, 1).toLocaleDateString(screenLocale(), { month: 'long', year: 'numeric' });
}

/** "Sep", in the language the screens are showing. */
export const shortMonth = (day: Date): string => day.toLocaleDateString(screenLocale(), { month: 'short' });

/** "Sep 05" on a chart, or "Sep 05, 14:03:22" beside a log line, in the language the screens are showing. */
export const shortDay = (day: Date): string => day.toLocaleDateString(screenLocale(), { month: 'short', day: '2-digit' });
export const shortMoment = (moment: Date, seconds = false): string => moment.toLocaleString(screenLocale(), {
  month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(seconds ? { second: '2-digit' as const } : {}),
});

const STEPS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3_600], ['minute', 60]];

/** "3 days ago", "yesterday", in the language the screens are showing. Show the exact moment beside it (`fullMoment`). */
export function howLongAgo(moment: Date, now: Date = new Date()): string {
  const seconds = (moment.getTime() - now.getTime()) / 1000;
  const words = new Intl.RelativeTimeFormat(screenLocale(), { numeric: 'auto' });
  const step = STEPS.find(([, size]) => Math.abs(seconds) >= size);
  return step ? words.format(Math.trunc(seconds / step[1]), step[0]) : words.format(0, 'second');
}

/** "24 December 2026, 14:03": the exact moment behind a short one. */
export const fullMoment = (moment: Date): string => moment.toLocaleString(screenLocale(), { dateStyle: 'long', timeStyle: 'short' });
