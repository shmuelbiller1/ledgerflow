# P2.1 closing evidence note

Evidence for Shmuel to check. This note does not close #1470, does not tick any box in #1470 or
#1333, and changes no app code.

P2.1 (OPEN-162) is on the master list **#1333**, under P2. The H09 tracker #1470 has no P2.1 row.
The row in #1333 says: "Inventory actual user-facing features from APP_TABS, report/settings
registries, module definitions, help, existing screen actions and command metadata. Include
enabled/disabled module status, roles, business types, direct routes/subpages and actions;
distinguish implemented, partial, unavailable and internal-only commands."

Code read: open PR #1869, head `40978467a`, branch `ai3/p22-feature-catalog` (commits `9b3f589fc`
and `62418f159`), and current `main` `463d64960`.

## Short answer

The four parts live in one catalog, `src/lib/featureCatalog.ts` (with its types in
`src/lib/featureSearch.ts`), **on PR #1869**. PR #1869 is open, not merged.

On current `main` `463d64960`, `featureCatalog` returns 250 entries, but 0 entries have
`permissions`, `availabilityReason` or `businessTypes`. The main catalog has stable IDs, page and
action destinations, `availability` values for module-off, permission-limited and developer-only,
and 13 hand-written action specs. It does not yet have the roles metadata, business types
metadata, or structured availability reasons. So P2.1 is not complete on `main`.

On PR #1869 head, all four parts are present on the same entries. There are still limits, listed
under each part and in "What is weak or missing". Do not read this note as proof that every
screen action or every command is in the catalog.

## Where each part lives

### 1. Actions

- **Where:** `src/lib/featureCatalog.ts` (`ACTION_SPECS`, `actionToFeature`) writes
  `FeatureEntry.actionId`, `kind` (`page` or `action`), `page`, `permissions.needsEdit`,
  `availability`, `availabilityReason` and `guidancePage`. The action ID type is
  `FeatureActionId` in `src/lib/featureSearch.ts`. Destinations and bookmark IDs are in
  `src/lib/featureActions.ts` (`RECORD_ACTIONS`, `PAGE_ACTIONS`, `actionDestinationTab`,
  `FEATURE_ACTION_IDS`). Page entries come from `src/config/pageIndex.ts`, fed by `APP_TABS`,
  `REPORT_TABS_REGISTRY`, `SETTINGS_TABS_REGISTRY` and `SCREEN_TABS_REGISTRY` in
  `src/config/registry.tsx`.
- **Added by:** base catalog and `ACTION_SPECS` came with #1580 (`e62330f00`, on `main`).
  Permission metadata and availability reasons on actions came with #1869 (`9b3f589fc`).
- **Test that proves it:** `src/tests/feature-catalog-p22.test.ts` — "every entry carries
  permission metadata and a destination the registry knows" checks every available `actionId`
  destination with `actionDestinationTab`; "every entry has a stable id, and ids are unique and do
  not change with language or role" checks the `action:<name>` ID pattern.
  `src/tests/feature-search.test.ts` — "ordinary features sit in logical business areas and every
  destination is registered" checks the action areas (`newInvoice`, `newBill`, `reconcile`,
  `newCustomer`, `newVendor`).
- **What is weak or missing:** the action inventory is 13 hand-written `ACTION_SPECS`, of which 8
  have `kind: 'action'` and 5 have `kind: 'page'` with an `actionId`. It is not derived from
  command metadata and does not list every screen action. There is no field for implemented,
  partial, unavailable and internal-only commands: `availability` only says whether a person can
  use the entry here. Left: decide that scope, or connect the action list to the command registry;
  add an implementation-status field if P2.1 requires one.

### 2. Roles

- **Where:** `FeaturePermissions` in `src/lib/featureSearch.ts` has `roles`, `ownerOnly`,
  `developerOnly`, `needsEdit` and `businessTypes`; every `FeatureEntry` has `permissions`.
  `FeatureAvailabilityReason.requiredRoles` carries the roles for a `role-missing` reason.
  `src/lib/featureCatalog.ts` builds these in `tabPermissions`, `modulePermissions`,
  `actionPermissions`, `actionAvailability`, `availabilityReasonFor` and `actionReason`, using
  `requiresOwner` / `developerOnly` from the registry and `CAN_EDIT_ROLES` in the catalog.
  Click-time checks are in `src/lib/featureActions.ts` (`featureRoleCanEdit`, `canUseFeature`).
- **Added by:** #1869 (`9b3f589fc`); module-off permissions fixed in #1869 (`62418f159`). Combined
  role/module/owner gating tests already existed from #1580 (`e62330f00`) in
  `src/tests/feature-search.test.ts`.
