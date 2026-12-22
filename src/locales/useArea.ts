import { useEffect, useSyncExternalStore } from 'react';
import { useUIStore } from '../stores/useUIStore';
import type { Area } from './area';
import { loadAreaText } from './load';
import { adoptLanguage, subscribeText, textVersion } from './table';

/**
 * The text of one area, in the language the app is showing (I18N-1).
 *
 * ```tsx
 * const t = useArea(purchases);
 * return <h2>{t('billApproval.heading')}</h2>;
 * ```
 *
 * English is in the page already, so the first paint is complete. Another language is one small file
 * per area, downloaded when the screen mounts; when it arrives the screen re-draws once, in that
 * language. Moving between screens of the same area costs nothing after the first one.
 */
export function useArea<Ids extends string>(area: Area<Ids>): Area<Ids>['t'] {
  const language = useUIStore(state => state.language);
  // Adopt the language being drawn during this render: a screen must not show a column the store has
  // already left. Quiet on purpose — the store change is what re-drew this screen.
  adoptLanguage(language);
  // Re-draw when a language file arrives (or anything else changes the table).
  useSyncExternalStore(subscribeText, textVersion, textVersion);
  useEffect(() => {
    void loadAreaText(language, area.name);
  }, [language, area.name]);
  return area.t;
}
