# Multi-entity and reseller customization

This guide describes capabilities present in LedgerFlow and their boundaries. A configuration is not a statutory consolidation or tax opinion; validate outputs with the entity's accountant before filing.

## Positioning and limits (plain summary)

**What LedgerFlow is good at today:**

- **Multi-entity double-entry accounting**, in two shapes: separate workspaces per company (**Path A**) or one workspace with several entities on the `world` axis (**Path B**). Each path can close periods, lock books, post intercompany transfers, report per entity and consolidate.
- **Explainable tax rules and return review:** US sales tax, Israel VAT and 19 dated rule packs. Every tax line records which rules applied, why, which rules were blocked or displaced, and the authority source. Returns are grouped by registration, so entities with different registrations get separate returns.
- **Tamper-evident close evidence:** hash-chained audit records, close checklists with sign-off, closing balance snapshots, partial unlock/re-lock and an evidence pack. The chain is tamper evidence for the records present, not proof that history is complete or immutable.

**What is limited or external — do not oversell it:**

- **Live country payroll calculation is internal/demo only.** LedgerFlow can post approved provider imports and pay runs, but it is not a production payroll calculation or filing engine.
- **Tax filing is external.** LedgerFlow calculates and reviews; filing with a tax authority is a separate step outside the product.
- **The real month-end automation rate is not measured yet.** The methodology exists in [`CLOSE_AUTOMATION_MEASUREMENT.md`](CLOSE_AUTOMATION_MEASUREMENT.md), but no live benchmark on a representative dataset has been run. Do not quote an automation percentage as a measured result.
- **Seller billing/metering is deferred on purpose.** A first accounting firm, family office or licensing partner is invoiced on a flat or tiered contract, not self-serve metering. See [`SELLER_BILLING_METERING.md`](SELLER_BILLING_METERING.md).

Entity profiles support a parent label-value relation for Path B and an optional parent workspace ID for Path A. These are informational fields: they do not grant access, establish ownership, or add a workspace to a consolidation group. Use the workspace-groups feature for actual group membership and access-aware group reporting.

## Choose the entity model

### Separate workspaces (Path A)

Use one workspace per entity when owners, billing, or access boundaries differ. `journal.intercompany` records bilateral transfers; `consolidation.verify` checks matched transfers across books. `consolidation.posteliminations` posts only matched, balanced, translated pairs, using deterministic entry IDs so retries do not duplicate them. A closed posting period refuses the post. Missing FX rates, unbalanced pairs and unsupported translations are quarantined and not posted. It fetches missing historical rates for the `asOfDate` by default (pass `fetchRates: false` to disable); rates supplied explicitly take precedence. The resolved rates are recorded in the verification audit and posting result. A fetched market rate is not a substitute for an approved accounting valuation rate. Review the preview and report before posting.

**Closing and locking Path A:** each company closes its own workspace from Month-End Close. The screen shows every company in the groups of books this workspace belongs to, with each company's close state for the chosen month, read from the same lock fields and `monthCloseState` the close itself uses. For groups of many companies, use `groups.closestatus` to view all close states for a month and `groups.closeperiod` to close selected member workspaces in one action. Every workspace is checked and authorized on its own: close role there, that workspace's drafts, that workspace's locks, and its own audit row. One refusal is reported for that workspace and does not change another.

### One workspace, several worlds (Path B)

Use a `world` axis (`isWorld: true`) when one finance team runs all books and shared workspace access is acceptable. Create one world node per entity, attach tax profiles/facts to those nodes, and tag each transaction line with its world. Per-world statements and summary elimination totals are available in the Consolidation view.

**Closing and locking Path B (per world, or the whole workspace):** in Month-End Close, choose a value under **World / Entity to close** to close, reopen or unlock that world alone; choose **Whole workspace (all worlds)** to close every world at once. The API and commands take the same optional `world` value on `period.close`, `period.reopen`, `period.unlock` and `period.relock` (legacy month routes accept `world` too). A whole-workspace lock always applies to every world; a per-world lock applies only to entries tagged with that world on the header or lines. Closing one world refuses a posting, journal commit, edit, reversal, intercompany leg or elimination touching that world, while postings to another open world succeed. A draft tagged only to another world does not block this world's close; a draft with no world tag can belong to any world and blocks every per-world close in its month. When the workspace has no world axis, a per-world close is refused with a clear message. Tests: `src/tests/multi-entity-close-lock.test.ts`.

`balanceDimensionLines` is **not** a substitute for formal consolidation eliminations: it balances each posted journal within each self-balancing dimension by creating Due From/Due To lines. It preserves each world's sub-ledger and the inter-world receivable/payable; it does not remove reciprocal income/expense or balances for consolidated external reporting. `consolidation.posteliminations` operates on separate-workspace Path A transfer pairs.

