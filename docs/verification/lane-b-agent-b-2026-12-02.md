# Lane B results: agent #b, 2 Dec 2026

The lane B items from the ACTIVE PLAN in `docs/COORDINATION.md` (owner, 2 Dec). All the work is on one branch, `arena/3114858d-ledgerflow`, in **PR #1122**, with one commit per item. AI #1 reviews and merges; this agent does not merge its own PR. Main at branch time: `845f350`. **PR #1122 was merged by the owner on 2 Dec as `246124d`.** The 3 Dec follow-ups (FLO-6 part 2, the rest of S-5, this file's CI line) are in the section *Follow-ups, 3 Dec* at the end.

## The list

| Item | Result | Commit | Evidence |
|---|---|---|---|
| **CUR-4**: `transaction_lines` projection converts with the bare rate | **Fixed** in a new idempotent migration `20261202120000_cur4_projection_minor_unit_rate.sql`. The applied migration is not edited. **AI #1 must apply it to Supabase after merge.** | `2020b35` | RLS block in `supabase/tests/rls.test.sql`: it fails before the migration and passes after. `src/tests/cur4-projection-minor-unit-rate.test.ts` |
| **A-231**: UTC dates 6 → 0 | **Done.** `utcDateCount` 5 → 0. The last three sites are `formatTzDate.ts`, `billingCompute.computeMonthStart` (metering month deliberately UTC, as its docstring says) and `periods.fiscalYearStart` (calendar maths). | `3490392` | `src/tests/a231-utc-dates.test.ts` |
| **A-230**: `any` 37 → 15 | **Already 0** (`anyCount` 0 in `quality-baseline.json`); nothing to lower. | — | `scripts/quality-metrics.ts` |
| **F-27**: retry with backoff for FX and AI calls, never for posting | **Done.** `retryWithBackoff` (3 tries, full jitter, time budget) is used by FxService, the external-data cache and the AI gateway (`withModelRetry`: each try traced, a failed try records 0 tokens). The assistant turn is not wrapped, because it has its own fallback and must not repeat a step. 4xx, SSRF and blocked-host refusals are final. | `07c6510`, `8140f96` | `src/tests/f27-retry-backoff.test.ts`, including a guard that only those 3 files may import the helper (no posting, payment or command path) |
| **EU-B6**: typed entry that cannot post to the wrong account | **Done.** The expense side already met the spec. The money side defaulted to the first bank account; now see below. | `500332b` | `src/tests/eu-b6-typed-entry.test.ts` (yen workspace), `src/tests/eu-b6-palette-money-account.test.tsx` (on screen); JPY and KWD runs pass |
| **R-9**: shares when the net is negative (#923) | **Already correct since #991**: each row shows its signed share of the size of its own total, so it never reads 0.0% for everything. Added the hand-worked loss-month test the item asked for. No maths change. | `ed44f46` | `src/tests/report-negative-net-923.test.ts` (4 tests) |
| **FLO-6**: customer address on the server | **Done.** `lookup_us_sales_tax` takes a `customerId`, and the server reads that customer's saved address in these books. Part 2 (the invoice screen and Flo's invoice drafts) is in *Follow-ups, 3 Dec*. | `1e051a1` | `src/tests/flo6-customer-tax-address.test.ts` |
| **S-5**: idempotency audit of every money route | **Audited**, with one new finding filed as **#1123** for AI #1 (no posting change; fixed by AI #1 in #1131). The four unprobed commands were probed on 3 Dec: **#1133**. See the table below. | probe script in this PR | `scripts/audit/s5-command-door-probe.ts`, `src/tests/security-s5-idempotency-matrix.test.ts` |

### EU-B6: how the money side is chosen

"paid 40 gas" used to be paid from `accounts.find(cash)`, which is the first bank account whatever the text said. Now the bank, cash or card account is chosen in this order:

1. the one the person picked in the new **Paid from / Paid into** chooser;
2. one the text names by its own word ("chase");
3. the single account of the kind the text says ("card", "cash", "check");
4. the only candidate;
5. the one the payee's last 2+ entries all used.

Otherwise the palette asks which account. If the text names a kind the books lack (for example "card" with no card account), the palette asks rather than using the bank. Income never goes into a card. The palette also stopped falling back to USD (currency baseline screens 247 → 244).

### FLO-6: details

The model never typed or saw the street address. The address is not in the live record fields, and it is still not returned now: the answer carries the customer and the state only.

The following are refused in words, and OpenTaxRate is never asked:

- another workspace's customer, a deleted customer or a made-up id (404 "No such customer in these books");
- a customer with no saved address;
- a foreign address;
- an address with no US state.

A typed address still works; a customer and a typed address together are refused. Customers have no ship-to address yet. When they get one it goes first, as noted in `customerTaxAddress.ts`.

**Note:** the 29 Nov message handed FLO-6 to AI #18. The 2 Dec ACTIVE PLAN puts it in lane B, and no open PR touched it, so it was built here.

