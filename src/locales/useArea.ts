import { useEffect, useSyncExternalStore } from 'react';
import { useUIStore } from '../stores/useUIStore';
import type { Area } from './area';
import type { Language } from './config';
import { loadAreaText, loadDefinedAreas } from './load';
import { adoptLanguage, subscribeText, textVersion } from './table';

interface Reader { language: Language; version: number; t: Area['t'] }
const readers = new WeakMap<object, Reader>();

/** The area's `t`, as a new function each time the words it reads could have changed: a memo that lists it re-runs. */
function currentReader<Ids extends string>(area: Area<Ids>, language: Language, version: number): Area<Ids>['t'] {
  const kept = readers.get(area);
  if (kept && kept.language === language && kept.version === version) return kept.t as Area<Ids>['t'];
  const t: Area<Ids>['t'] = (id, values, other) => area.t(id, values, other);
  readers.set(area, { language, version, t: t as Area['t'] });
  return t;
}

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
 *
 * What it returns changes when the language or the text does, so a list of columns built in `useMemo` that names it
 * (`[rows, t]`) is built again in the new language. A component that shows words from a helper or a label list calls
 * `useArea(area)` for its re-draw alone.
 */
export function useArea<Ids extends string>(area: Area<Ids>): Area<Ids>['t'] {
  return useAreaWhen(true, area);
}

/** Same as useArea, but the non-English language file is fetched only while `active` is true. */
export function useAreaWhen<Ids extends string>(active: boolean, area: Area<Ids>): Area<Ids>['t'] {
  const language = useUIStore(state => state.language);
  adoptLanguage(language);
  const version = useSyncExternalStore(subscribeText, textVersion, textVersion);
  useEffect(() => {
    if (!active) return;
    void loadAreaText(language, area.name);
    loadDefinedAreas(language);
  }, [active, language, area.name]);
  return currentReader(area, language, version);
}
