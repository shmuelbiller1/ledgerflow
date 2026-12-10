import { REPORTS_TRANSLATION_BUNDLE } from './reportTranslations';
import { MAIN_SCREEN_TRANSLATIONS, type ScreenStringEntry, type ScreenTranslationBundle, type TranslatedScreenId } from './screenTranslations';
import { fetchWithTimeout } from '../fetchWithTimeout';

/**
 * G-6 / G-22: the 12 screens' own translation tables, in their usual order (Reports after Reconciliation). D-62:
 * kept apart from screenTranslations.ts, so importing this — and with it every report string — is a choice a
 * screen makes (only Help → Accessibility & language does).
 *
 * The per-screen modules (`screens/`) are not imported here: each stays inside its own screen's chunk. The panel
 * adds them from `screen-text-parts.json`, which the build writes from those same modules (vite.config.ts);
 * tests and guards use `SCREEN_TRANSLATION_TABLE` (src/tests/helpers/allScreenTranslations.ts), which joins them directly.
 */
const reportsAt = MAIN_SCREEN_TRANSLATIONS.findIndex(bundle => bundle.screenId === 'reconciliation') + 1;
export const BASE_SCREEN_TRANSLATION_TABLE: readonly ScreenTranslationBundle[] = [
  ...MAIN_SCREEN_TRANSLATIONS.slice(0, reportsAt),
  REPORTS_TRANSLATION_BUNDLE,
  ...MAIN_SCREEN_TRANSLATIONS.slice(reportsAt),
];

/** The rows of the per-screen modules, by bundle. */
export interface ScreenTextPartRows {
  screenId: TranslatedScreenId;
  strings: readonly ScreenStringEntry[];
}

/** Each part's rows appended to its screen's bundle, after the bundle's own, so there is still one table per screen. */
export function withScreenTextParts(
  bundles: readonly ScreenTranslationBundle[],
  parts: readonly ScreenTextPartRows[],
): ScreenTranslationBundle[] {
  return bundles.map(bundle => {
    const extra = parts.filter(part => part.screenId === bundle.screenId).flatMap(part => part.strings);
    return extra.length ? { ...bundle, strings: [...bundle.strings, ...extra] } : bundle;
  });
}

export interface ScreenTextPartsFile {
  version: 1;
  parts: ScreenTextPartRows[];
}

const isRow = (row: unknown): row is ScreenStringEntry => {
  const r = row as Partial<ScreenStringEntry> | null;
  return !!r && typeof r.key === 'string' && typeof r.en === 'string' && typeof r.he === 'string';
};

export function isScreenTextPartsFile(value: unknown): value is ScreenTextPartsFile {
  const file = value as Partial<ScreenTextPartsFile> | null;
  const known = new Set<string>(BASE_SCREEN_TRANSLATION_TABLE.map(bundle => bundle.screenId));
  return !!file && file.version === 1 && Array.isArray(file.parts)
    && file.parts.every(part => !!part && known.has(part.screenId) && Array.isArray(part.strings) && part.strings.every(isRow));
}

/** A static file beside the app (a few tens of KB); 15 s covers a slow phone, and the panel keeps the base tables if it fails. */
const PARTS_TIMEOUT_MS = 15_000;

export async function fetchScreenTextParts(): Promise<ScreenTextPartRows[]> {
  const response = await fetchWithTimeout('/screen-text-parts.json', { cache: 'no-store' }, PARTS_TIMEOUT_MS);
  if (!response.ok) throw new Error(`screen-text-parts.json: ${response.status}`);
  const body: unknown = await response.json();
  if (!isScreenTextPartsFile(body)) throw new Error('screen-text-parts.json: unexpected shape');
  return body.parts;
}
