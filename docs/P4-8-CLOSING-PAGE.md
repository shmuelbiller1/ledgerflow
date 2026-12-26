# P4.8 (OPEN-467) closing page for #1333

Measured on 26 Dec 2026 against the body of
[#1333](https://github.com/shmuelbiller1/ledgerflow/issues/1333) on that day and against
`origin/main` at `7c7aa7ad4acb87da817ed13a142c0e5979504eb8`.

P4.8 (OPEN-467) says: "Close only when every checklist item is evidenced or explicitly deferred
by owner with a linked issue. A real blocker remains unchecked; do not mark a partially
implemented feature done."

This page lists every checklist item in #1333 from P0.1 to P5 (50 items), with the status exactly
as the issue has it today, the fix the issue names, and the proof the issue names. It does not
repeat the tables in the existing evidence pages.

## Existing evidence pages

- [docs/P4-6-EVIDENCE.md](P4-6-EVIDENCE.md) (P4.6, OPEN-465): before/after inventory counts for
  #1457 and #1465, their CI runs, permitted exceptions, numbers that could not be proven, and
  the explicit untested states of the phase-9 matrix. Linked here for P1.1, P1.4, P1.7, P1.10 and
  P4.6; its tables are not copied on this page. It is source and CI evidence, not a rendered
  verdict.
- [docs/P1-2-EVIDENCE.md](P1-2-EVIDENCE.md) (P1.2, OPEN-037): the §9.1 dropdown/menu rule added
  by #1830, the five repaired controls with their tests, and the remaining 8 column-filter
  popovers and 1 info popover. Linked here for P1.2; its table is not copied on this page.
- [docs/DESIGN_SYSTEM.md](DESIGN_SYSTEM.md): the approved control rules, §9.1 dropdown and menu
  variants, §12 permitted exceptions, §15 migration status and recorded limits. Linked here as
  the written rule for P1.1, P1.2, P1.4 and P1.10; not copied.

## How to read the tables

- **Status** is the checkbox in #1333 today: `[x]` = done, `[~]` = partly done, `[ ]` = not
  done. Where a row has a ticked box and older "partly done" text (P0.5, P0.7, P1.3, P1.6, P2.7,
  P3.6, P3.7, EASY-4 to EASY-7), this page records the status the box gives today, and the fix
  column keeps the later fix the row names.
- **Fix named by the issue** quotes the PR and commit short SHA in the row, or says "not named".
  Merged status was checked on 26 Dec for #1338, #1533, #1580, #1619, #1636, #1637, #1676,
  #1726, #1747, #1756, #1784, #1812 and #1830; #1457 and #1465 are named as merged on
  `P4-6-EVIDENCE.md`. The commit is written as the issue writes it; this page did not re-verify
  every short SHA against the PR merge commit.
- **Proof** is the test, doc, browser journey or evidence page the issue names for that row. When
  the issue names no proof, the cell says exactly "The issue names no proof." When the only
  proof is in an unmerged PR, the cell says that, and the PR is open on 26 Dec.
- **Blocker** is filled for every item that is not done. A dash means the item is done and has
  no open blocker.

## P0 — immediate customer-facing wins

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| P0.1 (OPEN-002) | Put Estimates & Quotes in ordinary Sales with a visible Estimates tab and daily rail entry. | `[x]` Done | #1338 (`66e1ed6`) | `src/tests/p0-estimates-discoverability.test.tsx`; verified on main `66e1ed6` by AI #1 | — |
| P0.2 (OPEN-003) | Make New, edit, send/preview, accept/order and Convert to invoice obvious, with an open linked invoice. | `[x]` Done | #1338 (`66e1ed6`) | The issue names no proof. | — |
| P0.3 (OPEN-004) | Fresh-account browser journey from Sales through estimate, draft invoice and partial order invoicing. | `[x]` Done | #1338 (`66e1ed6`) | `e2e/estimate-lifecycle-journey.spec.ts`; verified on main `66e1ed6` by AI #1 | — |
| P0.4 (OPEN-005) | One atomic, idempotent `estimate.convert` command with retry, permission and currency guards. | `[x]` Done | #1338 (`66e1ed6`) | `src/tests/estimate-convert-command.test.ts` (issue says 26 tests); verified on main `66e1ed6` by AI #1 | — |
| P0.5 (OPEN-006) | Repair AsyncButton and CSS theme defects; check all rendered states in both themes. | `[x]` Done | #1338 (`66e1ed6`), then #1533 | `e2e/button-states.spec.ts` (issue writes `e2e/button-states`); verified on main `66e1ed6` by AI #1 | — |
| P0.6 (OPEN-007) | Make InlineEdit / RecordInlineField visibly editable at rest, including touch. | `[x]` Done | #1338 (`66e1ed6`) | `src/tests/inline-edit.test.tsx`; verified on main `66e1ed6` by AI #1 | — |
| P0.7 (OPEN-008) | Theme-aware Send feedback screenshot picker with visible activation and sending progress. | `[x]` Done | #1338 (`66e1ed6`), then #1533 | Unit test `feedback-widget` (`src/tests/feedback-widget.test.tsx`); #1533 is said to add real file-chooser clicks and progress but names no test file | — |

## P1 — unify controls at the source

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| P1.1 (OPEN-036) | Inventory shared primitives, CSS, tokens and UI tests; choose one canonical approach. | `[x]` Done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | `docs/DESIGN_SYSTEM.md`, `docs/frontend-control-inventory.md` | — |
| P1.2 (OPEN-037) | Define approved control variants, including dropdown/menu rules. | `[~]` Partly done | #1457 (`d0964a8`), #1465 (`9a4ddce`), #1830 (`0c69b443a`) | `docs/P1-2-EVIDENCE.md` and `docs/DESIGN_SYSTEM.md` §9.1 | Merged PR [#1872](https://github.com/shmuelbiller1/ledgerflow/pull/1872) (`0782250`) finished the rule. The 9 remaining repair windows (8 column-filter popovers and 1 info popover) are changed in open draft PR [#1842](https://github.com/shmuelbiller1/ledgerflow/pull/1842). The #1333 box is still partly done. |
| P1.3 (OPEN-038) | Keep resting-state cues, labelled icon controls and clear editable vs read-only display. | `[x]` Done | #1457 (`d0964a8`), #1465 (`9a4ddce`), #1676 (`01d5adde9`) | The issue names no proof. | — |
| P1.4 (OPEN-039) | One selected-state system that stays readable without relying on color alone. | `[x]` Done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | `src/tests/design-system-contract.test.ts`, `e2e/design-system-interactions.spec.ts` | — |
| P1.5 (OPEN-040) | Standardize focus, keyboard, touch targets, loading feedback and contrast floors. | `[~]` Partly done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1818](https://github.com/shmuelbiller1/ledgerflow/pull/1818)). | Unmerged draft PR [#1818](https://github.com/shmuelbiller1/ledgerflow/pull/1818). No linked issue. |
| P1.6 (OPEN-041) | Audit native inputs, labels, links, onClick elements, roles, dropdowns, tables and icon actions. | `[x]` Done | #1457 (`d0964a8`), #1465 (`9a4ddce`), #1676 (`01d5adde9`) | The issue names no proof. | — |
| P1.7 (OPEN-042) | TypeScript AST-based frontend inventory tool with JSON output and readable report. | `[x]` Done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | `npm run ui:inventory` (`scripts/frontend-control-inventory.mjs`) | — |
| P1.8 (OPEN-043) | Record starting counts by area and control type, and confirmed visual defects. | `[~]` Partly done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | The issue names no proof; the proof is in PR [#1868](https://github.com/shmuelbiller1/ledgerflow/pull/1868) (`b2ec31a`), merged on 26 Dec. | The #1333 box is still partly done; the fix the issue names, [#1868](https://github.com/shmuelbiller1/ledgerflow/pull/1868) (`b2ec31a`), merged on 26 Dec. No open PR covers P1.8. |
| P1.9 (OPEN-044) | Migrate safe repeated controls by area in batches. | `[~]` Partly done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | The issue names no proof. P1.9 work is in open PRs [#1820](https://github.com/shmuelbiller1/ledgerflow/pull/1820) (Reports/Settings), [#1875](https://github.com/shmuelbiller1/ledgerflow/pull/1875) (Sales/Purchases) and [#1876](https://github.com/shmuelbiller1/ledgerflow/pull/1876) (Banking/Journal/Accounts). | Open PRs [#1820](https://github.com/shmuelbiller1/ledgerflow/pull/1820) (Reports/Settings and some platform screens), [#1875](https://github.com/shmuelbiller1/ledgerflow/pull/1875) (Sales/Purchases) and [#1876](https://github.com/shmuelbiller1/ledgerflow/pull/1876) (Banking, Journal and Accounts) move P1.9. Still left after them: Inbox/Documents/Support, Payroll/Inventory/Assets/Projects, public pages and remaining platform/settings screens, plus the 2 chart clickables; no linked PR for those. |
| P1.10 (OPEN-045) | CI guard/ratchet for unapproved styling, names, state semantics, theme bypasses and unsafe variants. | `[x]` Done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | `src/tests/frontend-control-inventory.test.ts`, `docs/DESIGN_SYSTEM.md` §12 | — |
| P1.11 (OPEN-046) | Verify shared primitives add no bundle growth, duplicate libraries, repeated queries or slower screens. | `[x]` Done | #1726 (no commit named) | The issue names no proof. | — |

## P2 — discoverability and personalized navigation

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| P2.1 (OPEN-162) | Inventory user-facing features, actions, roles, business types and disabled-module status. | `[~]` Partly done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1827](https://github.com/shmuelbiller1/ledgerflow/pull/1827)). | Unmerged PR [#1827](https://github.com/shmuelbiller1/ledgerflow/pull/1827). No linked issue. |
| P2.2 (OPEN-163) | Build a shared customer-facing feature catalog with stable IDs, EN/HE names, descriptions and availability. | `[~]` Partly done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1869](https://github.com/shmuelbiller1/ledgerflow/pull/1869)). | Unmerged draft PR [#1869](https://github.com/shmuelbiller1/ledgerflow/pull/1869). No linked issue. |
| P2.3 (OPEN-164) | Map ordinary features into logical business areas. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.4 (OPEN-165) | Make every enabled everyday feature reachable from its natural area; keep All tools complete. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.5 (OPEN-166) | Preserve reorder, saved layouts, pins and preferences; add "add to my shortcuts" from the catalog and suggestions. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.6 (OPEN-167) | Give related screens clear paths, next actions and back-to-record behavior; test mobile and RTL navigation. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.7 (OPEN-168) | Extend one shared local search matcher with synonyms, typo tolerance, ranking and EN/HE handling. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.8 (OPEN-169) | Reuse the matcher in All tools, command palette, support feedback and Flo navigation. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.9 (OPEN-170) | Match permissions and modules at query and click time; explain limits without disclosing restricted data. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P2.10 (OPEN-171) | Add tests for synonyms, misspellings, full sentences, Hebrew, gating, workspaces, saved order and bookmarks. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |

## P3 — support ticket feature suggestions

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| P3.1 (OPEN-453) | Show local "You may be looking for…" suggestions in FeedbackWidget before send. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P3.2 (OPEN-454) | Give each suggestion a description, a real destination and Open / Add to my shortcuts controls. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P3.3 (OPEN-455) | Handle disabled modules, permissions, partial features and no match truthfully; never block submission. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P3.4 (OPEN-456) | Preserve unsent text, category, screenshot and attachments across suggestions; keep drafts per user and workspace. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P3.5 (OPEN-457) | Keep typed feedback local; send no drafts, screenshots or customer records to external AI or analytics. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| P3.6 (OPEN-458) | Record resolved-with-suggestion vs still-submitted only on an explicit user outcome. | `[x]` Done | #1580 (`e62330f00`), then #1812 (`10065575b`) | The issue names no proof. | — |
| P3.7 (OPEN-459) | Add regression tests and a real browser journey for suggestions, no-match send, gating, drafts, screenshots and retry. | `[x]` Done | #1580 (`e62330f00`), then #1812 (`10065575b`) | The issue names no proof. | — |

## P4 — rendered quality evidence and release gate

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| P4.1 (OPEN-460) | Extend axe/Playwright contrast coverage to populated screens, dialogs, menus, edit, selected, hover, focus, pressed, loading and disabled states across themes and languages. | `[~]` Partly done | #1457 (`d0964a8`) and #1465 (`9a4ddce`) | The issue names no proof; the proof is in unmerged PRs ([#1842](https://github.com/shmuelbiller1/ledgerflow/pull/1842) and [#1766](https://github.com/shmuelbiller1/ledgerflow/pull/1766)). | Unmerged draft PR [#1842](https://github.com/shmuelbiller1/ledgerflow/pull/1842) and open PR [#1766](https://github.com/shmuelbiller1/ledgerflow/pull/1766); the issue leaves dialogs, menus and loading/disabled states. No linked issue. |
| P4.2 (OPEN-461) | Cover visible picker interaction, selected tabs, action links, inline edits, table actions, validation, saves, keyboard and touch, with screenshot evidence. | `[ ]` Not done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1866](https://github.com/shmuelbiller1/ledgerflow/pull/1866)). | Unmerged PR [#1866](https://github.com/shmuelbiller1/ledgerflow/pull/1866). No linked issue. |
| P4.3 (OPEN-462) | Run fresh user journeys through visible UI only and record blocked steps, confusing labels, clicks and improvements. | `[x]` Done | #1747 (`c99928ccb`) | The issue names no proof. | — |
| P4.4 (OPEN-463) | Review all module and role combinations with representative coverage, including real test-account data. | `[~]` Partly done | #1784 (`a86c38c36`) | The issue names no proof. | Real test-account data. No linked issue or PR for it could be found on 26 Dec. |
| P4.5 (OPEN-464) | Keep CI efficient with focused changed-area tests, the shared matrix and a scheduled visual sweep, without weakening gates. | `[ ]` Not done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1789](https://github.com/shmuelbiller1/ledgerflow/pull/1789)). | Unmerged draft PR [#1789](https://github.com/shmuelbiller1/ledgerflow/pull/1789). No linked issue. |
| P4.6 (OPEN-465) | Publish before/after inventory counts, fixes, exceptions, untested states, PR links and CI evidence. | `[x]` Done | #1457 (`d0964a8`), #1465 (`9a4ddce`), #1756 (`8042a9273`) | `docs/P4-6-EVIDENCE.md` | — |
| P4.7 (OPEN-466) | Independent review of central primitives, navigation permissions, conversion accounting and customer experience, plus owner/tester acceptance. | `[ ]` Not done | Not named | The issue names no proof; the proof is in an unmerged PR ([#1788](https://github.com/shmuelbiller1/ledgerflow/pull/1788); open [#1793](https://github.com/shmuelbiller1/ledgerflow/pull/1793) covers navigation gaps). | Owner decision (owner/tester acceptance) and unmerged PRs [#1788](https://github.com/shmuelbiller1/ledgerflow/pull/1788) and [#1793](https://github.com/shmuelbiller1/ledgerflow/pull/1793) (navigation access gaps). No linked issue. |
| P4.8 (OPEN-467) | Close only when every item is evidenced or explicitly deferred by owner with a linked issue. | `[ ]` Not done | Not named | This closing page is draft evidence in the PR that adds it; no proof is merged. | The 11 other open items on this page; no owner deferral with a linked issue is recorded in #1333. |

## P5 — easy to start, nothing moves by itself

| ID (OPEN) | Title | Status | Fix named by the issue | Proof | Blocker if not done |
| --- | --- | --- | --- | --- | --- |
| EASY-1 | Side panel in the easiest order from the start; pages never reorder or appear by use. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| EASY-2 | A "Most used" list separate from bookmarks, off by default, counted on the device per workspace. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| EASY-3 | Ask what the person wants to do first and open that exact action. | `[x]` Done | #1580 (`e62330f00`) | The issue names no proof. | — |
| EASY-4 | One setup list that ticks itself, can be reopened and hides owner questions from invited people. | `[x]` Done | #1580 (`e62330f00`), then #1637 (`cce917078`) | The issue names no proof. | — |
| EASY-5 | Hide a choice when there is only one, show it when a second exists; never guess when books are affected. | `[x]` Done | #1580 (`e62330f00`), #1619 (`9d2658012`), #1637 (`cce917078`) | The issue names no proof. | — |
| EASY-6 | Do not lose work: unfinished forms, filters and scroll position remain, with one list per workspace. | `[x]` Done | #1580 (`e62330f00`), #1619 (`9d2658012`), #1636 (`29fab3f0d`), #1637 (`cce917078`) | The issue names no proof. | — |
| EASY-7 | Bookmark a record, a filtered list or an action such as "New invoice". | `[x]` Done | #1580 (`e62330f00`), #1619 (`9d2658012`) | The issue names no proof. | — |

## Evidence from the older draft #1817

The older draft PR [#1817](https://github.com/shmuelbiller1/ledgerflow/pull/1817)
(`docs/P4-8-CLOSING-EVIDENCE.md`, dated 25 Dec against main `8d58a6bdb`) has a 50-row evidence
table with per-row test file pointers. Its status column and blocker list are out of date against
#1333 today: for example it marks P0.4 and P4.3 as waiting on a merge, P3.6 and P3.7 as not done,
and P4.4 as having no PR; the boxes in #1333 now differ. This page keeps the statuses from #1333
today. The table below carries over the test file pointers from #1817 that exist in
`origin/main` and were not already named in this page's Proof column. Each file is given by
#1817 as proof for that row. Files that exist only in unmerged PRs (for example
`src/tests/navigation-access.test.tsx` from #1793) or only in #1817 itself are not carried.

| Item | Test file pointers from #1817 |
| --- | --- |
| P0.1 | `e2e/estimate-lifecycle-journey.spec.ts` |
| P0.2 | `src/tests/p0-estimates-discoverability.test.tsx`, `e2e/estimate-lifecycle-journey.spec.ts` |
| P0.4 | `src/tests/estimate-conversion.test.ts`, `src/tests/p0-estimates-discoverability.test.tsx` |
| P0.5 | `src/tests/theme-contrast-pairs.test.ts` |
| P0.7 | `e2e/feedback-screenshot.spec.ts` |
| P1.1 | `src/tests/design-system-contract.test.ts`, `src/tests/frontend-control-inventory.test.ts` |
| P1.3 | `src/tests/frontend-control-inventory.test.ts`, `src/tests/design-system-contract.test.ts`, `e2e/design-system-interactions.spec.ts` |
| P1.5 | `src/tests/theme-contrast-pairs.test.ts`, `e2e/button-states.spec.ts` |
| P1.6 | `src/tests/frontend-control-inventory.test.ts` |
| P1.7 | `src/tests/frontend-control-inventory.test.ts`, `docs/frontend-control-inventory.md` |
| P1.8 | `docs/P4-6-EVIDENCE.md` |
| P1.9 | `docs/P4-6-EVIDENCE.md`, `src/tests/frontend-control-inventory.test.ts` |
| P1.11 | `src/tests/perf-budgets.test.ts`, `src/tests/pwa-bundle-optimization.test.ts`, `src/tests/server-bundle-boundary.test.ts` |
| P2.2 | `src/lib/featureCatalog.ts`, `src/tests/feature-search.test.ts` |
| P2.3 | `src/tests/feature-search.test.ts`, `src/tests/feature-search-ui.test.tsx` |
| P2.4 | `src/tests/feature-search-ui.test.tsx`, `src/tests/easy-start-navigation.test.tsx` |
| P2.5 | `src/tests/pinned-pages.test.tsx`, `src/tests/easy-start-navigation.test.tsx` |
| P2.6 | `src/tests/easy-start-navigation.test.tsx`, `src/tests/feature-search-ui.test.tsx` |
| P2.7 | `src/tests/feature-search.test.ts` |
| P2.8 | `src/tests/feature-search.test.ts`, `src/tests/feature-search-ui.test.tsx`, `src/tests/feedback-widget.test.tsx` |
| P2.9 | `src/tests/feature-search.test.ts`, `src/tests/palette-reachability-guard.test.tsx` |
| P2.10 | `src/tests/feature-search.test.ts`, `src/tests/pinned-pages.test.tsx`, `src/tests/easy-start-navigation.test.tsx` |
| P3.1 | `src/tests/feedback-widget.test.tsx`, `src/tests/feature-search-ui.test.tsx` |
| P3.2 | `src/tests/feature-search-ui.test.tsx` |
| P3.3 | `src/tests/feature-search-ui.test.tsx` |
| P3.4 | `src/tests/feedback-widget.test.tsx`, `src/tests/easy-start-navigation.test.tsx` |
| P3.5 | `src/tests/feature-search.test.ts` |
| P3.6 | `src/tests/feedback-widget.test.tsx` |
| P3.7 | `src/tests/feedback-widget.test.tsx`, `src/tests/feature-search-ui.test.tsx` |
| P4.1 | `e2e/d72-contrast-every-screen.spec.ts`, `src/tests/theme-contrast-pairs.test.ts` |
| P4.2 | `e2e/feedback-screenshot.spec.ts`, `e2e/design-system-interactions.spec.ts` |
| P4.3 | `e2e/p43-fresh-user-journeys.spec.ts`, `src/tests/new-user-stuck-points.test.tsx`, `src/tests/query-engine-matrix.test.ts` |
| P4.6 | `src/tests/design-system-contract.test.ts`, `src/tests/theme-contrast-pairs.test.ts` |
| P4.7 | `src/tests/estimate-convert-command.test.ts`, `src/tests/estimate-conversion.test.ts`, `src/tests/p0-estimates-discoverability.test.tsx` |
| EASY-1 | `src/tests/pinned-pages.test.tsx`, `src/tests/easy-start-navigation.test.tsx`, `src/tests/bookmarks.test.ts` |
| EASY-2 | `src/tests/easy-start-navigation.test.tsx` |
| EASY-3 | `src/tests/easy-start-navigation.test.tsx` |
| EASY-4 | `src/tests/easy-start-navigation.test.tsx` |
| EASY-5 | `src/tests/account-choice.test.tsx` |
| EASY-6 | `src/tests/unfinished-forms.test.tsx`, `src/tests/eu-b3-form-draft.test.tsx` |
| EASY-7 | `src/tests/bookmarks.test.ts`, `src/tests/record-bookmarks.test.tsx` |

## Closing status

Counts from the 50 checklist rows in #1333 today:

- **Done:** 38
- **Partly done:** 8 — P1.2, P1.5, P1.8, P1.9, P2.1, P2.2, P4.1, P4.4
- **Not done:** 4 — P4.2, P4.5, P4.7, P4.8

**Real blockers remain open: 12 items** (the 8 partly done and 4 not done items above).

**Release is not certified.**

#1333 cannot close under P4.8 today for these reasons:

1. Unmerged PRs hold the remaining work: P1.2 in #1842; P1.5 in #1818; P1.9 in #1820, #1875 and #1876; P2.1 in #1827; P2.2 in #1869; P4.1 in #1842 and #1766; P4.2 in #1866; P4.5 in #1789; P4.7 in #1788 and #1793.
2. P1.8 is still partly done in #1333 although its named fix #1868 merged on 26 Dec (`b2ec31a`).
3. P4.4 needs real test-account data, and no linked issue or PR for it was found.
4. P4.7 needs owner/tester acceptance, which is an owner decision.
5. P4.8 is the closing gate itself and stays open while any item above is open.

No item is recorded in #1333 as explicitly deferred by the owner with a linked issue. This page
does not edit #1333, its checkboxes or `docs/OPEN.md`.
