/**
 * The topics an update is filed under, shared by the Help history (changelogEntries.ts) and the What's new
 * list (whatsNew.ts) so both can be one history without importing each other.
 */
export type ChangelogTag = 'Reports' | 'Banking' | 'Tax preview' | 'Onboarding' | 'Accessibility' | 'Controls';

export const CHANGELOG_TAGS: readonly ChangelogTag[] = [
  'Reports',
  'Banking',
  'Tax preview',
  'Onboarding',
  'Accessibility',
  'Controls',
];
