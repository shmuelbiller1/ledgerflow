# P1.2 (OPEN-037) Dropdown and Menu Variants: Evidence

**What P1.2 asked for, in one line:** define the approved control variants with consistent size, spacing, label, affordance, disabled/loading/focus and color rules; the remaining part of P1.2 in #1333 was the written rule for dropdown/menu variants.

## Written rule added

- `docs/DESIGN_SYSTEM.md` §9.1 "Dropdown, menu, segmented and list variants": action menu, selection listbox, filter/popover dialog, action launcher and native select, plus when to use a segmented control or a plain list; trigger look, panel/items, open/hover/focus/selected/disabled states, keyboard keys and what a menu must never do. It reuses `useDialog`, `.btn-*`, `.input-field`, `.option-state` and the semantic tokens. The doc now matches the code for the workspace listbox active/current markers and the brass-filled quick-create trigger.
- `docs/frontend-control-inventory.md:65` — the Dropdown / menu row now points to §9.1 and those shared owners.

## Before and after faults

| # | Fault before | File and line (before) | Fix | File and line (after) | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | Action menu used physical `right-0`, items used physical `text-left` and `rounded-md` (not the shared 8px control radius), the trigger had no `aria-controls`, the menu had no Up/Down/Home/End movement, and dividers had no separator role. | `src/components/ledger/TransactionGridToolbar.tsx:45` (`menuItem`), `92` (trigger), `96` (panel), `100` and `104` (dividers) | Logical `end-0` and `text-start`, `rounded-lg` items, trigger `aria-controls`, `role="separator"` dividers, and menu keyboard movement with the shared `useDialog` focus/Escape lifecycle. | `src/components/ledger/TransactionGridToolbar.tsx:49-58`, `105`, `109`, `113`, `117` | `action menu: trigger, panel, RTL-safe edge, arrow keys, Escape and focus return` |
| 2 | Columns popover was a raw panel with no dialog role/label, no `aria-haspopup`/`aria-controls`, no focus entry, no Escape close and no focus return; it used physical `md:right-0`. The width input used bare `rounded` (4px) instead of the shared `.input-field` radius, and its move buttons also used bare `rounded`. | `src/components/ledger/TransactionGridToolbar.tsx:73`, `77-78`; `src/components/ledger/TransactionColumnLayoutControls.tsx:16`, `18` | Columns uses the existing `useDialog` dialog lifecycle with a labelled heading and `aria-controls`; logical `md:end-0`; width input and move buttons use `rounded-lg`. | `src/components/ledger/TransactionGridToolbar.tsx:44-47`, `86`, `90-91`; `src/components/ledger/TransactionColumnLayoutControls.tsx:16`, `18` | `filter dialog: Columns uses dialog semantics, focus entry, Escape and focus return` |
| 3 | Workspace listbox did not return focus to its trigger on Escape or choose, and the trigger had no `aria-controls`. Its panel used control radius `rounded-lg`; the search field overrode `.input-field` with bare `rounded` and custom spacing; option and new-workspace labels used an off-scale 13px value. | `src/components/layout/WorkspaceSwitcher.tsx:38-49` (choose/Escape), `71` (trigger), `85` (panel), `89` (input), `94`, `103` (13px text) | Trigger ref and `aria-controls`; focus returns to the trigger on Escape and choose; panel `rounded-xl`; search field uses `.input-field` directly; option and new-workspace text use `text-sm`. | `src/components/layout/WorkspaceSwitcher.tsx:39-49`, `73`, `87`, `91`, `96`, `105` | `selection listbox: shared panel/field classes, Escape and focus return` |
| 4 | Quick-create dialog used `rounded-2xl` (not the shared 12px panel radius), action rows used `rounded-xl` instead of the 8px control radius, and the icon close button had no shared quiet/icon button treatment. | `src/components/layout/QuickCreateMenu.tsx:80`, `88`, `103`, `116` | Dialog panel `rounded-xl`; action rows `rounded-lg`; close button uses `.btn-quiet.btn-icon`. | `src/components/layout/QuickCreateMenu.tsx:80`, `88`, `103`, `116` | `action launcher: shared dialog, item and close-button treatments, Escape and focus return` |
| 5 | Saved-filters menu trigger, name field and Save button used `rounded-xl` instead of the control radius; saved-filter row text used physical `text-left`. | `src/components/ui/ListSavedFiltersMenu.tsx:104`, `129`, `155`, `160` | Control controls use `rounded-lg`; row action uses `text-start`. | `src/components/ui/ListSavedFiltersMenu.tsx:104`, `129`, `155`, `160` | `saved-filters menu: control radii, input field and RTL-safe row text` |
| 6 | The 8 column filter popovers in the ledger grid used raw `role="presentation"` divs with physical `left-0`/`right-0`, no dialog role or labelled heading, no trigger `aria-expanded`/`aria-controls`, no focus entry/Escape/focus return, bare `rounded` date fields, and custom reset/apply buttons. | `src/components/ledger/TransactionGridBody.tsx` (date, description, category, project, class, location, amount, status) | All 8 use `ColumnFilterDialog` with `useDialog` (`role="dialog"`, `aria-labelledby`, `aria-modal`), logical `start-0`, `.input-field` fields, `.btn-*` actions, `rounded-xl` panel, labelled headings, and trigger `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`. | `src/components/ledger/TransactionGridBody.tsx` (`ColumnFilterDialog`, `filterTrigger`, 8 filter blocks); `src/areas/reports/ui/ColumnChoices.tsx` | `column filter dialogs: all 8 open as shared dialogs, use logical edges, focus in and return on Escape` |
| 7 | The category Why? info popover lacked `aria-expanded`/`aria-controls`, dialog role/focus/Escape, used physical `left-0`, a small bare trigger and an unlabelled heading. | `src/components/common/CategoryWhyPopover.tsx` | It now uses `useDialog`, a labelled `h2`, logical `start-0`, `rounded-xl` panel, `min-h-11 min-w-11 rounded-lg` trigger, and `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls`. | `src/components/common/CategoryWhyPopover.tsx` | `info popover: Why? is a shared dialog trigger with focus entry, Escape and return` |

All seven tests are in `src/tests/p12-menu-variants.test.tsx`.

## What is left (with counts)

- None of the 8 grid column filter popovers or the category Why? popover remain outside §9.1. They now use the shared dialog lifecycle and variants.
- Native `<select>` fields (**420** in the inventory) already use `.input-field`; the new §9.1 rule keeps their native semantics. No change was needed.
- `src/components/reporting/ReportTableScroll.tsx` is an inline column disclosure fieldset, not a dropdown/menu; it is outside this variant rule.

## Tests run

- `npx tsc --noEmit` — passed.
- `src/tests/p12-menu-variants.test.tsx` — 7 passed.
- `src/tests/workspace-switcher.test.tsx`, `src/tests/c66-list-saved-filters.test.tsx`, `src/tests/one-press-at-a-time.test.tsx`, `src/tests/f19-mobile-bottom-sheet.test.tsx`, `src/tests/c69-c70-new-screens-pass.test.tsx`, `src/tests/design-system-contract.test.ts` — 38 passed.

## Not covered

- No browser or end-to-end run was made locally. The radius, spacing and focus-entry changes are source- and component-tested, not visually reviewed in Chromium or in Hebrew RTL.
- Existing tests that expected the old physical classes were not weakened or skipped; no test assertions were relaxed.
