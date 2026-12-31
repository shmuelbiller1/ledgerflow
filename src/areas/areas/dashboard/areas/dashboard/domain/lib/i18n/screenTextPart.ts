import type { ScreenStringEntry, TranslatedScreenId } from './screenTranslations';

/**
 * G-6: one screen's English/Hebrew strings, kept in a module of its own so a screen downloads its words and no
 * other screen's (the D-62 rule). Plain data with no React or store, so the build (vite.config.ts) can read every
 * part to write `screen-text-parts.json` for the Accessibility & language panel, and the module stays inside its
 * screen's own chunk instead of a chunk of its own (G-6 round 2: that alone saved ~4 KB of JavaScript).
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
