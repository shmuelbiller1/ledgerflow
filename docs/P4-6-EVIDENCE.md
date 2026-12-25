# P4.6 (OPEN-465) design-system evidence

Measured on 25 Dec 2026. This page records the before/after source inventory, the fixes from
[PR #1457](https://github.com/shmuelbiller1/ledgerflow/pull/1457) (merged as `d0964a8`) and
[PR #1465](https://github.com/shmuelbiller1/ledgerflow/pull/1465) (merged as `9a4ddce`), the CI
runs behind them, and the states that remain unchecked. It is source and CI evidence, not a rendered verdict and not a
claim of full coverage.

## Trees measured

- **Before:** parent of the #1457 merge, `67b27a2900f537a2c879000009f894156a904763` (main just before #1457).
- **Now:** `origin/main` at `9c224a1fd63c807a3dad92648406fe9d81ec5a78` (25 Dec 2026), the base of this evidence PR.
- Inventory scan: `node scripts/frontend-control-inventory.mjs <out>` (the CI command is `npm run ui:inventory`). For the before column, the current scanner was run in a temporary worktree of `67b27a290` with `node_modules` linked, so the same rules apply to both trees except where noted.

A green CI run proves that the listed jobs passed. It does not prove every screen, dialog, menu,
loading state, role, theme or language below.

## CI evidence

| PR | Head SHA | CI run | Result |
| --- | --- | --- | --- |
| [#1457](https://github.com/shmuelbiller1/ledgerflow/pull/1457) | `bca36f07d7914e6ca8c76b7a62022f287929262c` | [run 50699414922](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50699414922) | completed `success`; 31 workflow jobs: 27 success, 4 skipped, 0 failed. On the same head: 36 check runs: 31 success, 5 skipped, 0 failed. |
| [#1465](https://github.com/shmuelbiller1/ledgerflow/pull/1465) | `b15ddcb3aa310fa34d50f8f4ea80a9167e5f506d` | [run 50715633490](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50715633490) | completed `success`; 31 workflow jobs: 27 success, 4 skipped, 0 failed. On the same head: 37 check runs: 32 success, 5 skipped, 0 failed. |

The workflow job counts and check-run counts above were read from the GitHub API for those two
heads. The PR descriptions report the same job/check totals.

## Inventory: before, now, and remaining gaps

| Area | Before (`67b27a290`) | Now (25 Dec) | What changed | Still not checked |
| --- | ---: | ---: | --- | --- |
| All JSX source candidates | 4,495 by local rerun (documented baseline: 4,442 on 20 Dec) | 4,891 | New UI added after #1457; this is a candidate total, not a defect total. | Rendered instances and every runtime state. |
| Legacy `btn-secondary` class | 30 uses in 16 files | 0 in product source | Replaced by `.btn-tonal`. The only remaining matches are the guard test and docs. | Visual review of every converted button; only representative checks exist. |
| Selected-state controls | 104 candidates; 51 without `.option-state` | 123 candidates: 118 use `.option-state`, 5 documented `role="switch"` exceptions, 0 undocumented | Shared `.option-state` applied to non-switch selected controls. | Rendered selected, hover and focus state on every screen. |
| Expandable sections | 50 raw `<details>` in 47 files under `src/components` | 0 raw `<details>` outside the primitive (2 matches inside `ExpandableSection.tsx`: a comment and the primitive's own open tag); 61 files directly import `ExpandableSection` | All section-level `<details>` use `ExpandableSection`. | Expand/collapse and preserved open state on every screen. |
| Legacy `rounded-[32px]` | Documented: 365; a simple grep at the before tree finds 343 in the repo (337 under `src`) | 0 | Replaced by 12px `rounded-xl`. The documented 365 cannot be reproduced exactly; see "Numbers not proven". | Human visual review of every rounded card. |
| Hardcoded color candidates | Documented: 460; old scanner at the before tree: 455; current scanner at the same tree: 1,097 | 0 | Semantic tokens and print paper/ink migration; detector expanded to catch foreground black/white with opacity. | Rendered contrast on every screen and state; the listed contrast suites cover representative screens and token pairs. |
| Text-like fields using `.input-field` | 1,220 fields: 1 already had `.input-field`, 1,219 did not, across 362 files (docs record 1,216 migrated across 360 files) | 1,343 fields across 397 files: all 1,343 use `.input-field`, 0 without | Shared `.input-field` class added to remaining fields; new fields also use it. | Rendered field styling, validation, disabled and error states on every form. |
| Direct shared-primitive consumers (files outside `src/components/ui/`) | 288 by local rerun (documented baseline: 314) | 349 | Adoption of shared primitives; current leaders: `RowTable` 152, `ExpandableSection` 61, `LoadingState` 57, `EmptyState` 40, `ScreenDataNotice` 40, `InlineEdit` 38, `Labelled` 38, `TanStackDataGrid` 33. | Direct imports do not prove rendered use. |
| Custom clickable candidates | 113 in the scan; reviewed ceiling 116; §15 records that 116 candidates were read on 24 Dec | 109, still below the ceiling of 116 | #1676 fixed keyboard access for the pivot table and project cards after reading the candidates. | Keyboard operation and visible affordance of every remaining custom candidate; only the found defects have focused proof. |
| Native file inputs | 26 in the scan; ceiling 26 | 25 | #1465 added shared `FileField` and replaced a picker; the ratchet ceiling stays 26. | Real file uploads in every flow; focused tests cover changed pickers, not live uploads. |

Source ratchets read from `docs/frontend-control-inventory-baseline.json`: `customClickable` 116,
`nativeFileInputs` 26, `hardcodedColorNodes` 0, `accessibleNameCandidates` 15,
`missingStateSemanticsCandidates` 0, `plainTextLinkCandidates` 0,
`selectedWithoutSharedState` 0, `fieldsWithoutSharedClass` 0. The current scan reports
`accessibleNameCandidates` 14 and 0 for the other zero ceilings.

### Other fixes recorded by #1457 and #1465

- #1457 added the authoritative design system, consolidated the shared classes, and supplied
  code plus tests for its five review findings (barcode fills, Why? badge pairs, saved-view
  preset colors, virtual row height, and net-income comparison badge).
- #1465 added 6 pieces to the component gallery, for 22 pieces shown in each of the light and
  dark halves (`GALLERY_PIECES.length === 22` is asserted in
  `src/tests/d25-component-gallery.test.tsx`). I read that source assertion; I did not rerun the
  gallery test in this docs-only change.
- #1465 also fixed shell RTL/token/44px classes, public auth contrast, high contrast and text-size
  checks, Saved Views phone wrapping, customer-portal phone overflow, and added the remaining
  matrix specs.
- The phase-9 matrix at the current base covers 44 `APP_TABS` routes, 35 registered Settings
  sections (the registry now has 35; §15 previously said 34), and 10 extra surfaces: onboarding,
  authentication, customer portal, feedback dialog, notifications drawer, quick-create menu,
  mobile navigation drawer, command palette, pinned pages bar and workspace switcher listbox.
  The two financial statements and the reports landing are in the full 28-cell matrix; the
  current report registry has 143 report tabs, not the 187 previously written in §15.
- Timing gates F-6 (best-of-3 warm samples) and R-5 (up to 3 mounts) were changed in #1457 and
  are documented in `docs/perf.md`. They were not rerun for this evidence page.

## Numbers not proven

- **Baseline total 4,442** (20 Dec docs): a rerun of the current scanner at the pre-#1457 parent
  gives **4,495**. The 53-count difference is not explained by the recorded docs.
- **365 `rounded-[32px]` values**: a plain `git grep` at the pre-#1457 parent finds **343** in the
  repo (337 under `src`). The documented count method/scope is not recorded.
- **460 hardcoded-color candidates**: the pre-#1457 baseline JSON records 460; the old scanner
  finds **455** at the parent, and the current scanner finds **1,097** at the same parent. The
  460 figure cannot be reproduced from the repository with either scanner. The proven current
  count is **0**.
- **1,216 fields across 360 files**: the current scanner at the parent finds **1,219 fields
  without `.input-field` across 362 files** (plus 1 already shared, for 1,220 candidates). The
  exact 1,216/360 split cannot be reproduced.
- **314 shared-consumer files**: the current scanner at the parent finds **288** files. The 314
  baseline is not reproduced by this scan.
- **116 custom clickable candidates**: §15 records that 116 were reviewed on 24 Dec; the 25 Dec
  scan finds **109**. The reviewed snapshot itself is not in the repository.
- **187 report variants**: the current registry has **143** entries in `REPORT_TABS_REGISTRY`
  and **144** keys in `REPORT_COMPONENTS`. The 187 count is not reproducible and was corrected
  in §15 to the measured registry count.
- **34 Settings sections**: the current `SETTINGS_TABS_REGISTRY.length` is **35**; the matrix
  reads this registry dynamically, so it covers all 35. §15 was corrected; §11 in
  `docs/DESIGN_SYSTEM.md` still says 34, and §12 still says three switches and 1,220 fields.

## Permitted exceptions

- **Source exceptions: 5 controls** are marked `ui-control-exception` and remain outside
  `.option-state`: the gallery demo switch, Appearance settings high-contrast and reduced-motion
  switches, Developer settings switch, and the "most used" settings switch. All are
  `role="switch"` and keep their own on/off track geometry. §12 still says "three current
  switches" and 1,220 text-like fields; the current scan finds these five switches and 1,343
  fields.
- The other permitted exceptions in §12 remain as written: chart series use `chartPalette.ts`;
  saved-view badge colors and the seven user-selectable accent palettes are user preference
  data; print styles force the light paper palette; status tint backgrounds may remain while
  their text uses semantic tokens; there is no field exception.
- Current scan counts: `selectedWithoutSharedState` 0, `fieldsWithoutSharedClass` 0,
  `hardcodedColorNodes` 0, `missingStateSemanticsCandidates` 0, `plainTextLinkCandidates` 0.

## Untested states

### Screens, dialogs and menus

- **Reports:** only the two financial statements and the reports landing are in the full
  28-cell matrix. The other registered report tabs are mounted by registry-based specs, with
  phone geometry at 390px and dark contrast at 1280px, but not at all seven widths × two
  themes × two languages. This is the recorded limit: adding every report to the full browser
  matrix would make an oversized shard.
- **Dialogs and drawers:** the matrix covers the feedback dialog, notifications drawer,
  quick-create menu, mobile navigation drawer, command palette, pinned-pages bar and
  workspace-switcher listbox. Record-specific modals/drawers, confirmation dialogs and deep
  popovers remain covered only by focused journey specs, not the full matrix. The legal modal,
  reset prompt and auth error states are covered by the public-auth contrast spec, not by every
  matrix cell.
- **Menus and popups:** row action menus, saved-filter menus, column menus, context menus and
  other dropdowns/popovers are not exhaustively checked at all widths, themes and languages.
- **Loading, empty, error and restricted states:** shared `LoadingState`, `EmptyState` and
  `ScreenDataNotice` pieces are in the gallery; onboarding, guest boundaries and several
  retry/failed-load journeys have focused tests. Not every module has every loading, empty,
  error and restricted state in the matrix.

### Roles, themes and languages

- **Roles:** the matrix runs Chromium against deterministic sample books and a guest/sample
  session with mocked portal/admin boundaries. It does not exercise every workspace role
  (owner, admin, accountant, viewer, guest) on every screen. Role, module and permission gates
  are covered by unit/security tests and focused journeys, not by the full 28-cell matrix.
  Accessibility roles are checked by axe for the Settings sections at 1280px and 390px, and by
  focused gallery/contrast specs; not every ARIA role is exercised on every screen.
- **Themes and display settings:** the matrix covers light and dark at default contrast and
  default text size. High-contrast tokens and the 3px focus ring are checked in representative
  Settings and Dashboard flows and by token tests, not on every module at every cell. Text-size
  presets 90% and 130% are checked on Settings/Dashboard at 320/390/1280px, not on every screen.
  Reduced motion is covered by dedicated checks, not every animation. Print palette and printed
  PDF/paper output are not visually checked.
- **Languages:** the phase-9 matrix checks English LTR and Hebrew RTL only. The app now offers
  Spanish (`LANGUAGES = ['en', 'he', 'es']`, added after #1457), and Spanish is not in the
  matrix. No other UI language exists today. The customer portal deliberately stays English
  LTR, so it is not a Hebrew or Spanish portal check.

### Environment and human checks

- **Browser UI zoom 200%/400%:** headless Chromium cannot set browser UI zoom through
  Playwright. The 320px reflow cells and user text scaling approximate the layout, but a person
  must check real browser zoom.
- **Human visual review:** the repository has 22 reviewed pixel baselines from the design-system
  work; a person still needs to approve changed screens and baseline diffs. I did not view the
  screenshots or the live site for this page.
- **Other engines and live services:** Firefox and WebKit rendering, real hosted backend data,
  payment/email/integration credentials, and printed PDFs are not covered by this matrix. The
  matrix runs Chromium with deterministic sample data and mocked boundaries.
