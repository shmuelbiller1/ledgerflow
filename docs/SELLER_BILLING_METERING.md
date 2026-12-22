# Seller billing and metering (#1319)

_Status: **deferred on purpose** (December 2026 owner decision). The metering library, snapshots, commands, UI panel and daily schedule already exist in the repo as an optional foundation, but seller metering is not a current blocker and this pass builds no seller metering. A first accounting firm, family office or licensing partner will be invoiced on a flat or tiered contract, not self-serve metering. No price, charge or unit policy is chosen; no invoice is saved or charged._

## Decision: deferred on purpose

Seller-side per-seat/per-world self-serve metering stays unbuilt by choice. For the first accounting firm, family office or licensing partner, invoice on a flat or tiered contract. Revisit metering only when a real buyer requires self-serve usage billing; until then this item stays unchecked/deferred in issue #1319 and this existing code is not expanded.

## What exists now

- `src/lib/sellerBilling.ts` is the pure metering and draft builder for a seller who runs books for
  other businesses (Path A: one workspace per client book):
  - `meterSellerUsage()` counts active independent books, active seat assignments, distinct people
    and, for transparency only, Path B workspaces and world values. Archived books are excluded.
  - `computeSellerCharges()` applies a **caller-supplied** rate plan: flat per-book fee, marginal
    book tiers, per-seat fee with included seats per book, optional tax percent. A plan with no
    rates is refused. No currency conversion is guessed.
  - `buildSellerInvoiceDraft()` returns a draft in the main `Invoice` model shape using the shared
    `lineAmountCents`, `percentRateCode` and `documentTotals` rules (tax stored as the form expects).
- `src/server/services/sellerMeteringService.ts`: `sellerPlanProblem()` validates caller rates;
  `loadSellerWorkspaces()` reads only the seller's scoped books (provisioned by the seller workspace,
  or an owned group that contains it); `previewSellerMetering()` returns usage, lines, subtotal and
  an unsaved draft in the main invoice shape with `ratesSource: 'caller_supplied'` and
  `chargeStatus: 'not_charged'`. Path B world values are shown and never billed as books.
- `src/server/services/sellerBillingRunService.ts`: durable metering snapshots in the
  `sellerBillingRuns` table (`supabase/migrations/20261221000001_seller_billing_metering.sql`).
  One row per seller workspace and period (`YYYY-MM`): the record id is a stable hash of both and
  the table has a unique backstop index. A retry or scheduled rerun returns the existing snapshot.
  The snapshot records seller workspace, period, scoped workspace ids, metered usage, the
  caller-supplied plan, charge lines, subtotal, currency, unsaved draft and `invoiceId: null`,
  `chargeStatus: 'not_charged'`, `status: 'metered'`.
- Commands (`src/server/commands/sellerBilling.ts`):
  - `seller.saveplan` — owner saves their own rate plan and optional `autoRun`; stored on the
    seller workspace as `sellerBillingPlan`, never touching platform plan, bypass or Stripe fields.
  - `seller.meteringpreview` — owner previews usage and draft lines; writes nothing.
  - `seller.meteringrun` — owner saves one snapshot for a period and customer id; never saves,
    numbers, posts or emails an invoice and never calls Stripe.
- Read routes (`src/server/routes/sellerRoutes.ts`, mount `registerSellerRoutes(app)`):
  `GET /api/v1/seller/clients` and `GET /api/v1/seller/billing-runs` (workspace owner/accountant
  only, scoped to the seller workspace).
- UI: `src/components/platform/SellerBillingPanel.tsx` lists client books and snapshots, lets the
  owner enter their own rates, preview usage, provision a Path A client book, save the plan and
  save a metering snapshot. It states that no price is chosen and no charge is made.
- Schedule: the daily job calls `runDailySellerMetering()` (`sellerMetering` daily entry in
  `jobRegistry.ts`). Only sellers who saved `autoRun: true` with a valid caller plan are metered,
  for the previous UTC calendar month; failures for one seller are reported in `skipped` and do not
  stop the others. It creates at most one metering snapshot per seller and month.

## Unit options (owner decision)

The library supports the mechanics of three units, but the owner chooses the sold unit and price:

1. **Flat per independent book** (`perBookMinor`): one monthly fee for each Path A workspace.
2. **Per seat** (`perSeatMinor`, `includedSeatsPerBook`, `seatBasis`): fee for active people, either
   as a seat assignment in each book (`per_workspace_seat`, default) or once per person across the
   seller's books (`distinct_person`).
3. **Tiered by independent book** (`bookTiers`): marginal brackets by book count; the last bracket
   must have `upTo: null` so no book is silently unpriced.

## Metering boundaries and known limitations

- Metering reads only explicit workspace records in the seller's scope: workspaces whose
  `provisionedBySeller.sellerWorkspaceId` is the seller workspace, or the owned group's other
  members when `groupId` is given (the group must be owned by the caller and contain the seller
  workspace). The seller's own workspace is never billed.
- Seat assignments are the workspace owner (`uid`) plus active entries in `members` (duplicates
  counted once). Suspended platform accounts, pending invites and viewer roles are not separated
  here; the seller's policy must define whether they count.
- Workspace currency is descriptive; the invoice is always in the plan currency; mixed-currency
  seller books must be billed in separate invoices or converted by an approved accounting process.
  The library refuses to guess a conversion.
- Snapshots are metering records, not invoices: saving an invoice, numbering, dunning, proration,
  mid-period change and overage remain outside this code. A later invoice run must save through the
  normal invoice command and keep the snapshot's idempotency key.
- This is the seller's own billing of its customers, separate from LedgerFlow's platform
  subscription and from online payment exposure (CR-D1 in #1423).

## Tests and evidence

- `src/tests/seller-billing.test.ts`: pure KWD/JPY worked figures, tiers, Path B exclusion, tax.
- `src/tests/seller-billing-commands.test.ts`: Path A provisioning, scoped-key/foreign-group/role
  refusals, KWD snapshot figures (2 books × 1,500 fils + 1 × 250 fils = 3,250; 5% tax 163; total
  3,413), replay returns the same snapshot, no invoice/plan writes, daily job idempotency and bad
  plan skip, Path B not counted as a book.
- `src/tests/seller-billing-panel.test.tsx`: panel preview sends typed rates and shows "not
  charged" copy.

## Owner decisions if metering is ever enabled

None of these are needed for the current flat/tiered-contract approach; they are recorded for a later decision.

1. The sold unit(s) and rates: flat per independent book, per seat (and which seat rule), tiered by
   independent book, or a mix. The platform plan table stays the platform's own price baseline.
2. Included seats per book, whether inactive/suspended members or viewers count, and the downgrade
   policy when a customer removes books or seats.
3. Billing period, proration on mid-period change, invoicing currency for mixed-currency sellers,
   tax treatment and who collects/remits it.
4. Whether seller keys may provision Path A workspaces for clients (the code exists with explicit
   consent via a scoped `write:workspaces` key; owner confirms the commercial policy) and whether
   the schedule runs automatically or by manual action.
5. Approval to apply the durable seller-billing migration to production and to enable any
   invoice-saving or charge step later. No invoice is saved or charged today.
