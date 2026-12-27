# P2.1 and P2.2 (OPEN-162, OPEN-163): Evidence

## Box text in #1333

**P2.1 (OPEN-162):** Inventory actual user-facing features from APP_TABS, report/settings registries, module definitions, help, existing screen actions and command metadata. Include enabled/disabled module status, roles, business types, direct routes/subpages and actions; distinguish implemented, partial, unavailable and internal-only commands.

Reconciliation leftover: *no inventory of actions, roles, business types or disabled-module status as a catalog*.

**P2.2 (OPEN-163):** Establish a shared customer-facing feature catalog derived from existing registries (no divergent source of truth). Every entry has stable ID, English/Hebrew names, synonyms, user-language description, business area, destination/action, availability and permission metadata.

Reconciliation leftover: *no stable IDs per feature, descriptions, Hebrew names for every entry, or availability reasons*.

## Shared rules and changes

- **One catalog:** `src/lib/featureCatalog.ts` derives every entry from `pageIndex`, the screen/report/settings registries, module definitions, `FEATURE_ACTION_SPECS` and the locale table. It no longer keeps a second destination/label list.
- **Shared actions:** `src/lib/featureActions.ts` now holds all 17 `FEATURE_ACTION_SPECS` (including `newEstimate`, `newPurchaseOrder` and `newExpenseClaim` matching every `NEW_RECORD_TABS` creation type), their destinations, edit needs, permissions and runner. The duplicate `RECORD_ACTIONS` / `PAGE_ACTIONS` maps were removed.
- **Shared metadata:** every catalog entry has a stable ID (`page:`, `module:` or `action:`), English/Hebrew/ Spanish names, non-empty synonyms, descriptions from registry `help`/`helpHe`, business area, destination route/page/action, `availability` + `availabilityReason`, `moduleId` + `moduleEnabled`, `businessTypes` and structured `permission` metadata. Hebrew report/settings names use localized prefixes; disabled-module labels are bilingual.
- **P2.1 inventory:** `src/areas/platform/domain/featureInventory.ts` inventories screens, reports, settings, modules, actions, analytical lenses, palette commands (`SYSTEM_COMMANDS`) and server manifest commands (`COMMAND_MANIFEST`). Each entry carries labels, descriptions, area, direct route/destination, roles, business types, availability reason, module status and help where the screen has it. Run `npx tsx scripts/feature-inventory.ts` to print the inventory summary and entries as JSON.
- **P2.1 inventory entry point:** `scripts/feature-inventory.ts` is the hand-run reader for the inventory; it keeps the domain module reachable in the repository import graph.
- **Command classification in one place:** palette commands with English + Hebrew names and a known action are `implemented`, a missing language name is `partial`, and a missing/unknown action is `unavailable`; manifest-only server commands are `internal-only`. Only `accept-invite` is an internal route outside the catalog.
- **Guard test:** `src/tests/p2-feature-catalog-inventory.test.ts` fails when a new screen, report, settings tab, module, action or command is missing from the catalog/inventory or lacks required metadata. Today's leftovers are asserted as exact sets that may only shrink: all missing-metadata arrays are `[]`; partial/unavailable/unimplemented palette commands are `[]`; non-internal manifest commands are `[]`; internal non-command routes are `['page:accept-invite']`.
- **Search compatibility:** `src/config/pageIndex.ts` maps the new required catalog fields for `searchPages`; `src/lib/featureSearch.ts` ranks a page before an action on equal score so a misspelt everyday word (for example “estimtes”) still leads to the page. Existing tests were tightened, not weakened (`page-search` now selects the exact Branding page label).

### Current inventory counts

With all modules enabled and owner/developer view: **254** customer-facing catalog entries (35 accounting, 4 banking, 8 sales, 9 purchases, 152 reports, 46 settings). The P2.1 inventory has **561** entries:

- 60 screens (59 implemented, 1 internal-only `page:accept-invite`)
- 149 reports, 36 settings, 13 modules
- 17 feature actions centralized; 12 appear as `action` entries and 5 are page-kind actions represented on their screen entries
- 291 commands: 16 implemented palette commands and 275 internal-only manifest commands

All 561 entries carry labels, roles, business types, route/destination, area and availability reason.

### Locale table

`src/locales/{en,he,es}/feature-search.json` received matching keys in the same order: `availability.available`, `availability.internalOnly`, `module.offLabel`, `guidance.editRole`, and the name/description/synonyms keys for the three new actions (170 keys each). Hebrew text stays in the table; the Hebrew-in-code ratchet did not rise.

## Tests run

- `node --import tsx --test src/tests/p2-feature-catalog-inventory.test.ts src/tests/i18n-table.test.ts src/tests/feature-search.test.ts src/tests/page-search.test.tsx src/tests/feature-search-ui.test.tsx` — **46 passed**.
- `node --import tsx --test src/tests/palette-reachability-guard.test.tsx src/tests/easy-start-navigation.test.tsx` — **25 passed**.
- `node --import tsx --test src/tests/p2-feature-catalog-inventory.test.ts` after moving the inventory module — **7 passed**.
- `npx tsc --noEmit` — passed.
- `npx eslint --max-warnings 0 src/config/pageIndex.ts src/lib/featureActions.ts src/lib/featureCatalog.ts src/areas/platform/domain/featureInventory.ts src/lib/featureSearch.ts src/tests/feature-search.test.ts src/tests/page-search.test.tsx src/tests/p2-feature-catalog-inventory.test.ts` — passed with 0 warnings.
- `scripts/ci-change-scope.mjs --explain` (draft tier, including new files) — passed: changed-area unit tests and build run; docs-only/browser shards skip as expected.

## What is left and who holds it

- **Box acceptance and closing:** both boxes remain unticked and the open-registry entries remain `PARTIAL`; **AI #1** holds review, acceptance and any closing action. This PR changes no boxes, does not merge and resolves no threads.
- **275 internal-only server manifest commands:** they stay `internal-only` in the customer inventory until a customer surface maps them; **command/API owners** hold any future customer mapping. The guard test prevents them silently becoming partial or unavailable in the meantime.
- **`page:accept-invite`:** the invite-link route is intentionally outside the customer catalog and stays the single internal non-command route; **invite-flow owner** holds it.
- **Spanish help prose:** Spanish labels/synonyms/descriptions are present, but screen help falls back to English because the registries currently provide only English and Hebrew help (`help`/`helpHe`); **i18n/content owner** holds Spanish help translations if required. P2.2's required English/Hebrew names and descriptions are complete.
- **No browser visual run:** these changes are registry/component/unit tested, not visually reviewed in Chromium or Hebrew RTL; **AI #1 / browser gate** holds visual confirmation.