- **Test that proves it:** `src/tests/feature-catalog-p22.test.ts` — "every entry carries
  permission metadata and a destination the registry knows", "every off entry has an availability
  reason that matches its availability", "a reason code cannot conflict with another reason or
  with the permission metadata". `src/tests/feature-search.test.ts` — "a viewer sees create
  actions as permission-limited and cannot use them at click time" and "owner-only screens are
  named as permission-limited for other people instead of disappearing".
- **What is weak or missing:** only 9 of 250 full entries have non-null `roles`: 1 owner-only page
  (`page:system-command-center`) and 8 edit actions (`newInvoice`, `newBill`, `newCustomer`,
  `newVendor`, `journalEntry`, `recordExpense`, `importBank`, `bringBooks`). The other 241 have
  `roles: null` ("every signed-in role may"), so the catalog does not hold a per-role list for
  viewing other pages. `needsEdit` is true only on those 8 actions, not on pages that contain
  editing. `featureRoleCanEdit(role)` is `role !== 'viewer'`, so `null` or `undefined` passes as
  allowed to edit even though the catalog lists `['owner', 'accountant', 'bookkeeper']`; the tests
  use `owner` and `viewer`, so they do not cover a missing role. Left: take view/edit roles from
  the real policy for every entry, and decide whether a missing role must fail closed.

### 3. Business types

- **Where:** `FeaturePermissions.businessTypes` and
  `FeatureAvailabilityReason.businessTypes` in `src/lib/featureSearch.ts`;
  `FeatureAvailability` includes `business-type` and `FeatureAvailabilityReasonCode` includes
  `business-type`. `FeatureCatalogOptions.businessType` in `src/lib/featureCatalog.ts` is read by
  `pageAvailability` and reported by `availabilityReasonFor`; `tabPermissions` and
  `modulePermissions` copy registry `businessTypes`. The values come from `navigationFor`,
  `RELEVANT`, `isAdvanced` and `businessTypes` in `src/config/businessNavigation.ts` and
  `src/config/registry.tsx`.
- **Added by:** #1869 (`9b3f589fc`).
- **Test that proves it:** `src/tests/feature-catalog-p22.test.ts` — "a business type that a
  feature does not suit is reported as availability reason" checks `page:inventory` is
  `business-type` for `service` and `available` for `retail`; "a reason code cannot conflict with
  another reason or with the permission metadata" checks `businessTypes` on the reason match
  `permissions.businessTypes`; "every entry carries permission metadata and a destination the
  registry knows" checks every entry has a non-empty `businessTypes` list.
- **What is weak or missing:** 244 of 250 full entries are wildcard `['*']`; only 6 pages carry a
  specific list (`intercompany`, `time`, `purchase-orders`, `inventory`, `payroll`, `projects`).
  All actions are `['*']`. No app caller passes `businessType` to `featureCatalog`: the callers in
  `FeedbackWidget`, `StartHerePanel`, `AllToolsMenu`, `FeatureSearchResults`, `MostUsedGroup`,
  `BookmarksGroup`, `CommandPalette`, `Copilot` and `pageIndex.ts` pass language, modules,
  developer mode, owner and role only. Tests pass `businessType` directly, so the field works
  when called but the app does not currently mark a business-type mismatch in its screens. These
  values are presentation recommendations, not an access policy. Left: pass the current
  workspace's business type from the callers, and decide whether actions need specific types.

### 4. Disabled module status

- **Where:** `src/lib/modules.ts` owns `MODULES`, `moduleOfTab` and `isModuleOn`.
  `src/config/pageIndex.ts` turns each switched-off module into a disabled-module page entry.
  `FeatureAvailability` has `'module-off'`; `FeatureAvailabilityReason` has `code:
  'module-disabled'`, `moduleId` and `guidancePage`; `FeatureEntry` has `disabledModuleId` and
  `availabilityReason` (`src/lib/featureSearch.ts`). `src/lib/featureCatalog.ts` fills these in
  `disabledModuleFeature`, `modulePermissions`, `availabilityReasonFor`, `actionAvailability` and
  `actionReason`.
- **Added by:** the base `module-off` availability and `disabledModuleId` came with #1580
  (`e62330f00`). Structured `availabilityReason` with `module-disabled` and `moduleId`, Hebrew
  labels/descriptions, and module permissions came with #1869 (`9b3f589fc`); #1869 (`62418f159`)
  fixed module-off permissions to come from the module's tabs, not from the fact that it is off.
- **Test that proves it:** `src/tests/feature-catalog-p22.test.ts` — "a switched-off module keeps
  a Hebrew name, description and an availability reason" checks `module:payroll` with
  `modules: { payroll: false }` has `availability: 'module-off'`, reason code `module-disabled`,
  `moduleId: 'payroll'`, guidance `{ tab: 'settings', sub: 'modules' }` and non-owner-only
  permissions; "every off entry has an availability reason that matches its availability" checks
  the module-off reason; "a reason code cannot conflict..." checks module-off permissions against
  the module's tabs. `src/tests/feature-search.test.ts` — "a switched-off module is explained as
  turn-on, not missing" checks `module:payroll` and `action:estimateToInvoice` when modules are
  off, and `canUseFeature` returns false.
