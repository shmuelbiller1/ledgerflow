import { groupedScreenHelp } from './screenHelpRows';

/**
 * A-201: the Hebrew half of screen help.
 *
 * I18N-2: the sentences themselves are rows of `src/locales/{en,he}/screen-help.json` now; this file
 * keeps the map `withScreenHelp()` reads, built from the Hebrew column (`screenHelpRows.ts`).
 *
 * `SCREEN_HELP` (screenHelp.ts) holds the English sentence(s) a screen's `? Help` dialog shows,
 * and `withScreenHelp()` copies the matching entry onto the registry row. A report with no entry
 * here would fall back to the generic Reports help, which describes the reports page and not the
 * report in front of the reader — so `screen-help.test.tsx` requires a Hebrew entry of two to
 * four sentences for every row of `REPORT_TABS_REGISTRY`, and that it actually contains Hebrew.
 *
 * Rules for these sentences (docs/DEVELOPER_WORKFLOWS.md):
 * - say only what the code does: what the report reads, what it leaves out, and what it does not prove;
 * - never claim filing, posting, verification or an authority's approval;
 * - plain Hebrew, the same facts as the English entry, not a word-for-word calque.
 *
 * A-149: the `main` and `settings` groups below carry the screens AI #3 added outside Reports,
 * under the same rules; `screen-help.test.tsx` pins them.
 */
export const SCREEN_HELP_HE: Record<string, Record<string, string>> = groupedScreenHelp('he');