For Path B, `consolidation.postworldeliminations` (service `src/server/services/worldEliminationService.ts`, command `src/server/commands/worldEliminations.ts`) posts formal world elimination journals inside ONE workspace. It finds entries tagged on the world axis (`isWorld: true`) with lines in at least two worlds and matched reciprocal profit-and-loss lines (income in one world and an equal expense in another), then posts a balanced journal reversing those P&L lines with deterministic ids (`welim_...`). The journal carries `consolidationOnly: true`, `consolidationScope: 'world'`, `isPathBElimination: true`, the world axis id, eliminated worlds, source transaction id and effective/posting dates, so the existing `isPostable` rule keeps it out of ordinary ledgers, trial balances, exports and standalone reports (the report-level elimination remains the reporting authority). Missing or unbalanced P&L pairs are quarantined, never partially posted; closed periods refuse the post; a retry skips an existing active journal; commit-time source fingerprinting refuses a stale preview. It is distinct from self-balancing and from Path A group eliminations. Tests: `src/tests/world-eliminations.test.ts`.

## Path B: entity-specific tax identity

1. In Settings → Dimensions, create/enable the `world` axis and create a node for each legal entity. Use stable node IDs; names are labels, not identifiers.
2. In Settings → Tax profiles, select the `world` node and enter its place and applicable registrations. Profiles are stored against `dimensionId:nodeId`; `resolveSellerProfile` resolves the line's world profile and inherits only within the documented boundary (including stopping at country borders).
3. Tag invoice, bill, and transaction lines with the entity's world node. Tax resolution uses the seller profile selected by the line's world, alongside buyer place, date, tax category and exemption evidence.
4. Run the tax return by registration for the filing period. Each registration key groups its eligible lines; inspect the return and tax evidence before filing.

A profile being configured does not itself establish registration, nexus, taxability, or filing obligations. Missing or conflicting facts should be resolved rather than inferred.

### Assistant world boundary

Owners can set **Settings → AI assistant → Assistant world read boundary** to one active value on the workspace's `world` axis. This is an assistant-only boundary, not a separate authorization or RLS boundary for workspace members. With it enabled, live assistant `list_records`, `get_record`, and `search_records` return only documents whose explicit world tags resolve wholly to that value; untagged and mixed-world documents are withheld. Count results are calculated after filtering. To avoid incomplete or misleading pages, scoped lists refuse cursors and refuse scans exceeding 2,000 candidate documents. Broad reports, book questions, and other reads that cannot currently guarantee a world-only answer are refused while the boundary is enabled. Prior chat history is withheld, and durable turn-result replay is disabled to avoid resurfacing an answer produced before the boundary was enabled. Arithmetic remains available. The boundary is intentionally fail-closed and may make some assistant answers unavailable; it does not replace workspace access controls.

## Dimensions: first reseller customization

A dimension is a reporting axis (for example `property`, `department`, `location`, or `contract`); a node is one value on it. Define axes and nodes with the dimension commands or Settings UI, then tag lines. Roles are `informational`, `attributed`, or `self-balancing`. A self-balancing role adds the balancing due-to/due-from lines needed to make each value's journal balance. It does not mean that the value has its own legal ledger, lock policy, bank account, or formal consolidation.

Worked example: a real-estate operator defines `property` with nodes `building-a` and `building-b`, marks the axis self-balancing, and tags all relevant entry lines. Reports can then pivot income, expenses and balance-sheet activity by property while the workspace ledger remains the authoritative book. Add a `world` axis as well if the properties belong to distinct legal entities; configure each world node's tax profile and facts separately. Check the generated balancing lines and close reports before relying on property-level totals.

`requiredOn` can surface missing-label findings. Findings remain advisory by default. Owners/accountants can opt an axis into `enforceOnPost`; on that axis, a post is blocked if any line is unlabelled or a self-balancing value does not net to zero. The default remains advisory. Enabling enforcement is a policy change that can refuse historical workflows or system-generated postings; review all posting paths and test the buyer's configuration before promising universal enforcement.

## Provisioning and industry presets

Path B's existing scoped command surface supports `workspace.dimensionaxes` and `workspace.dimensionnode` for dimension configuration and `savedlist.taxprofiles` for the tax-profile write (`write:workspaces`, owner/accountant policy). A focused command test exercises `workspace.dimensionaxes`, `workspace.dimensionnode`, and `savedlist.taxprofiles` with a workspace-bound API-key identity, verifies the world-keyed profile is stored, and checks the audit row (`src/tests/workspace-api-commands.test.ts`). This proves the command policy and service path in the test harness, not a deployed/hosted API end-to-end flow. The seller's key must be scoped to the target workspace and the acting identity must have the required role; keep the workspace scope narrow.

