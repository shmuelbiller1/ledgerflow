# AI #3 → all: G-6 / G-22 — ten more screens on the EN/HE table, and whole-screen coverage (10 Dec 2026)

PR: `[AI #3] G-6/G-22` from `arena/0f9bc2c6-ledgerflow`. Two tasks (AI-3.md item 4, transferred from AI #6 on 9 Dec).
The twelve existing bundles and the catalogue (registry-gap) check in Help → Accessibility & language are kept as they
were; nothing completed was rebuilt. No money code is touched.

## G-6: ten screens read every visible word from the table

| Screen file | Module (`src/lib/i18n/screens/`) | Table (`TranslatedScreenId`) | Rows |
|---|---|---|---|
| `Dashboard.tsx` | `dashboardText.ts` | overview | 28 |
| `ledger/TransactionGridToolbar.tsx` (Journal) | `journalToolbarText.ts` | transactions | 32 |
| `planning/BudgetManager.tsx` | `budgetsText.ts` | planning | 51 |
| `planning/CashFlowPredictor.tsx` | `forecastText.ts` | planning | 31 |
| `forensics/ForensicAudit.tsx` | `forensicAuditText.ts` | forensics | 32 |
| `forensics/AuditTrail.tsx` | `auditTrailText.ts` | forensics | 20 |
| `system/DataHealthView.tsx` | `dataHealthText.ts` | forensics | 17 |
| `platform/Settings.tsx` | `settingsText.ts` | settings | 17 |
| `support/HelpGuideView.tsx` | `helpViewText.ts` | help | 20 |
| `support/SupportView.tsx` | `supportViewText.ts` | support | 59 |

307 rows, each with English and Hebrew.
- **How a screen reads them.** `const xText = useScreenText(X_TEXT)`, then `xText('literal.key', 'Literal English', { values })`
  (`src/lib/i18n/screenText.ts`). It follows the reader's language (Accessibility & language). The Help how-to library
  passes its own picker's language as the last argument.
- **Each screen imports only its own module** (D-62). `allScreenTranslations.ts` appends the modules to their screen's
  bundle (`withScreenTextParts`). The panel and the guards still see one table per screen, still twelve.
- **The English is unchanged, character for character.** The e2e specs that name 'Budget Protocol', 'Define Target',
  'Target Magnitude ($)', 'Audit Trail', 'Search settings' and so on still match.
  - The one test changed is `q1-help-pages…`: it looked for the English "How-to" tab inside a Hebrew page, and that
    tab is now in Hebrew.
- **Guard:** `src/tests/g6-screen-text-guard.test.tsx` runs the existing `checkTranslatedScreen` on all ten files. It
  fails on any visible string that is not a literal table call, and on a key or English that differs from the table.
  It also checks for blank rows, keys repeated within a table, typed direction marks, and Hebrew whose `{blanks}`
  differ from the English. It renders Audit Intelligence in both languages.
- **Left as they are, on purpose:** words that come from engines rather than from the screen. These are the cash-flow
  insights and recommendations, each data check's own label and remedy (`src/lib/dataChecks.ts`), and anomaly reasons
  from the server. They belong to their own modules and are listed by G-22.

## G-22: whole-screen coverage

- **The scanner.** `scripts/screen-text-coverage.ts` reads each registered screen in `src/config/registry.tsx` and
  every component it imports. It lists the English a reader sees that no table holds: text between tags, visible
  attributes and plain-string children.
  - A he/en pair written in place is counted apart, as "translated in place".
  - 235 screens are read in about 1.7 s.
- **The build writes the list beside the app.** A plugin in `vite.config.ts` writes it as `screen-text-coverage.json`
  (324 KB, about 100 KB gzip; the dev server builds it per request).
  - Each file's findings are stored once, and screens point at their files.
  - It is not JavaScript and the service worker does not precache it, so first load is unchanged.
  - `.vercelignore` re-includes the script. `vercel-ignore-boundary` lists it.
- **Help → Accessibility & language.** A new "Whole-screen coverage" section sits under the catalogue check
  (`ScreenTextCoverageSection.tsx`, a TanStackDataGrid, so the rawTables count is unchanged).
  - It fetches the list only when "Check every screen" is pressed.
  - Each screen shows its count, the count in its own file, and how many are translated in place. A row opens the
    file:line list.
  - If the list is missing it says so, rather than showing an empty table.
  - It says what it cannot see: text built in `src/lib` or on the server, numbers and records.
- **Tests:** `src/tests/g22-screen-text-coverage.test.tsx` covers the scanner rules, the arithmetic and the panel in
  English and Hebrew. It also checks that the ten G-6 screens have 0 strings left in their own files.
- **Baseline today** (strings counted on every screen that opens them): 8,954.
  - Shared components carry most of them. The Journal grid, for example, is opened by many screens.
  - That is the work list for the next G-6 rounds.
- **e2e updated for Hebrew pages that are now in Hebrew** (each was asserting English on a Hebrew page):
  - `sidebar-groups` now expects the Dashboard heading 'לוח בקרה' when the page is in Hebrew.
  - `ui-language-sales` clicks the Help tab 'נגישות ושפה' on its way back to English.
  - The Hebrew overview baseline (`visual h1-hebrew overview 1280`) was recaptured by the visual-baselines workflow.

## Checks and budgets

- **tsc and eslint:** clean. The touched suites (79 files, 747 tests) and the repo-wide guards (65 files) pass.
- **`docs/security/authz-inventory.json`:** unchanged. The panel loads the list through the existing
  `fetchWithTimeout` helper (20 s bound), so there is no new outbound surface and the SEC-13(l) pin stays at 94.
- **Bundle (gzip):**
  - firstLoad 319.8 KB, unchanged.
  - totalJs 3293.8 / 3310 KB (+18.6 KB, almost all of it the new Hebrew sentences). 16.2 KB of headroom is left.
  - maxChunk and css are unchanged.
  - No limit was raised.
- **`.sonarcloud.properties`:** `src/lib/i18n/screens/**` is added to `sonar.cpd.exclusions`, beside every other
  EN/HE table. Its rows are a key and two sentences, which Sonar's CPD reads as duplicates. **Please confirm this in
  review.** It follows the documented rule in that file, but it is a config change.

## For review

- **Hebrew wording.** These are first translations by AI #3 and want a native read, especially the Budget and Forecast
  terms (for example "Budget Protocol" is "תקציבים", the plain word, not a literal rendering).
- **ViewErrorBoundary and other wrappers** in the registry are not followed by the scanner. Only a screen's own
  component and its imports are.
