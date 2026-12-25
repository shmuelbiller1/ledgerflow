import { changedAfterOpenedError, samePostingValue } from './documentChangedMeanwhile';

type Entry = { id: string };

/**
 * An entry as it is stored: every field of its type has to be named here, those without a value are left out. A field that is
 * added to the type and forgotten in the save then no longer compiles (a price list lost its currency that way).
 */
export function wholeEntry<T extends object>(fields: { [K in keyof Required<T>]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/**
 * A settings list (price lists, sales reps, split rules, labels) is saved whole. Two people who each add one entry would then
 * lose the first one. `opened` is the list as the screen showed it: what this save did not touch stays as it is saved now, what
 * it added, changed or removed is done, and only the same entry changed by both is refused.
 * A caller that sends no `opened` replaces the list, as before.
 */
export function mergeSavedList<T extends object>(opened: unknown, now: unknown, sent: T[]): T[] {
  if (!Array.isArray(opened) || !Array.isArray(now)) return sent;
  const byId = (list: unknown[]) => new Map(list.filter((e): e is Entry => typeof (e as Entry | null)?.id === 'string').map(e => [e.id, e]));
  const was = byId(opened), is = byId(now), kept = byId(sent);
  const same = (a: unknown, b: unknown) => samePostingValue(a, b);
  const merged = sent.flatMap(entry => {
    const id = (entry as Partial<Entry>).id;
    const before = id ? was.get(id) : undefined, saved = id ? is.get(id) : undefined;
    if (!before && !saved) return [entry]; // new
    if (before && same(before, entry)) return saved ? [saved as unknown as T] : []; // not touched here: as it is now, or gone
    if (saved && (same(saved, before) || same(saved, entry))) return [entry];
    throw changedAfterOpenedError(); // changed here, and changed or removed by somebody else
  });
  for (const [id, saved] of is) {
    if (kept.has(id)) continue;
    const before = was.get(id);
    if (!before) merged.push(saved as unknown as T); // somebody added it meanwhile
    else if (!same(before, saved)) throw changedAfterOpenedError(); // removed here, changed by somebody else
  }
  return merged;
}
