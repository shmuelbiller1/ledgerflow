import { isRtl, type Language } from '../../locales/config';

/** The language code the screens can show. One type for the whole app (`Language`). */
export type UiLanguage = Language;

/** Writing direction of a language: right to left for Hebrew, left to right for the others. */
export function directionOf(language: UiLanguage): 'rtl' | 'ltr' {
  return isRtl(language) ? 'rtl' : 'ltr';
}

/** Apply the document language and writing direction for the selected UI language. */
export function applyUiLanguage(
  language: UiLanguage,
  root: Pick<HTMLElement, 'dir' | 'lang'>,
): void {
  root.dir = directionOf(language);
  root.lang = language;
}
