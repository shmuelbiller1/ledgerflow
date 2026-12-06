/**
 * Q-4: the in-app "What's new" panel. The dated list lives in `src/content/whats-new.json` (English and Hebrew,
 * newest first); the panel shows the newest release once to each person and remembers, per person on this
 * device, that they dismissed it. A newer release is shown again.
 */
import list from '../content/whats-new.json';

export interface WhatsNewCopy { title: string; items: readonly string[] }
export interface WhatsNewRelease { id: string; date: string; en: WhatsNewCopy; he: WhatsNewCopy }

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEBREW = /[\u0590-\u05FF]/;

/** What is wrong with a list, in plain words; an empty array means it can be shown. */
export function whatsNewProblems(releases: ReadonlyArray<Partial<WhatsNewRelease>>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  let previous = '';
  for (const [index, release] of releases.entries()) {
    const where = release?.id || `release ${index + 1}`;
    if (!release?.id) problems.push(`${where}: no id`);
    else if (ids.has(release.id)) problems.push(`${where}: the id is used twice`);
    else ids.add(release.id);
    if (!release?.date || !ISO_DAY.test(release.date)) problems.push(`${where}: the date is not YYYY-MM-DD`);
    else {
      if (previous && release.date > previous) problems.push(`${where}: newer than the release above it (newest first)`);
      previous = release.date;
    }
    for (const language of ['en', 'he'] as const) {
      const copy = release?.[language];
      if (!copy?.title?.trim()) problems.push(`${where}: no ${language} title`);
      if (!Array.isArray(copy?.items) || copy.items.length === 0) problems.push(`${where}: no ${language} items`);
      else if (copy.items.some(item => typeof item !== 'string' || !item.trim())) problems.push(`${where}: an empty ${language} item`);
    }
    const en = release?.en?.items?.length ?? 0;
    const he = release?.he?.items?.length ?? 0;
    if (en !== he) problems.push(`${where}: ${en} English items but ${he} Hebrew`);
    const hebrew = [release?.he?.title || '', ...(release?.he?.items || [])];
    if (hebrew.some(text => text && !HEBREW.test(text))) problems.push(`${where}: a Hebrew line has no Hebrew (missing translation)`);
  }
  return problems;
}

export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = (list as { releases: WhatsNewRelease[] }).releases;

/** The newest release, or undefined when the list is empty or not valid (the panel then stays hidden). */
export function latestWhatsNew(releases: readonly WhatsNewRelease[] = WHATS_NEW_RELEASES): WhatsNewRelease | undefined {
  if (releases.length === 0 || whatsNewProblems(releases).length > 0) return undefined;
  return releases[0];
}

/** One key per person: two people sharing a browser each see the panel once. */
export const whatsNewStorageKey = (uid: string) => `ledgerflow.whatsNew.seen.${uid}`;

export function whatsNewSeen(uid: string, storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): string | null {
  try { return storage?.getItem(whatsNewStorageKey(uid)) ?? null; } catch { return null; }
}

export function markWhatsNewSeen(uid: string, releaseId: string, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(whatsNewStorageKey(uid), releaseId); } catch { /* private mode: shown again next time, nothing lost */ }
}

/** The release to show this person now, if any: the newest one, unless they already dismissed it. */
export function whatsNewFor(uid: string | null | undefined, seen: string | null, releases: readonly WhatsNewRelease[] = WHATS_NEW_RELEASES): WhatsNewRelease | undefined {
  if (!uid) return undefined;
  const latest = latestWhatsNew(releases);
  return latest && latest.id !== seen ? latest : undefined;
}
