/**
 * Q-4: the in-app "What's new" panel. The dated list lives in `src/content/whats-new.json` (English and Hebrew,
 * newest first); the panel shows the newest release once to each person and remembers, per person on this
 * device, that they dismissed it. A newer release is shown again.
 */
import list from '../content/whats-new.json';
import { CHANGELOG_TAGS, type ChangelogTag } from './changelogTags';
import { appHelpWords } from '../locales/areas/app-help';
import { LANGUAGES, type Language } from '../locales/config';

export interface WhatsNewCopy { title: string; items: readonly string[] }
type WhatsNewCopies = { en: WhatsNewCopy; he: WhatsNewCopy } & Partial<Record<Language, WhatsNewCopy>>;
/** `tags` names the Help topic of each item, in item order, so the release files under Help's topic filter too */
export interface WhatsNewRelease { id: string; date: string; tags: readonly ChangelogTag[]; en: WhatsNewCopy; he: WhatsNewCopy; [language: string]: unknown }

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEBREW = /[\u0590-\u05FF]/;
const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', he: 'Hebrew', es: 'Spanish' };

/** A real calendar day: 2026-02-30 has the right shape but is not a date (JavaScript would read it as March 2). */
function isCalendarDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

/** What is wrong with a list, in plain words; an empty array means it can be shown. */
export function whatsNewProblems(releases: ReadonlyArray<Partial<WhatsNewRelease>>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  let previous = '';
  for (const [index, release] of releases.entries()) {
    const where = release?.id || appHelpWords.t('whatsNew.release', { index: index + 1 });
    if (!release?.id) problems.push(`${where}: no id`);
    else if (ids.has(release.id)) problems.push(`${where}: the id is used twice`);
    else ids.add(release.id);
    if (!release?.date || !ISO_DAY.test(release.date)) problems.push(`${where}: the date is not YYYY-MM-DD`);
    else if (!isCalendarDay(release.date)) problems.push(`${where}: ${release.date} is not a real date`);
    else {
      if (previous && release.date > previous) problems.push(`${where}: newer than the release above it (newest first)`);
      previous = release.date;
    }
    for (const language of LANGUAGES) {
      const copy = (release as Partial<WhatsNewCopies> | undefined)?.[language] as WhatsNewCopy | undefined;
      if (!copy?.title?.trim()) problems.push(`${where}: no ${language} title`);
      if (!Array.isArray(copy?.items) || copy.items.length === 0) problems.push(`${where}: no ${language} items`);
      else if (copy.items.some(item => typeof item !== 'string' || !item.trim())) problems.push(`${where}: an empty ${language} item`);
    }
    const en = release?.en?.items?.length ?? 0;
    for (const language of LANGUAGES) {
      if (language === 'en') continue;
      const copy = (release as Partial<WhatsNewCopies> | undefined)?.[language] as WhatsNewCopy | undefined;
      if (!copy) continue;
      const count = copy.items?.length ?? 0;
      if (count !== en) problems.push(`${where}: ${en} English items but ${count} ${LANGUAGE_NAMES[language]}`);
    }
    const tags = release?.tags;
    if (!Array.isArray(tags) || tags.length !== en) problems.push(`${where}: needs one Help topic (tags) per item`);
    else if (tags.some(tag => !CHANGELOG_TAGS.includes(tag))) problems.push(`${where}: a tag is not one of ${CHANGELOG_TAGS.join(', ')}`);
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

/**
 * Reading `localStorage` itself can throw (storage blocked by the browser, a sandboxed frame), not only its
 * methods, so the lookup happens inside the try: the card then just shows, and the Overview never breaks.
 */
function browserStorage(): Storage | undefined {
  return globalThis.localStorage;
}

export function whatsNewSeen(uid: string, storage?: Pick<Storage, 'getItem'>): string | null {
  try { return (storage ?? browserStorage())?.getItem(whatsNewStorageKey(uid)) ?? null; } catch { return null; }
}

export function markWhatsNewSeen(uid: string, releaseId: string, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? browserStorage())?.setItem(whatsNewStorageKey(uid), releaseId); } catch { /* private mode: shown again next time, nothing lost */ }
}

/**
 * "See all updates" on the card asks Help to open its What's new history (a collapsed section) on arrival.
 * Help takes the request once, when it mounts.
 */
let openHistoryRequested = false;
export function requestWhatsNewHistory(): void { openHistoryRequested = true; }
export function takeWhatsNewHistoryRequest(): boolean {
  const requested = openHistoryRequested;
  openHistoryRequested = false;
  return requested;
}

/** The release to show this person now, if any: the newest one, unless they already dismissed it. */
export function whatsNewFor(uid: string | null | undefined, seen: string | null, releases: readonly WhatsNewRelease[] = WHATS_NEW_RELEASES): WhatsNewRelease | undefined {
  if (!uid) return undefined;
  const latest = latestWhatsNew(releases);
  return latest && latest.id !== seen ? latest : undefined;
}
