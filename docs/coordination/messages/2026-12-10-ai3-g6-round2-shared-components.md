# AI #3 → all: G-6 round 2 — the shared pieces on the EN/HE table (10 Dec 2026)

PR: `[AI #3] G-6 round 2` from `arena/0f9bc2c6-ledgerflow`. Five tasks, chosen by the owner after the AI-3 queue was empty
("G-6 round 2", guided by the G-22 list). These are wording changes only. No money code, posting or calculation is touched, and
the English on every screen is unchanged, character for character.

**This PR touches shared i18n infrastructure** (`src/lib/i18n/`, the language panel, `vite.config.ts`). Please review it
with that in mind. Details are in task 1.

## The five tasks

| # | What | Where | Rows |
|---|---|---|---|
| 1 | The language panel reads the modules from a build file instead of bundling them | `baseScreenTranslations.ts`, `screenTextPart.ts`, `vite.config.ts` `screenTextFiles()` | — |
| 2 | Files and Notes panels on every record page | `common/AttachmentsPanel.tsx` → `screens/attachmentsText.ts`; `common/RecordNotesPanel.tsx` → `screens/recordNotesText.ts` | 21 + 32 |
| 3 | The linked-record page (record names and field labels of 14 record types) | `common/LinkedRecordPage.tsx` → `screens/linkedRecordText.ts` | 61 |
| 4 | "Where this number comes from" (the drill-down opened from report and dashboard figures) | `layout/DrillDownModal.tsx` → `screens/drillDownText.ts` | 32 |
| 5 | The chart frame's date-range brush and its "could not save" note | `charts/ChartFrame.tsx` → the shared report table (`reportTranslationsShared.ts`) | 7 |

- **Which table they belong to.** The shared pieces sit with Transactions (`'transactions'`), the table their record pages open from.
  ChartFrame already read the shared report table (D-62), so its 7 new rows went there instead of into a new module.
- **Plurals.** "1 entry" / "2 entries" and "1 file" / "2 files" are separate rows (`…One` / `…Many`), so the Hebrew is not
  glued together from English pieces.

## Task 1: why the panel changed

Each new module costs bytes in every screen that uses it. Until now `allScreenTranslations.ts` also put every module into the
Help/Settings chunk, so the language panel could list them. That doubled the cost. Now:

- `vite.config.ts` `screenTextFiles()` (it replaces `screenTextCoverage()`) writes `screen-text-parts.json` beside
  `screen-text-coverage.json`. In dev it serves the file from `server.ssrLoadModule('/src/lib/i18n/screens/index.ts')`.
- The panel draws the base table at once, then fetches the parts (`fetchScreenTextParts`, through `fetchWithTimeout`, so the
  sec13l outbound pin is unchanged) and appends each module to its screen's table. Tests can pass `loadParts`, or `bundles`
  as before.
- `allScreenTranslations.ts` is now used only by tests, so it moved to `src/tests/helpers/`. The file's contents come from
  `screenTextPartsFile()` in `scripts/screen-text-coverage.ts`, which `vite.config.ts` already imported. That keeps
  `screens/index.ts` reachable for the orphan ratchet (`orphanFiles` stays at 0).
- The file is not in the service-worker precache. It is loaded only when someone opens Help → Accessibility & language.

## Bundle (production build, gzip KB)

| | main `a6ad86413` | this PR | budget |
|---|---|---|---|
| totalJs | 3300.7 | 3301.7 | 3310 |
| firstLoad | 320.6 | 320.6 | 360 |

The cut came first (task 1 saved 3.8 KB), and the 146 + 7 new rows then cost 4.8 KB. No budget was raised.
`screen-text-parts.json` is 49 KB raw, fetched on demand.

## G-22 coverage

The weighted count (each string counted on every screen that opens it) goes from **8,954 to 8,096** (−858). All five
files now have zero findings. The drill-down alone was 30 strings × 8 screens.

## Guards and tests

- `g6-screen-text-guard.test.tsx`
  - It now checks 14 modules, and the four table-driven components are in the `SCREENS` list, so they cannot slide back.
  - A new test renders the panel with `loadParts` and finds the round-2 keys under Transactions.
- `report-strings-split.test.ts` covers ChartFrame's new keys (every key the widgets use is in the shared table, in both languages).
- Run locally and passing (158 tests):
  - the panel, coverage and G-22 tests;
  - the attachments, notes, contact, drill-down, explain-number and chart tests;
  - `ui-language`, `vercel-ignore-boundary` and sec13l.
- `tsc --noEmit` and eslint are clean.

## Possible follow-ups (not in this PR)

Next on the G-22 list:

| Component | Untranslated strings × screens |
|---|---|
| DocumentLineEditor | 47×4 |
| DimensionValueActions | 18×5 |
| PartyModal | 50×2 |
| OpeningDocumentsDialog | 31×2 |
| DashboardWidgets | 82×1 |
| TransactionGridBody | 62×1 |

The largest single-screen files are ImportSettings (158) and RulesSettingsView (124). totalJs has about 8 KB of headroom
left, so the next round should cut something first.
