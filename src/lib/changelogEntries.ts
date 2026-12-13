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
  // Filled in on 10 Dec 2026 from the commit history (21 Oct – 9 Dec), each item checked against main; 2 Dec is the
  // What's new release of that day (same id) with the items its old duplicate here had. Help shows this history in
  // English only, while src/content/whats-new.json bundles Hebrew for every release and shows it for the newest one
  // alone (the Overview card). Keeping these weeks here, in English, keeps the build under perf/budgets.json's
  // totalJsGzipKb (main measured 3307.7 of 3310 KB on 10 Dec).
  {
    id: '2026-12-09-rule-labels-imported-labels-draft-credit-notes',
    weekLabel: 'Dec 7 – Dec 9, 2026',
    date: '2026-12-09',
    displayDate: 'December 9, 2026',
    title: 'Labels from bank rules and imports, and draft credit notes',
    items: ([
      ['Banking', 'Bank-import rules can set a line\'s project, class and location.'],
      ['Onboarding', 'Classes, locations and tracking categories from QuickBooks and Xero come in as line labels.'],
      ['Controls', 'Create a draft credit note from an invoice in one click, and review it before you issue it.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-12-05-edit-in-place-suggestions',
    weekLabel: 'Dec 3 – Dec 5, 2026',
    date: '2026-12-05',
    displayDate: 'December 5, 2026',
    title: 'Edit right in the list, and fields that remember',
    items: ([
      ['Controls', 'Change details right in the list, without opening a form: a draft invoice\'s date, a bank line\'s note, price lists, split rules, rules, scheduled report recipients and API key names.'],
      ['Controls', 'Fields suggest what you have used before: class, location and tags, an invoice\'s reference and memo, report recipients, custom fields, bin locations and schedule names.'],
      ['Controls', 'A new bill falls due the way the vendor\'s latest bill did.'],
      ['Controls', 'An invoice line for a stock item can carry serial numbers and a lot.'],
      ['Reports', 'The profit and loss and the balance sheet can show the same period across a group of books.'],
      ['Controls', 'Owners are alerted when an API key is created, someone is made an owner, two-step login stops being required, or a large export is downloaded.'],
      ['Accessibility', 'You can speak to Flo instead of typing, in browsers that support voice input.'],
      ['Tax preview', 'A tax screen used past the last date its tax tables cover says the tables need updating.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-12-02-readable-text-safer-forms',
    weekLabel: 'Late November – December 2, 2026',
    date: '2026-12-02',
    displayDate: 'December 2, 2026',
    title: 'Easier-to-read text, safer forms, and bank files in any currency',
    items: ([
      ['Accessibility', 'All text follows the Text size setting, and nothing is smaller than 12 pixels.'],
      ['Controls', 'Invoices, bills and journal entries warn you before you leave with unsaved changes.'],
      ['Controls', 'Lists refresh by themselves after a lost connection comes back, and an error from the server shows a reference you can quote to support.'],
      ['Banking', 'Bank statement CSV files are read in your books’ currency, so yen (no decimals) and dinars (three decimals) import exactly; an amount that could be read two ways is refused instead of guessed.'],
      ['Tax preview', 'EC Sales List and Intrastat reports (read-only).'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-12-01-flo-answers-from-your-books',
    weekLabel: 'Nov 25 – Dec 1, 2026',
    date: '2026-12-01',
    displayDate: 'December 1, 2026',
    title: 'Flo, the assistant, shows where each answer comes from',
    items: ([
      ['Controls', 'The assistant is now called Flo, and each answer is marked as coming from your books or from AI.'],
      ['Controls', 'Flo checks every amount in an answer against your books before showing it.'],
      ['Controls', 'AI answers can be turned off in Settings → AI assistant. Flo then answers from your books only, and nothing is charged.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-11-24-hebrew-reports-sessions',
    weekLabel: 'Nov 18 – Nov 24, 2026',
    date: '2026-11-24',
    displayDate: 'November 24, 2026',
    title: 'Every report in Hebrew, and more control over sign-ins',
    items: ([
      ['Accessibility', 'Every report can be read in Hebrew.'],
      ['Controls', 'See where your account is signed in and sign out a single device. You get a notice when your account signs in from a new network.'],
      ['Controls', 'The access review shows when each person last signed in and whether two-step login covers them.'],
      ['Controls', 'Restoring a workspace backup asks you to confirm first, and browser crash reports are sent only with your consent.'],
      ['Tax preview', 'Israel: produce the uniform file (קובץ אחיד) from your books, and check a PCN874 file on its own validation screen.'],
      ['Banking', 'Unmatched bank lines can be sorted by age, counted from the statement date, not the import date.'],
      ['Reports', 'Report CSV exports write money in each currency\'s own decimals.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-11-17-faster-lists-labels-hebrew',
    weekLabel: 'Nov 11 – Nov 17, 2026',
    date: '2026-11-17',
    displayDate: 'November 17, 2026',
    title: 'Faster lists, label trees, and Hebrew screens',
    items: ([
      ['Reports', 'Payments, the general ledger and the account register open in under a second, and paged lists print every row.'],
      ['Controls', 'The Reverse button on the ledger list posts a reversing entry; it never un-posts the original.'],
      ['Controls', 'Choose a bundle on an invoice and it becomes its parts, each on its own line.'],
      ['Reports', 'Choose the day a scheduled report is sent: a weekday for weekly reports, a day of the month for monthly ones.'],
      ['Controls', 'Labels can have parents and children, such as Region → Property → Unit.'],
      ['Accessibility', 'The Purchases and Bank screens and the most-used reports are in Hebrew, and you can drag the All tools and Insights buttons into your own order.'],
      ['Onboarding', 'Import your chart of accounts, contacts and products from Odoo.'],
      ['Controls', 'The app no longer reloads by itself while you have unsaved work.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-11-10-passkeys-standard-cost',
    weekLabel: 'Nov 4 – Nov 10, 2026',
    date: '2026-11-10',
    displayDate: 'November 10, 2026',
    title: 'Passkeys, standard cost, and screens that fit',
    items: ([
      ['Controls', 'Sign in with a passkey (your fingerprint, face or device PIN) instead of a password.'],
      ['Reports', 'Give a stock item a standard cost, and see how far its actual cost is from it in the Standard cost variance report.'],
      ['Accessibility', 'The reconciliation screen fits on a desktop and a phone, the Overview guide is compact, and the backup reminder and demo notice share one slim line.'],
      ['Controls', 'Rules give the same result whatever order they are listed in.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-11-03-amounts-payments-contacts',
    weekLabel: 'Oct 28 – Nov 3, 2026',
    date: '2026-11-03',
    displayDate: 'November 3, 2026',
    title: 'Safer amounts, payment defaults, and linked contacts',
    items: ([
      ['Controls', 'Amounts typed with a decimal comma (12,50) are read as 12.50, (100) is read as minus 100, and text that is not an amount is refused instead of being saved as zero.'],
      ['Banking', 'Connected banks sync by themselves when Plaid says new transactions are ready.'],
      ['Controls', 'Set a default account for each payment method, so receiving a payment picks it for you.'],
      ['Controls', 'Link a customer and a vendor that are the same business, and see what you owe each other side by side.'],
      ['Controls', 'Group customers with default payment terms, and keep your own list of payment types.'],
      ['Tax preview', 'Choose how tax is rounded: half up, half to even, or down.'],
      ['Reports', 'In large books, reports such as Sales by item, Expense by category, Profitability and Sales trends take their figures from the server, so nothing is left out when the screen has not loaded every record.'],
    ] as const).map(([tag, text]): ChangelogItem => ({ tag, text })),
  },
  {
    id: '2026-10-27-currencies-credit-limits-imports',
    weekLabel: 'Oct 21 – Oct 27, 2026',
    date: '2026-10-27',
    displayDate: 'October 27, 2026',
    title: 'Yen and dinars, credit limits, and moving your books in',
    items: ([
      ['Controls', 'Amounts in currencies without decimals (yen) or with three (dinars) are typed, converted and shown in their own decimals.'],
      ['Controls', 'An invoice that would take a customer over their credit limit is stopped with the reason. Someone allowed to can issue it anyway, with a written reason.'],
      ['Banking', 'Bank rules run on the server and suggest how to book imported lines. Nothing is posted until you accept it.'],
      ['Onboarding', 'Bring in your open invoices and bills when you switch over: preview the CSV file, then confirm.'],
      ['Onboarding', 'Import lists from Xero, Wave, Zoho Books and Sage 50, and export lists in QuickBooks IIF format.'],
      ['Reports', 'Print the profit and loss, balance sheet and trial balance on A4 or US Letter paper.'],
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
