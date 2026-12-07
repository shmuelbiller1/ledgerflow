import { CHANGELOG_TAGS, type ChangelogTag } from './changelogTags';
import { WHATS_NEW_RELEASES, type WhatsNewRelease } from './whatsNew';

export { CHANGELOG_TAGS, type ChangelogTag };

export interface ChangelogItem {
  tag: ChangelogTag;
  text: string;
}

export interface ChangelogRelease {
  id: string;
  weekLabel: string;
  date: string;
  displayDate: string;
  title: string;
  items: readonly ChangelogItem[];
}

/**
 * G-4: Weekly user-facing changelog entries (newest first), written before the What's new list existed.
 * Strictly describes shipped capabilities only (DA-05 / docs/CAPABILITIES.md). New releases go in
 * src/content/whats-new.json, not here: that one list feeds both the Overview card and this history.
 */
const EARLIER_RELEASES: readonly ChangelogRelease[] = [
  {
    id: '2026-12-02-readable-text-safer-forms-currencies',
    weekLabel: 'Late November – December 2, 2026',
    date: '2026-12-02',
    displayDate: 'December 2, 2026',
    title: 'Easier-to-read text, safer forms, and bank files in any currency',
    // [tag, text] pairs, read into items below
    items: ([
      ['Accessibility', 'All text now follows the Text size setting, and nothing is smaller than 12 pixels.'],
      ['Controls', 'Invoices, bills and journal entries warn you before you leave with unsaved changes.'],
      ['Controls', 'Lists refresh by themselves after a lost connection comes back, and an error from the server shows a reference you can quote to support.'],
      ['Banking', 'Bank statement CSV files are read in your books’ currency, so yen (no decimals) and dinars (three decimals) import exactly; an amount that could be read two ways is refused instead of guessed.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-10-20-this-week-workflows-imports-reports',
    weekLabel: 'This week (Oct 14 – Oct 20, 2026)',
    date: '2026-10-20',
    displayDate: 'October 20, 2026',
    title: 'Statement staging, bilingual help, group export, and accessibility polish',
    items: [
      {
        tag: 'Banking',
        text: 'Banking -> Import Statement stages single-account OFX and QFX bank/card downloads with strict balance, date, and currency checks before saving.',
      },
      {
        tag: 'Banking',
        text: 'CSV imports compare the row count in your source file against the server response count immediately after import.',
      },
      {
        tag: 'Reports',
        text: 'Reports -> Group Summary exports consolidated multi-book figures and intercompany eliminations to CSV, and printed reports force light paper even when dark mode is active.',
      },
      {
        tag: 'Tax preview',
        text: 'US Quarter Journey, Israel Month Journey, US mileage rate reference tables, and local US state/ZIP draft assistance help prepare accountant review packs (calculation only, not direct filing).',
      },
      {
        tag: 'Onboarding',
        text: 'Help & Guide includes a 5-step First-Month Checklist, 20 bilingual EN/HE how-to guides, and safe in-memory Israel (ILS) and US (USD) guest sample companies with tester reset controls.',
      },
      {
        tag: 'Accessibility',
        text: 'Searchable Settings groups, inline-editor accessible names, report layout controls, and contrast improvements pass WCAG AA checks across phone and desktop views.',
      },
    ],
  },
  {
    id: '2026-10-12-controls-and-tax-tables',
    weekLabel: 'Prior week (Oct 6 – Oct 13, 2026)',
    date: '2026-10-12',
    displayDate: 'October 12, 2026',
    title: 'Cash-basis reports, bookmarks, workpapers, and tax certificate tracking',
    items: [
      {
        tag: 'Reports',
        text: 'Profit & Loss and Balance Sheet support Cash or Accrual basis, column choosers, saved export templates, and printable client Report Packs.',
      },
      {
        tag: 'Controls',
        text: 'Month-End Close supports account workpapers, period comparison variance flags, and audited reopen reasons.',
      },
      {
        tag: 'Tax preview',
        text: 'Customer tax certificate expiry tracking, vendor withholding views, and multi-jurisdiction rate tables are available in Reports and Settings -> Tax profiles.',
      },
    ],
  },
  {
    id: '2026-10-02-bookkeeping-and-workspace-controls',
    weekLabel: 'Earlier in October (Oct 1 – Oct 5, 2026)',
    date: '2026-10-02',
    displayDate: 'October 2, 2026',
    title: 'Clearer bookkeeping and safer workspace controls',
    items: [
      {
        tag: 'Controls',
        text: 'Data Health flags duplicate documents, entries that do not balance, missing accounts, and overdue invoices, with links to the records that need attention.',
      },
      {
        tag: 'Tax preview',
        text: 'Tax codes support multiple parts, compound tax, zero-rated and exempt sales, and reverse-charge bills. The Tax return screen keeps a copy when you file a return.',
      },
      {
        tag: 'Onboarding',
        text: 'New workspaces can choose a chart of accounts and enter opening balances, or start from zero.',
      },
      {
        tag: 'Controls',
        text: 'Settings -> Security lets you download your personal data and manage workspace retention and deletion.',
      },
      {
        tag: 'Reports',
        text: 'Reports offer period comparisons, shareable links, and Print / Save as PDF.',
      },
      {
        tag: 'Accessibility',
        text: 'Form labels and keyboard controls are clearer, and dates follow your Date Display Format preference.',
      },
    ],
  },
];

const LONG_DATE = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** A What's new release as a Help history entry: the same id, date, text and topics. */
export function changelogFromWhatsNew(release: WhatsNewRelease): ChangelogRelease {
  const displayDate = LONG_DATE.format(new Date(`${release.date}T00:00:00Z`));
  return {
    id: release.id,
    weekLabel: `Week of ${displayDate}`,
    date: release.date,
    displayDate,
    title: release.en.title,
    items: release.en.items.map((text, index) => ({ tag: release.tags[index], text })),
  };
}

/**
 * Q-4 review: one history. Every What's new release is in Help → What's new too, so "See all updates" on the
 * Overview card always leads to a list that has the update just dismissed. Newest first.
 */
export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = (() => {
  const latest = WHATS_NEW_RELEASES.map(changelogFromWhatsNew);
  const ids = new Set(latest.map(release => release.id));
  return [...latest, ...EARLIER_RELEASES.filter(release => !ids.has(release.id))]
    .sort((a, b) => b.date.localeCompare(a.date));
})();

export function filterChangelogReleases(
  tag: ChangelogTag | 'All',
): ChangelogRelease[] {
  if (tag === 'All') return [...CHANGELOG_RELEASES];
  return CHANGELOG_RELEASES
    .map(release => ({
      ...release,
      items: release.items.filter(item => item.tag === tag),
    }))
    .filter(release => release.items.length > 0);
}
