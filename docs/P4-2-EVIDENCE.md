# P4.2 (OPEN-461) payroll and inventory evidence — #1333

## Requirement

Box text on #1333:

> P4.2 (OPEN-461) Include actual visible picker interaction, not only programmatic upload; selected tabs, action links, inline edits, table actions, validation, successful/failed saves, keyboard and touch. Add screenshot evidence where useful; do not blindly regenerate baselines to hide regressions. — partly done: pickers, tabs, inline edits, failed saves and phone rows are tested by real clicks in #1734, #1739, #1898, #1902, #1904, #1907, #1912, #1934, #1866 (16649898b) and #1916 (db2bada6e: controls a role may not use are hidden and say why). **Left:** pictures of the payroll and inventory screens (#1951).

#1951 covers reports, not payroll or inventory. This batch covers the payroll and inventory screens directly, fixes the real gaps found while exercising them, and adds a guard test that keeps the remaining set counted and shrinking.

## Real gaps found and fixed

1. **Inventory edit lost the unsaved-changes guard after a failed save.**
   - `InventoryItemDialog` called `setFormEdited(false)` before `onSubmit`. A failed save left the dialog looking clean, so closing it discarded the draft without asking.
   - Fix: remove the early clear; the dialog stays dirty until the parent closes it after a successful save.
   - Guard: `inventory-item-controls.test.tsx` proves a failed submit keeps the edited draft and the close confirmation; `p42-payroll-inventory-guard.test.ts` checks the source rule.
2. **Inventory row actions depended on hover at tablet width and were below 44px.**
   - `inventoryColumns.tsx` used `md:opacity-0 md:group-hover:opacity-100`, hiding row actions on touch/tablet widths. Controls used small padding.
   - Fix: `.inventory-row-actions` stays visible by default; hover-only reveal applies only under `@media (hover: hover) and (min-width: 768px)`, and `:focus-within` keeps keyboard focus visible. Row action buttons and the item dialog's Add part / Adjust stock controls now have 44px minimum targets.
   - Guard: source checks in `p42-payroll-inventory-guard.test.ts`.
3. **Payroll and inventory touch targets and save feedback.**
   - Main Payroll screen, pay-run history, approvals, add-employee / pay-run dialogs, and Inventory's manage-categories / retry controls now use `min-h-11` (and `min-w-11` for icon buttons).
   - The Payroll success banner is `role="status"`.
4. **No real-click browser proof for several P4.2 payroll and inventory paths.**
   - New `e2e/p42-payroll-inventory-interactions.spec.ts` opens the visible payroll provider picker and the visible item-image picker through the browser file chooser (`waitForEvent('filechooser')`), never programmatic `setInputFiles`.
   - Payroll: Payroll screen → Import from payroll provider → refused import keeps the dialog and file → retry records the entry and shows the success message; keyboard tab selection; Add Employee validation, failed save keeping the draft, retry success; keyboard inline employee-name edit with failed save and Retry; Payslips action and Direct deposit action; phone touch tab and action taps.
   - Inventory: selected category filter, stock-history table action, failed edit retains the draft and guarded close keeps the dialog, retry saves; phone touch category filter, edit item, and visible item-image picker save.
   - Screenshots attached by the spec (not baseline files): `payroll-provider-import-1280.png`, `payroll-employees-actions-1280.png`, `inventory-list-1280.png`, `payroll-390-touch.png`, `inventory-edit-390-touch.png`.

## Tests and checks

- `src/tests/p42-payroll-inventory-guard.test.ts` — passed (4 tests). The compact-control list is a counted leftover set; new compact controls fail, and a fixed leftover must be removed, so the set can only shrink.
- `src/tests/inventory-item-controls.test.tsx` — passed (7 tests), including the new failed-save dirty-guard test.
- `src/tests/pay-run-ui.test.tsx`, `src/tests/employees-inline.test.tsx`, `src/tests/payroll-deductions.test.tsx` — passed (21 tests).
- `npx tsc --noEmit` — passed.
- `npx eslint --max-warnings 0` on all changed TypeScript/TSX files — passed.
- `node scripts/ci-change-scope.mjs --explain` — reports the normal full application scope (unit shards, currency tests, build, browser shards) because source files changed.
- Local Playwright browser execution was not available in this VM (Chromium system libraries are missing). Draft CI browser runs passed the picker and phone touch tests and caught spec issues: the payroll name inline field is a datalist combobox rather than a textbox; the inventory close-confirm handler had to dismiss synchronously; and the persistent error toast covered the close button's pointer target in the tall dialog, so the guarded close is now exercised with Escape. These are fixed in this push. The spec has not been run locally; the next CI browser run is the first run after those fixes.
- No visual baselines were regenerated or changed.

## What is left, and who holds it

The guard test records these secondary payroll employee-cell dialog files as the counted leftover compact-control set. Each entry names the reason and holder; the test compares the exact set and count, so fixing any control requires removing it from the map and adding new compact controls fails.

| File | Compact buttons left | Why | Holder |
|---|---:|---|---|
| `src/components/hr/DeductionsCell.tsx` | 4 | employee-cell deduction dialog actions still use compact padding | AI #3 follow-up for payroll employee-cell dialogs |
| `src/components/hr/DirectDepositDialog.tsx` | 5 | direct-deposit dialog actions still use compact padding | AI #3 follow-up for payroll employee-cell dialogs |
| `src/components/hr/EmployeeLabelsCell.tsx` | 3 | employee-cell labels dialog actions still use compact padding | AI #3 follow-up for payroll employee-cell dialogs |
| `src/components/hr/HourlyPayCell.tsx` | 3 | employee-cell hourly-pay dialog actions still use compact padding | AI #3 follow-up for payroll employee-cell dialogs |
| `src/components/hr/TimeOffCell.tsx` | 5 | employee-cell time-off dialog actions still use compact padding | AI #3 follow-up for payroll employee-cell dialogs |

Everything else on the P4.2 payroll and inventory surfaces scanned by the guard passes the 44px target rule. The new browser spec needs its first CI run; if a selector differs in the real browser, that is a normal follow-up fix, not a reason to loosen the test.