- **What is weak or missing:** disabled-module entries appear only when the caller passes
  `modules`; with `modules` omitted, the catalog treats every module as on. In the full catalog
  below, `availability: 'module-off'` is 0, while `action:estimateToInvoice` still has
  `disabledModuleId: 'estimates'` because that field is copied from the action spec even when the
  module is on. A reader must check `availability === 'module-off'` or
  `availabilityReason.code === 'module-disabled'`, not `disabledModuleId` alone. The catalog
  length changes with the options: 250 with no modules off, 251 with all 13 modules off, because
  module tabs are replaced by `module:<id>` entries. Left: document that `disabledModuleId` is an
  origin field, not the off state, and keep callers passing the workspace `modules` map.

## Counts on this machine

Counted on PR #1869 head `40978467a` with a small Node script over `featureCatalog` (English,
Hebrew and Spanish text tables registered), and on current `main` `463d64960` with the same
options. The option sets are named because the catalog is context-dependent.

**Full catalog** — `featureCatalog({ language: 'en', isOwner: true, developerMode: true, role:
'owner' })`:

| Measure | Count |
|---|---|
| Total entries | 250 |
| `kind: 'page'` / `kind: 'action'` | 242 / 8 |
| Entries with `actionId` / with `page` | 13 / 242 |
| `labels`, `descriptions`, `synonyms` filled in both `en` and `he` | 250 each |
| Entries with `permissions` | 250 |
| `permissions.roles` non-null | 9 |
| `permissions.ownerOnly` / `developerOnly` / `needsEdit` | 1 / 0 / 8 |
| `permissions.businessTypes` non-empty | 250 |
| `businessTypes` wildcard `['*']` / specific list | 244 / 6 |
| `availability: 'module-off'` | 0 |
| `disabledModuleId` present | 1 (`action:estimateToInvoice`, still available) |
| `availabilityReason` non-null | 0 |
| `guidancePage` present | 0 |

The 6 specific business-type pages are `page:intercompany`, `page:time`, `page:purchase-orders`,
`page:inventory`, `page:payroll` and `page:projects`.

**Limited catalog** — `featureCatalog({ language: 'en', isOwner: false, role: 'viewer',
developerMode: false, modules: { payroll: false }, businessType: 'service' })`:

| Measure | Count |
|---|---|
| Total entries | 250 |
| `available` / `permission-limited` / `business-type` / `module-off` | 237 / 9 / 3 / 1 |
| `availabilityReason` non-null | 13 (9 `role-missing`, 3 `business-type`, 1 `module-disabled`) |
| `guidancePage` present | 1 |
| `business-type` pages | `page:intercompany`, `page:purchase-orders`, `page:inventory` |
| `module-off` entry | `module:payroll` |

**All modules off** — `featureCatalog({ language: 'en', isOwner: true, role: 'owner', modules:
all 13 modules false, businessType: 'service' })`:

| Measure | Count |
|---|---|
| Total entries | 251 |
| `module-off` entries | 14 (13 `module:*` entries plus `action:estimateToInvoice`) |
| `availabilityReason` with code `module-disabled` | 14 |
| `guidancePage` present | 14 |

**Current `main` `463d64960`** — same full options:

| Measure | Count |
|---|---|
| Total entries | 250 |
| Entries with `actionId` | 13 |
| Entries with `permissions` | 0 |
| Entries with `availabilityReason` | 0 |
| Entries with `permissions.businessTypes` | 0 |

**Test run:** `src/tests/feature-catalog-p22.test.ts` on PR #1869 head `40978467a`: 8 tests run,
8 pass, 0 fail, on this machine. That test proves the fields and the four reason paths. It does
not prove the action inventory is complete or that callers pass `businessType`.

## What is weak or missing — plain list

- **Unmerged:** all four parts together exist on PR #1869, not on `main`. `main` has 250 catalog
  entries without `permissions`, `businessTypes` or `availabilityReason`.
- **Actions are partial:** 13 hand-written specs, 8 of them `kind: 'action'`, no command metadata
  and no implemented/partial/unavailable/internal-only status.
- **Roles are partial:** 9 entries name roles; 241 have `roles: null`; `needsEdit` is action-only;
  a missing role passes `featureRoleCanEdit` because the check is `role !== 'viewer'`.
- **Business types are metadata only today:** 6 pages have specific types; no app caller passes
  `businessType` to the catalog, so screens do not use this part yet.
- **Module status needs the `modules` option:** with no `modules` map the catalog shows no
  `module-off` entries; `disabledModuleId` is set on `action:estimateToInvoice` even while its
  module is on, so use `availability === 'module-off'` or the reason code.

No box in #1470, #1333 or #1620 was ticked by this note.
