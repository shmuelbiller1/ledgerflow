import { useCallback } from 'react';
import type { ScreenTextPart } from './screenTextPart';
import { fillOnboarding } from './stringTable';
import type { UiLanguage } from './uiLanguage';
import { useUiLanguage } from './useUiLanguage';

export { screenTextPart, type ScreenTextPart } from './screenTextPart';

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
  const inLanguage = entry ? ((entry as unknown as Record<string, string>)[language]) : undefined;
  const chosen = entry
    ? (typeof inLanguage === 'string' && inLanguage.trim() ? inLanguage : entry.en)
    : fallback;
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
