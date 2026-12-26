# P1.2 (OPEN-037) Dropdown and Menu Variants: Evidence

**What P1.2 asked for, in one line:** define the approved control variants with consistent size, spacing, label, affordance, disabled/loading/focus and color rules; the remaining part of P1.2 in #1333 was the written rule for dropdown/menu variants.

## Written rule added

- `docs/DESIGN_SYSTEM.md` §9.1 "Dropdown, menu, segmented and list variants": action menu, selection listbox, filter/popover dialog, action launcher and native select, plus when to use a segmented control or a plain list; trigger look, panel/items, open/hover/focus/selected/disabled states, keyboard keys and what a menu must never do. It reuses `useDialog`, `.btn-*`, `.input-field`, `.option-state` and the semantic tokens. The doc now matches the code for the workspace listbox active/current markers and the brass-filled quick-create trigger. Controls that do not yet follow every part of §9.1 are marked there as targets or not repaired yet, and are listed under "What is left".
- `docs/frontend-control-inventory.md:65` — the Dropdown / menu row now points to §9.1 and those shared owners.

## Before and after faults

| # | Fault before | File and line (before) | Fix | File and line (after) | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | Action menu used physical `right-0`, items used physical `text-left` and `rounded-md` (not the shared 8px control radius), the trigger had no `aria-controls`, the menu had no Up/Down/Home/End movement, and dividers had no separator role. | `src/components/ledger/TransactionGridToolbar.tsx:45` (`menuItem`), `92` (trigger), `96` (panel), `100` and `104` (dividers) | Logical `end-0` and `text-start`, `rounded-lg` items, trigger `aria-controls`, `role="separator"` dividers, and menu keyboard movement with the shared `useDialog` focus/Escape lifecycle. | `src/components/ledger/TransactionGridToolbar.tsx:49-58`, `105`, `109`, `113`, `117` | `action menu: trigger, panel, RTL-safe edge, arrow keys, Escape and focus return` |
| 2 | Columns popover was a raw panel with no dialog role/label, no `aria-haspopup`/`aria-controls`, no focus entry, no Escape close and no focus return; it used physical `md:right-0`. The width input used bare `rounded` (4px) instead of the shared `.input-field` radius, and its move buttons also used bare `rounded`. | `src/components/ledger/TransactionGridToolbar.tsx:73`, `77-78`; `src/components/ledger/TransactionColumnLayoutControls.tsx:16`, `18` | Columns uses the existing `useDialog` dialog lifecycle with a labelled heading and `aria-controls`; logical `md:end-0`; width input and move buttons use `rounded-lg`. | `src/components/ledger/TransactionGridToolbar.tsx:44-47`, `86`, `90-91`; `src/components/ledger/TransactionColumnLayoutControls.tsx:16`, `18` | `filter dialog: Columns uses dialog semantics, focus entry, Escape and focus return` |
| 3 | Workspace listbox did not return focus to its trigger on Escape or choose, and the trigger had no `aria-controls`. Its panel used control radius `rounded-lg`; the search field overrode `.input-field` with bare `rounded` and custom spacing; option and new-workspace labels used an off-scale 13px value. | `src/components/layout/WorkspaceSwitcher.tsx:38-49` (choose/Escape), `71` (trigger), `85` (panel), `89` (input), `94`, `103` (13px text) | Trigger ref and `aria-controls`; focus returns to the trigger on Escape and choose; panel `rounded-xl`; search field uses `.input-field` directly; option and new-workspace text use `text-sm`. | `src/components/layout/WorkspaceSwitcher.tsx:39-49`, `73`, `87`, `91`, `96`, `105` | `selection listbox: shared panel/field classes, Escape and focus return` |
| 4 | Quick-create dialog used `rounded-2xl` (not the shared 12px panel radius), action rows used `rounded-xl` instead of the 8px control radius, and the icon close button had no shared quiet/icon button treatment. | `src/components/layout/QuickCreateMenu.tsx:80`, `88`, `103`, `116` | Dialog panel `rounded-xl`; action rows `rounded-lg`; close button uses `.btn-quiet.btn-icon`. | `src/components/layout/QuickCreateMenu.tsx:80`, `88`, `103`, `116` | `action launcher: shared dialog, item and close-button treatments, Escape and focus return` |
| 5 | Saved-filters menu trigger, name field and Save button used `rounded-xl` instead of the control radius; saved-filter row text used physical `text-left`. | `src/components/ui/ListSavedFiltersMenu.tsx:104`, `129`, `155`, `160` | Control controls use `rounded-lg`; row action uses `text-start`. | `src/components/ui/ListSavedFiltersMenu.tsx:104`, `129`, `155`, `160` | `saved-filters menu: control radii, input field and RTL-safe row text` |

All five tests are in `src/tests/p12-menu-variants.test.tsx`.

## What is left (with counts)

These controls were not changed in this batch. Some are other custom popovers; the rest are named in §9.1 as targets rather than approved examples:

- `src/components/ledger/TransactionGridBody.tsx`: **8** column filter popovers (`date`, `description`, `category`, `project`, `class`, `location`, `amount`, `status`) still use raw popover divs, not the §9.1 dialog lifecycle.
- `src/components/common/CategoryWhyPopover.tsx`: **1** info popover still lacks `aria-expanded`/dialog focus/Escape and uses physical `left-0`; §9.1 marks it as not repaired yet, tracked in #1842.
- `src/components/ledger/TransactionGridToolbar.tsx` More: the trigger uses a 6px icon gap, plain `menuitem` rows use `py-2` without `min-h-11`, and Pivot table closes the menu; §9.1 marks these as targets.
- `src/components/ui/ListSavedFiltersMenu.tsx`: the trigger lacks `aria-controls`, the portal uses measured fixed `left`/`top` placement, and the delete icon is muted until hover; §9.1 marks these as targets.
- `src/components/reporting/Reports.tsx`: the report period segmented control uses `rounded-md` options without `.btn-quiet.option-state` and a `--panel` container; §9.1 marks it as a target.
- Native `<select>` fields (**420** in the inventory) already use `.input-field`; the new §9.1 rule keeps their native semantics. No change was needed.
- `src/components/reporting/ReportTableScroll.tsx` is an inline column disclosure fieldset, not a dropdown/menu; it is outside this variant rule.

## Tests run

- `npx tsc --noEmit` — passed.
- `src/tests/p12-menu-variants.test.tsx` — 5 passed.
- `src/tests/workspace-switcher.test.tsx`, `src/tests/c66-list-saved-filters.test.tsx`, `src/tests/one-press-at-a-time.test.tsx`, `src/tests/f19-mobile-bottom-sheet.test.tsx`, `src/tests/c69-c70-new-screens-pass.test.tsx`, `src/tests/design-system-contract.test.ts` — 38 passed.

## Not covered

- No browser or end-to-end run was made locally. The radius, spacing and focus-entry changes are source- and component-tested, not visually reviewed in Chromium or in Hebrew RTL.
- Existing tests that expected the old physical classes were not weakened or skipped; no test assertions were relaxed.
- The remaining controls listed above need a separate batch before they can claim full §9.1 conformance.

<!-- Branch re-pushed on 2026-12-26 so CI records a workflow run for this head. -->