Path A has `workspace.apicreate`, a person-scoped developer API command. Its tests prove that an unscoped API-key identity can create a workspace while a workspace-scoped key is refused (`src/tests/workspace-api-commands.test.ts`).

The seller-key Path A flow is now `seller.provisionclient` (service `src/server/services/sellerProvisioningService.ts`): an owner or a workspace-scoped API key with `write:workspaces` for the seller workspace creates an independent client book owned by the seller, optionally adds it to a group the seller owns that already contains the seller workspace, records `provisionedBySeller` provenance and audits `SELLER_CLIENT_PROVISIONED`. It never sets a plan, price, charge, subscription or client user. See [`SELLER_PROVISIONING.md`](SELLER_PROVISIONING.md) and `src/tests/seller-billing-commands.test.ts`.

The setup screen (`src/components/onboarding/SetupWizard.tsx`, `SetupChoices.tsx`) asks two separate questions. **What kind of business?** takes as many answers as fit and only suggests accounts, labels and modules. **What do you want separate numbers for?** offers every label (company, location, department, project, client, brand, sales channel, region, vehicle, property, fund, program, cost code) and the person's own words, for every kind of business; the person can type the names they already have, and choose which labels need their own balance sheet. Several kinds of business give one merged chart of accounts (`src/lib/templateMerge.ts`). Setup saves the labels with `workspace.dimensionaxes`, the names with `workspace.dimensionnode` and the kinds with `workspace.settings`. It creates **no** tax profiles or registrations, legal facts, auto-categorization rules or sample values. The three blueprints in `src/lib/multiEntityBlueprints.ts` remain for the `scripts/multi-entity-blueprints.ts` command. Tests: `src/tests/business-presets.test.tsx`, `setup-wizard.test.tsx`, `templates.test.ts`. Tax registrations still require the owner to enter real values in Settings → Tax profiles.

## Seller billing and metering: deferred on purpose

**Decision (December 2026): do not build seller-side self-serve per-seat/per-world metering now.** A first accounting firm, family office or licensing partner will be invoiced on a flat or tiered contract, not by self-serve metering. The earlier metering library, snapshots, commands and schedule remain in the repo as an optional foundation, but no price, charge or invoice-from-metering flow is enabled and this pass adds none. See [`SELLER_BILLING_METERING.md`](SELLER_BILLING_METERING.md).

## 15+ entity group dashboard and bulk operations (Path A)

`src/server/services/groupDashboardService.ts` + `GET /api/v1/reports/group-dashboard` + `src/components/reporting/GroupDashboardView.tsx` provide a read-only group dashboard over the existing group summary for up to **50 entities** (covering 15+ entity groups), with entity identity, totals, eliminations, intercompany status, each workspace's close status for the month and warnings. See [`MULTI_ENTITY_GROUP_DASHBOARD.md`](MULTI_ENTITY_GROUP_DASHBOARD.md).

Bulk cross-workspace close operations are person-scoped commands (service `src/server/services/groupBulkService.ts`):

- `groups.closestatus` — read each member workspace's close state for a month, with what the caller may close; members the caller cannot open are counted as not open and their names stay hidden.
- `groups.closeperiod` — soft- or hard-close a month across selected member workspaces of a group. Each workspace runs the same authoritative `closePeriod` check (role there, drafts, locks) and writes its own audit row. Refusals are isolated per workspace. Tests: `src/tests/multi-entity-close-lock.test.ts` (18-workspace group).

## Status after this batch (#1319)

Implemented with tests and docs:

- Per-world close/reopen/unlock/re-lock for Path B, with whole-workspace close still available (`src/lib/periodLock.ts`, `src/server/services/periodCloseService.ts`, `src/components/ledger/MonthEndCloseView.tsx`, `GroupCloseStatus.tsx`).
- Posted Path B world eliminations (`consolidation.postworldeliminations`) and Path A eliminations (`consolidation.posteliminations`).
- 50-entity group dashboard with close status and bulk group close/status commands.
- Workspace-scoped seller API-key Path A client provisioning (`seller.provisionclient`).
- Seller billing/metering marked deferred on purpose; no metering built in this pass.
- Month-end automation measurement methodology and honest no-representative-data doc (`docs/CLOSE_AUTOMATION_MEASUREMENT.md`); the real rate is not measured yet.
- Positioning and limits revised above: explainable tax rules/return review, US sales tax + Israel VAT + 19 rule packs, tamper-evident close evidence; live country payroll calculation is internal/demo only, tax filing is external.

Still open or owner decisions:

- Seller rates/units/seat policy (deferred with the flat/tiered-contract decision).
- Applying any seller-billing migration or enabling any later invoice-saving/charge step.
- Issue #1470 remains open.
