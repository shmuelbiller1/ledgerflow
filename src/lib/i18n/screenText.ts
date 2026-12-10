import { useCallback } from 'react';
import type { ScreenStringEntry, TranslatedScreenId } from './screenTranslations';
import { fillOnboarding } from './stringTable';
import type { UiLanguage } from './uiLanguage';
import { useUiLanguage } from './useUiLanguage';

/**
 * G-6: one screen's English/Hebrew strings, kept in a module of its own so a screen downloads its words and no
 * other screen's (the D-62 rule). `allScreenTranslations.ts` adds every part to its screen's bundle, so the
 * Accessibility & language panel and the translation guards see one table per screen as before.
 */
export interface ScreenTextPart {
  /** the bundle the part belongs to */
  screenId: TranslatedScreenId;
  strings: readonly ScreenStringEntry[];
  byKey: ReadonlyMap<string, ScreenStringEntry>;
}

export function screenTextPart(screenId: TranslatedScreenId, strings: readonly ScreenStringEntry[]): ScreenTextPart {
  return { screenId, strings, byKey: new Map(strings.map(entry => [entry.key, entry])) };
}

/**
 * The sentence for `key`: the Hebrew when asked for and present, else the English. `fallback` is the English the
 * code shows when the key is missing (the guard tests check it equals the table's English), and `{name}` places are
 * filled from `values`, which are never translated (amounts, counts and names stay as given).
 */
export function partText(
  part: ScreenTextPart,
  language: UiLanguage,
  key: string,
  fallback: string,
  values?: Readonly<Record<string, string | number>>,
): string {
  const entry = part.byKey.get(key);
  const chosen = entry ? (language === 'he' && entry.he.trim() ? entry.he : entry.en) : fallback;
  return values ? fillOnboarding(chosen, values) : chosen;
}

/**
 * `text('key', 'English', { n: 3 })` for a screen, in the reader's language (Accessibility & language). A part of
 * the screen with a language picker of its own (the Help how-to library) passes that language as the last argument.
 */
export function useScreenText(part: ScreenTextPart) {
  const readerLanguage = useUiLanguage();
  return useCallback(
    (key: string, fallback: string, values?: Readonly<Record<string, string | number>>, language: UiLanguage = readerLanguage) =>
      partText(part, language, key, fallback, values),
    [part, readerLanguage],
  );
}
