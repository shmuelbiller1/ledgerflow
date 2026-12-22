import { BASE_LANGUAGE, type Language } from './config';
import { areaText, registerAreaText, type TextTable } from './table';

/**
 * Downloads one area's text for one language (I18N-1: "only the chosen language is downloaded").
 *
 * The whole app's text is at its bundle budget, so a language is fetched per area, when a screen
 * needs it, and never as one big file: a Hebrew reader who opens Purchases downloads
 * `he/purchases.json` and not the reports, help centre or onboarding columns. English is never
 * fetched — its column is registered by the area module that the screen already imports.
 *
 * This is the only place a language file is imported, and the import is a template so the bundler
 * emits one chunk per language/area: adding `src/locales/es/purchases.json` needs no code change.
 *
 * The server does not use this (a `require` of a computed path is not bundleable): it imports the
 * columns it needs statically and registers them with `registerAreaText` (see `docs/I18N.md`).
 */

const pending = new Map<string, Promise<void>>();

/** True when `language`'s column for `area` is in the page and can be read synchronously. */
export function isAreaLoaded(language: Language, area: string): boolean {
  return language === BASE_LANGUAGE || areaText(language, area) !== undefined;
}

/** Downloads `language`'s column for `area` once; a second call while it is in flight joins the first. */
export async function loadAreaText(language: Language, area: string): Promise<void> {
  if (isAreaLoaded(language, area)) return;
  const key = `${language}/${area}`;
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const task = (async () => {
    try {
      const module = (await import(`./${language}/${area}.json`)) as TextTable & { default?: TextTable };
      registerAreaText(language, area, module.default ?? module);
    } catch {
      // An area this language has no file for yet keeps showing English; the format test lists the
      // areas and languages that exist, so a missing file is caught there rather than in a screen.
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, task);
  return task;
}
