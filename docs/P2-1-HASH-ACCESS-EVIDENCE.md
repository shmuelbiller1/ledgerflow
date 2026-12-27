# P2.1 Hash Access Fault: Evidence

**Cause, in one line:** the hash was read and set as `activeTab` in `src/stores/useUIStore.ts:53` and `src/stores/useUIStore.ts:581-583` (first load and `hashchange`), and `MainViewSwitcher` at `src/components/layout/MainViewSwitcher.tsx:22` rendered `VIEW_COMPONENTS[activeTab]` without an access check, so typed or pasted hashes bypassed the menu's `isTabVisible` rule.

## What changed

- The one access rule is in `src/areas/platform/domain/pageAccess.ts` (`checkPageAccess`, `checkNewRecordAccess`, `pageAccessMessage`), with the screen index in `src/areas/platform/domain/screenAccess.ts` (`SCREEN_ACCESS_IDS`, `OWNER_ONLY_SCREEN_IDS`, `DEVELOPER_ONLY_SCREEN_IDS`, `SCREEN_MODULE_TABS`). These are the existing rule and index from the open navigation-visibility branch, not a second rule.
- The one guard is in `src/components/layout/MainViewSwitcher.tsx:42-48`. Every way in ends at `MainViewSwitcher`; it checks the tab and any new-record request before the screen component mounts. If refused, it renders the not-allowed panel (`role="alert"`) and never mounts the screen, so no data flashes. No screen has its own copy of the check.
- The guard uses the same owner flag as the existing menu and search code: `isAdmin` (Sidebar, AllToolsMenu, BookmarksGroup, ModuleSubNav, featureCatalog). A viewer or an accountant cannot open `system-command-center`; a platform admin can.
- Localized refusal text is in `src/locales/areas/page-access.ts` and `src/locales/{en,es,he}/page-access.json`.
- `src/tests/workspace-switch-remount.test.tsx` now uses the registered `dashboard` tab instead of an unregistered test tab, so the access rule is not weakened for a test. `e2e/final-queue-visual.spec.ts` now expects the not-allowed alert for the guest Admin Panel route.

## Each way in and the test that proves it

All tests are in `src/tests/hash-access.test.tsx`. Each test checks the refused role sees the not-allowed panel and no screen component, and the role that may open it still gets the screen.

| Way in | Test | Refused case | Allowed case |
|---|---|---|---|
| Typed hash or address bar | `typed hash and address bar: a switched-off module stays closed, and opens when the module is on` | Owner, module `payroll` off: alert, payroll not mounted | Owner, `payroll` on: payroll mounts |
| Owner-only typed hash (`system-command-center`) | `typed hash and address bar: owner-only Admin Panel refuses a viewer and an accountant, and opens for a platform admin` | Viewer and accountant: alert, Admin Panel not mounted | Platform admin (`isAdmin`): Admin Panel mounts |
| Saved or pasted link (first load) | `saved or pasted link first load: a module-off screen is not mounted; the same link opens when the module is on` | Owner, `#payroll` with module off: alert, payroll not mounted | Owner, `#payroll` with module on: payroll mounts |
| Alt+1 to 9 | `Alt+1 to 9: a pin to a module-off screen is refused; the pin opens when the module is on` | Owner, Alt+1 to pinned `inventory` with module off: alert, inventory not mounted | Owner, module on: inventory mounts |
| Pin | `pin button: a pin to a module-off screen is refused; the pin opens when the module is on` | Owner clicks pinned `budgets` with module off: alert, budgets not mounted | Owner, module on: budgets mounts |
| Bookmark | `action bookmark: a viewer is refused; an owner gets the screen` | Viewer opens the `newInvoice` bookmark: alert, sales not mounted | Owner opens it: sales mounts |
| Command palette | `command palette: a result on a switched-off module is refused; the same result opens when the module is on` | Owner opens `SKU-500` with `inventory` off: alert, inventory not mounted | Owner, module on: inventory mounts |
| Back and forward | `back and forward: a forbidden hash shows the refusal, and going back opens the allowed screen again` | `#payroll` with module off: alert, glossary gone | Back to `#glossary`: glossary opens, alert gone |

`the screen index matches the registry and module map` checks that `SCREEN_ACCESS_IDS`, owner/developer flags and module tabs match `SCREEN_TABS_REGISTRY` and `moduleOfTab`.

## CI fixes
- Removed the unused `currentPageAccessContext`, `checkRecordAccess` and `checkHashAccess` exports from `src/areas/platform/domain/pageAccess.ts`; the one render gate uses `checkPageAccess` and `checkNewRecordAccess` directly. This fixes the dead-export gate in the unit, time-zone, currency and coverage jobs.
- `e2e/registry-smoke.spec.ts` no longer opens `system-command-center` as a guest: it now checks that a guest sees the not-allowed alert and the owner-only screen does not mount. This fixes Browser shard 3 and the E2E smoke gate.

## What was not covered

- No browser or end-to-end run was made locally. `e2e/final-queue-visual.spec.ts` was updated for the new refusal but not run.
- No database is involved in this page-access guard.
- The broader menu/search behavior and the separate open navigation-visibility branch are not changed here.
