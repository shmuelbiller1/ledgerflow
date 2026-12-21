# Seller billing and metering foundation (#1319 Phase 2)

_Status: foundation built. This document chooses no price, no charge and no unit policy; those remain
owner decisions listed at the end._

## What exists now

- `src/lib/sellerBilling.ts` is a pure library for a seller who runs books for other businesses
  (Path A: one workspace per client book). It has three parts:
  - `meterSellerUsage(workspaces, seatBasis)` counts active independent books, active seat
    assignments, distinct people, and — for transparency only — Path B workspaces and their world
    values. Archived workspaces are excluded. It reads explicit workspace records, not a stored
    `clientCount` or other stale counter.
  - `computeSellerCharges(workspaces, plan)` applies a **caller-supplied** rate plan: flat per-book
    fee, marginal book tiers, per-seat fee with included seats per book, and an optional tax
    percent. A plan with no rates is refused rather than defaulted. No currency conversion is done.
  - `buildSellerInvoiceDraft(input)` returns a draft in the main `Invoice` model shape, using the
    same `lineAmountCents` and `documentTotals`/`customRateCode` tax rules as the invoice form. It
    sets `taxVersion: 2`, `amountCents` (total owed), `taxAmountCents`, `lineSumCents`, and items.
    Saving, numbering and posting still go through the normal invoice command.
- Path B (`world` axis values inside one workspace) is **not** a separate subscribed book. One
  workspace with many world values counts as one book. World-value counts are shown but never
  billed by this library.
- Tests: `src/tests/seller-billing.test.ts` has hand-worked figures in KWD (3-decimal fils) and JPY
  (whole yen), tier arithmetic, archived/Path B exclusion, seat rules, no-tax, and fail-closed
  cases.

## Unit options (owner decision)

The issue lists three possible units. The library supports the mechanics of all three, but the
owner chooses the sold unit and price:

1. **Flat per independent book** (`perBookMinor`): one monthly fee for each Path A workspace.
2. **Per seat** (`perSeatMinor`, `includedSeatsPerBook`, `seatBasis`): fee for active people, either
   as a seat assignment in each book (`per_workspace_seat`, default) or once per person across the
   seller's books (`distinct_person`). The chosen rule must be stated in the seller's terms because
   one person in several books can otherwise be counted differently.
3. **Tiered by independent book** (`bookTiers`): marginal brackets by book count. The last bracket
   must have `upTo: null` so no book is silently unpriced.

Pricing, billing currency, included seats, whether tax applies and who collects it are **not**
chosen here.

## Metering boundaries and known limitations

- Metering is over the workspace records passed in by the caller. This library does not query the
  database, so a caller must load the seller's current workspaces for the billing period (for
  example by owner/group membership) and pass only that seller's scope. Authorization and tenant
  isolation stay with the existing workspace/group access checks.
- "Active seat" means a member entry that is a non-empty uid string or an object whose `active`
  flag is not `false`. A suspended platform account, an expiring invite and a viewer role are not
  separated here yet; the seller's policy must define whether they count.
- Workspace `currency` is descriptive. The invoice is always in the plan currency; mixed-currency
  seller books must be billed in separate invoices or converted by an approved accounting process.
  This library refuses to guess a conversion.
- No billing-period ledger, invoice numbering, dunning, proration, mid-period change or usage
  overage is implemented. A real seller invoice run needs: a durable period id, idempotency key per
  seller + period, a snapshot of metered inputs, and reconciliation after retries before the draft
  is saved or sent.
- This is the seller's own billing of its customers. It is separate from LedgerFlow's platform
  subscription (`billingRoutes.ts`) and from online payment exposure (CR-D1 in #1423).

## Data model needed for a production seller run (design)

A reviewed migration would add durable records for the seller's billing run: seller/owner id,
billing period (`YYYY-MM`), workspace ids included, metered counts, plan snapshot, invoice id after
saving, and an idempotency key unique per seller and period. Inputs are snapshotted so a later
workspace change does not alter an issued invoice. Retries return the existing invoice instead of
creating a second one. The invoice itself uses the existing `invoices` collection and posting path,
so it inherits numbering, tax, PDF and email. No migration is included in this change.

## Owner decisions only Shmuel can make

1. The sold unit(s) and rates: flat per independent book, per seat (and which seat rule), tiered by
   independent book, or a mix. The plan table in `src/lib/plans.ts` stays the platform's own price
   baseline until the owner changes it.
2. Included seats per book, whether inactive/suspended members or viewers count, and the downgrade
   policy when a customer removes books or seats.
3. Billing period, proration on mid-period change, invoicing currency for mixed-currency sellers,
   tax treatment and who collects/remits it.
4. Whether seller keys may provision Path A workspaces for clients (this also decides the tenant
   provisioning gap in #1319), and whether seller metering runs on a schedule or by manual action.
5. Approval to add the durable seller-billing records and any production migration.

## Not done yet

- No seller billing command, schedule, database table or UI screen.
- No automatic invoice issue or email to the seller's customer.
- Path B intra-workspace world values are never billed per value, consistent with CR-D4.