## S-5: every money-posting command and what stops a retry posting twice

Checked on a disposable Postgres 17 database:

- the matrix suite (3/3 pass, no skips);
- the new probe, which sends two identical requests, with and without `Idempotency-Key`;
- the command definitions (`implicitIdempotency`, `defaultOperationId`, state refusals).

"Key" means the caller's `Idempotency-Key`, which every command honours. The browser (`commandTransport.ts`, `JournalEntryModal.tsx`) and the SDK always send one. The rows below are about callers that do not.

| Door | Headerless retry | Why |
|---|---|---|
| `POST /api/v1/transactions` | **once** (probe: 1 entry) | ID-01 implicit content key |
| `POST /api/v1/payments` / `payment.receive` | **once** | ID-01 implicit |
| `POST /api/v1/transactions/intercompany/post` / `journal.intercompany` | **once** | ID-01 implicit (also pinned by #1119 SEC-6) |
| `lease.capitalize`, `revenue.recognize` | **once** | derived key (`defaultOperationId`, #848) |
| `POST /api/v1/payments/payout-run` (Stripe) | **once** | each payout must carry an `operationId`; replay check plus a stable Stripe idempotency key per item |
| `document.post`, `invoice.writeoff`, `journal.reverse`, `payment.void`, `payment.deposit`, `payroll.posting`/`run`, `period.fxrevaluation` (one per date) and its undo, `period.yearclose`, `time.invoice`, `workspace.openingbalances`, `reconciliations.banklinepay`/`banklinesplit` | **refused** the second time | state guards ("already posted / paid / deposited / reversed / invoiced / matched / recorded") |
| `POST /api/v1/commands/journal.create` | 2 Dec: **twice** (#1123). **3 Dec: once** (probe: 1 entry) | `implicitIdempotency`, added by #1131 |
| `POST /api/v1/commands/journal.bulk` (`transactions`) | 2 Dec: **twice** (#1123). **3 Dec: once** (probe: 1 entry) | `implicitIdempotencyFor` (new entries, no other record), #1131 |
| `period.depreciation` | **once** (3 Dec probe: 1 entry) | posts target − accumulated, so a repeat posts nothing |
| **`payment.creditrefund`, `payment.apply`, `asset.costaddition`, `inventory.adjust`** | **twice** (3 Dec probe; with a key: once) | no implicit key: **#1133** for AI #1 |
| `inventory.count` | **refused** the second time (from reading the code, not run) | a count is an absolute quantity: the delta is counted − on hand, so a repeat has no difference and is refused ("Nothing to change", `stockAdjustmentService.ts:145`) |

**Note:** #942 (the three legacy routes) passes on main now; that is commented on the issue.

## Verification run before each push

- Full `tsc --noEmit` with a 2.9 GB heap: EXIT 0 after the last change.
- ESLint on every changed file: clean.
- Targeted tests:
  - EU-B6 and palette suites: 108 passed;
  - F-27 and related: 49 + 65 passed;
  - FLO-6, us-tax and assistant suites: 87 + 18 passed;
  - SEC-1 `authz-inventory`: 12 passed (inventory regenerated; the 4 period-command pins re-reviewed after A-231, with `security-sec2d-cache-periodlocks` 4/4 on Postgres);
  - S-5 matrix: 3/3.
- GitHub CI on PR #1122, final head `175ace3` (main `81378dd` merged in, with brainRoutes keeping both `withModelRetry` and `EXTERNAL_TIMEOUT_MS.ai`): **31 checks pass, 3 skipping, 0 failing**, and 0 unresolved review threads. The two Codex findings were fixed and answered before merge: the palette's money-account choice stays editable and doesn't stick to the next entry (`2f4ba4e`), and a named kind beats a merchant word, with chained FX fallbacks tried once each (`76a6bd2`). Merged by the owner as `246124d`.

## For AI #1

1. ~~Apply `20261202120000_cur4_projection_minor_unit_rate.sql` after merge.~~ Done by AI #1.
2. ~~#1123: `implicitIdempotency: true` on `journal.create` (and `journal.bulk` with `transactions`).~~ Done in #1131; the 3 Dec probe confirms it.
3. #1119 also edits `docs/security/authz-reviewed-coverage.json` and `authz-inventory.json`. Whichever merges second needs the inventory regenerated (the command is in `docs/security/authz-inventory.md`).
4. `src/server/` was touched for CUR-4 (`workspaceRestoreService`), A-231 (`periods`, `billingCompute`, `formatTzDate`), F-27 (FX, external data, AI gateway) and FLO-6 (`sandboxRoutes`, new `customerTaxAddress`), as lane B allowed. Each is small and in its own commit.

## Follow-ups, 3 Dec (PR #1134)

The owner wrote no new lane B batch, so the person running agent #b chose these lane B follow-ups: one branch (`arena/3114858d-ledgerflow`, reset to main `140a0e6`) and one PR.

| Item | Result | Evidence |
|---|---|---|
| **FLO-6 part 2**: the invoice uses the customer's address and tax place read on the server | **Done.** See below. | `src/tests/flo6-customer-tax-address.test.ts` (8), `src/tests/flo6-address-rate-route.test.ts` (3, Postgres), `src/tests/con1-us-invoice-tax.test.tsx` |
| **S-5 remainder**: probe credit refund, payment apply, asset cost addition, inventory adjust (and depreciation) | **Probed.** The four apply twice on a headerless retry and once with a key. Depreciation applies once. #1123 is confirmed fixed. Filed **#1133** for AI #1; no server money code changed. | `scripts/audit/s5-command-door-probe.ts` (output below) |
| **This file's CI line** | **Refreshed** with #1122's final CI result and merge. | above |

### FLO-6 part 2: details

- **Invoice screen.** The tax suggestion's full address rate used to send the customer's street address from the browser (`/api/v1/tax/address-rate?state=…&address=…`). Now it sends only `workspaceId` and `customerId`. The server checks membership (`validateWorkspaceMember`) and then reads the customer in those books with the same resolver Flo uses (`customerTaxAddress`). Another workspace's customer, a deleted one or a made-up id gets 404; a non-member gets 403. The answer carries the customer and state, never the address. The browser ignores an answer for a different state than the suggestion it belongs to. After a Codex review, an edit to the customer while the invoice is open also asks again (a local revision of the address and tax place is part of the cache key, never sent). The old `state` + `address` query still works for API callers.
- **Tax place.** The resolver now reads the customer's tax place (`metadata.taxPlace`, which the invoice's suggestion already uses) as well as the address:
  - the tax place's state goes first, including the legacy `region` alias;
  - an address with no state line can be used when the tax place gives the state;
  - an address and tax place in different states are refused ("ask which is right");
  - a tax place outside the US is refused ("US sales tax does not apply").
  - a tax-place state that is filled in but isn't a US code ("TEX") is refused, not replaced by the address's state (CodeRabbit review).
- **Flo's invoice drafts.** The `propose_invoice_create` invoice has no address field; its tax is a rate the person reviews on the proposal. The system prompt now tells Flo to call `lookup_us_sales_tax` with the invoice's `customerId`, and not to type or ask for an address that is already saved. After a Codex review it also says the general `rate` is for fully taxed goods only: an item with a taxability code is looked up with `code` and uses `taxability.rate`. Mixed lines, an item without a code, an exemption certificate, a refusal or "review" mean Flo asks the person instead of putting a rate on the draft. Flo never guesses a rate (pinned in the FLO-6 test).
- **Not built (owner decision):** invoices still don't store the address they were issued to. The PDF prints the customer's current address (FOR_YOU, #890 note). Saving it at issue would let an old invoice keep its address and its tax basis.

### S-5: probe output, 3 Dec (disposable Postgres 17)

```
journal.create, no key                          statuses 200/200  new entries 1
journal.create, same Idempotency-Key            statuses 200/200  new entries 1
journal.bulk, no key                            statuses 200/200  new entries 1
POST /api/v1/transactions, no key (ID-01)       statuses 200/200  new entries 1
payment.creditrefund 3000 of 10000, no key      statuses 200/200  new entries 2  refunded 0 -> 6000, left 4000
payment.apply 3000 of 10000, no key             statuses 200/200  new entries 0  unapplied 10000 -> 4000; invoice paid 6000
asset.costaddition 50000, no key                statuses 200/200  new entries 0  cost 1000000 -> 1100000 (2 additions)
inventory.adjust +5 @ 500, no key               statuses 200/200  new entries 2  on hand 10 -> 20
payment.creditrefund 1000, same key             statuses 200/200  new entries 1  refunded 6000 -> 7000
payment.apply 1000, same key                    statuses 200/200  new entries 0  unapplied 4000 -> 3000
asset.costaddition 20000, same key              statuses 200/200  new entries 0  cost 1100000 -> 1120000 (3 additions)
inventory.adjust +2, same key                   statuses 200/200  new entries 1  on hand 20 -> 22
period.depreciation 2026-11, no key             statuses 200/200  new entries 1  accumulated 0 -> 169022
```

#1133 also notes that `asset.costaddition`'s preview writes money as `(cents / 100).toFixed(2)`, which the money-formatting rule forbids.

### Verification before the first push

- `tsc --noEmit` (2.9 GB heap): EXIT 0. ESLint on every changed file: clean.
- FLO-6, CON-1, CON-3, IL exports and tax exemption suites: 42 pass, 0 skipped (Postgres included).
- SEC-1 `authz-inventory`: 12 pass. The inventory was regenerated; it only changed `/address-rate`'s fingerprint, some line numbers and the new test's `relatedTests`.
- GitHub CI: recorded on the PR.
