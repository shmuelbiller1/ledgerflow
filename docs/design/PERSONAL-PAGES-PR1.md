# Personal pages, pull request 1: one form for recipes (PLAN part 23, step 5)

Design for review before the rest is built.

## What exists and what this joins

- My pages (`src/lib/ownPages.ts`, `src/components/reporting/OwnPagesView.tsx`): one saved page with up to 8 report parts, each with a period, a comparison and labels. It is kept in the browser under `ledgerflow:own-pages:v1:`; the new form lives under its own key `ledgerflow:own-pages:v2:` and the old key is read and left untouched. Both keys are copied to the person's profile by `layoutPreferences.ts` (saved work, kept by a layout reset).
- Dashboard layouts (`dashboardOverview.ts`), saved list views and filters (`listSavedFilters.ts`, `useSavedViewsStore.ts`), list columns, bookmarks, extra fields, labels and the report registry stay where they are for now. The new recipe is the single form they will be read into; this pull request does not move their screens.
- The report registry contract (`ReportContract` in `src/server/reports/registry/types.ts`) already says for every report what dates it takes, whether it takes labels and whether it can be compared. The capability table for pages is held to that contract by a test.

## The form

New code lives in `src/areas/reports/domain/personalPages/recipe.ts` (pure rules, browser and server safe). `src/lib/ownPages.ts` re-exports it until the Reports move.

A page is a checked recipe with a schema version:

- fixed ids: every page and every brick has a stable id; renaming the page keeps its id;
- bricks: known brick kinds only (today `report`); a report brick names the report, period, comparison and label filter it asks for;
- named choices: ids a brick may listen to (`listensTo`), and the bricks or choices a brick depends on (`dependsOn`); unknown names and circles are refused;
- layers: `standard`, `starter`, `company`, `person`; only differences are saved, and the stored form records its layer;
- limits: name 60, bricks 8, 20 pages, label filter 300, stored page 20,000 characters, depth of dependencies 8;
- no HTML, code or SQL: every field is a closed string from a known set, a date in `YYYY-MM-DD`, or a parsed label filter. Unknown keys are refused, never kept.

## Old pages and newer pages

- A page saved in the old form (version 1) is read into the new form on open with the same figures, order and link. It is not rewritten until the person changes it.
- A page written by a newer version (version above the one this program knows) opens for reading only: it shows its name and a notice, is never emptied, and saving another page keeps it byte for byte.
- A recipe is checked when it is saved and again when it is opened.

## Report capability

Every report in a page says what it can do. A request a report cannot honour (labels on `budget-vs-actual`, a comparison on `ar-aging-summary`, an unknown report, a moving period on a report that takes one date) is kept as a brick marked "not possible here" with the reason. It is never dropped in silence and never shows more than was asked for.

## Outside link

`?report=my-pages&books=…&page=NAME&part=REPORT~PERIOD~COMPARE~LABELS#reports` (at most 8 parts) is read into the same recipe. The connection for outside apps and its sign-in do not change.

## Screens this pull request touches

Only the My pages screen files: `src/components/reporting/OwnPagesView.tsx`, `src/components/reporting/ownPages/*`, `src/hooks/useOwnPages.ts` and `src/lib/ownPages.ts` (thin re-export). No open pull request (#1978, #1984, #1989, #1991, #1993, #1995, #1997, #1998, #1999, #2001, #2002 and the rest of the open list on 27 Dec) changes these files. No normal screen changes.

## Tests

- old saved pages and old links open unchanged, with equal figures;
- save-time and open-time checks, limits, unknown keys, no code/HTML/SQL, dependency circles;
- newer-version pages open read-only and survive a save of another page;
- report capability matches the server contract: 21 reports, 13 with labels, 7 comparable; an impossible request says why;
- report figures equal the official reports in USD, JPY and KWD (existing own-pages view tests plus the registry tests);
- a deleted label and fewer rights show nothing extra (the server refuses; the page shows the refusal).
