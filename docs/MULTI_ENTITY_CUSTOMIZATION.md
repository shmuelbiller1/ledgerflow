# Multi-entity and reseller customization

This guide describes capabilities present in LedgerFlow and their boundaries. A configuration is not a statutory consolidation or tax opinion; validate outputs with the entity's accountant before filing.

Entity profiles now support a parent label-value relation for Path B and an optional parent workspace ID for Path A. These are informational fields: they do not grant access, establish ownership, or add a workspace to a consolidation group. Use the workspace-groups feature for actual group membership and access-aware group reporting.

## Choose the entity model

### Separate workspaces (Path A)
Use one workspace per entity when owners, billing, or access boundaries differ. `journal.intercompany` records bilateral transfers; `consolidation.verify` checks matched transfers across books. The new `consolidation.posteliminations` command posts only matched, balanced, translated pairs, using deterministic entry IDs so retries do not duplicate them. A closed posting period refuses the post. Missing FX rates, unbalanced pairs and unsupported translations are quarantined and not posted. It fetches missing historical rates for the `asOfDate` by default (pass `fetchRates: false` to disable); rates supplied explicitly take precedence. The resolved rates are recorded in the verification audit and posting result. A fetched market rate is not a substitute for an approved accounting valuation rate. Review the preview and report before posting.

### One workspace, several worlds (Path B)
Use a `world` axis (`isWorld: true`) when one finance team runs all books and shared workspace access is acceptable. Create one world node per entity, attach tax profiles/facts to those nodes, and tag each transaction line with its world. Per-world statements and summary elimination totals are available in the Consolidation view.

`balanceDimensionLines` is **not** a substitute for formal consolidation eliminations: it balances each posted journal within each self-balancing dimension by creating Due From/Due To lines. It preserves each world's sub-ledger and the inter-world receivable/payable; it does not remove reciprocal income/expense or balances for consolidated external reporting. `consolidation.posteliminations` operates on separate-workspace Path A transfer pairs.

For Path B, `consolidation.postworldeliminations` (service `src/server/services/worldEliminationService.ts`, command `src/server/commands/worldEliminations.ts`) now posts formal world elimination journals inside ONE workspace. It finds entries tagged on the world axis (`isWorld: true`) with lines in at least two worlds and matched reciprocal profit-and-loss lines (income in one world and an equal expense in another), then posts a balanced journal reversing those P&L lines with deterministic ids (`welim_...`). The journal carries `consolidationOnly: true`, `consolidationScope: 'world'`, `isPathBElimination: true`, the world axis id, eliminated worlds, source transaction id and effective/posting dates, so the existing `isPostable` rule keeps it out of ordinary ledgers, trial balances, exports and standalone reports (the report-level elimination remains the reporting authority). Missing or unbalanced P&L pairs are quarantined, never partially posted; closed periods refuse the post; a retry skips an existing active journal; commit-time source fingerprinting refuses a stale preview. It is distinct from self-balancing and from Path A group eliminations. Tests: `src/tests/world-eliminations.test.ts`.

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

The onboarding wizard offers chart templates and dimension-axis presets, including real-estate, multi-brand e-commerce and regional-distributor charts/axes. It also offers an optional **multi-entity blueprint** section (`src/lib/multiEntityBlueprints.ts`, wired in `src/components/onboarding/SetupWizard.tsx`): the owner picks a blueprint, sees its axes, sample values and setup notes, and the wizard saves the axes with `workspace.dimensionaxes` and the sample values with `workspace.dimensionnodes`. The preset does **not** create tax profiles or registrations, legal-entity facts, auto-categorization rules, or enable extensions; the sample values are named “Replace with …” and the UI says real tax/legal details must be added before posting. Component and command-input tests are in `src/tests/multi-entity-blueprint-ui.test.tsx` and `src/tests/multi-entity-blueprints.test.ts`. Tax registrations still require the owner to enter real values in Settings → Tax profiles.

## Seller billing and metering foundation

`src/lib/sellerBilling.ts` provides pure metering for a seller's separate client workspaces (Path A) and builds a draft invoice in the main `Invoice` model shape from caller-supplied rates. Path B world values are counted for visibility only and are not extra books. Durable metering snapshots (`sellerBillingRuns` table), commands (`seller.saveplan`, `seller.meteringpreview`, `seller.meteringrun`), routes, the `SellerBillingPanel` screen and the daily `runDailySellerMetering` job now exist; no prices are chosen and no invoice is saved, sent or charged. See [`SELLER_BILLING_METERING.md`](SELLER_BILLING_METERING.md) for units, limitations and owner decisions.

## 15-entity group dashboard

`src/server/services/groupDashboardService.ts` + `GET /api/v1/reports/group-dashboard` +
`src/components/reporting/GroupDashboardView.tsx` provide a read-only group dashboard over the
existing group summary for up to 15 entities, with entity identity, totals, eliminations,
intercompany status and warnings. See [`MULTI_ENTITY_GROUP_DASHBOARD.md`](MULTI_ENTITY_GROUP_DASHBOARD.md).

## Status after this batch (#1319)

Implemented with tests and docs:

- Posted Path B world eliminations (`consolidation.postworldeliminations`).
- Workspace-scoped seller API-key Path A client provisioning (`seller.provisionclient`).
- Read-only 15-entity group dashboard (refuses 16+ with a clear message to use Group Summary).
- Seller billing production records (`sellerBillingRuns` migration), commands, routes, UI panel
  and daily schedule (`runDailySellerMetering`), with no prices or charges chosen.
- Month-end automation measurement lib/service/script and honest no-representative-data doc
  (`docs/CLOSE_AUTOMATION_MEASUREMENT.md`).

Still owner decisions: seller rates/units/seat policy, schedule auto-run policy, applying the
migration in production, and whether any later invoice-save/charge step is enabled.
