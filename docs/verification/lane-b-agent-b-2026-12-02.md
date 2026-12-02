# Lane B results: agent #b, 2 Dec 2026

The lane B items from the ACTIVE PLAN in `docs/COORDINATION.md` (owner, 2 Dec). All the work is on one branch, `arena/3114858d-ledgerflow`, in **PR #1122**, with one commit per item. AI #1 reviews and merges; this agent does not merge its own PR. Main at branch time: `845f350`.

## The list

| Item | Result | Commit | Evidence |
|---|---|---|---|
| **CUR-4**: `transaction_lines` projection converts with the bare rate | **Fixed** in a new idempotent migration `20261202120000_cur4_projection_minor_unit_rate.sql`. The applied migration is not edited. **AI #1 must apply it to Supabase after merge.** | `2020b35` | RLS block in `supabase/tests/rls.test.sql`: it fails before the migration and passes after. `src/tests/cur4-projection-minor-unit-rate.test.ts` |
| **A-231**: UTC dates 6 → 0 | **Done.** `utcDateCount` 5 → 0. The last three sites are `formatTzDate.ts`, `billingCompute.computeMonthStart` (metering month deliberately UTC, as its docstring says) and `periods.fiscalYearStart` (calendar maths). | `3490392` | `src/tests/a231-utc-dates.test.ts` |
| **A-230**: `any` 37 → 15 | **Already 0** (`anyCount` 0 in `quality-baseline.json`); nothing to lower. | — | `scripts/quality-metrics.ts` |
| **F-27**: retry with backoff for FX and AI calls, never for posting | **Done.** `retryWithBackoff` (3 tries, full jitter, time budget) is used by FxService, the external-data cache and the AI gateway (`withModelRetry`: each try traced, a failed try records 0 tokens). The assistant turn is not wrapped, because it has its own fallback and must not repeat a step. 4xx, SSRF and blocked-host refusals are final. | `07c6510`, `8140f96` | `src/tests/f27-retry-backoff.test.ts`, including a guard that only those 3 files may import the helper (no posting, payment or command path) |
| **EU-B6**: typed entry that cannot post to the wrong account | **Done.** The expense side already met the spec. The money side defaulted to the first bank account; now see below. | `500332b` | `src/tests/eu-b6-typed-entry.test.ts` (yen workspace), `src/tests/eu-b6-palette-money-account.test.tsx` (on screen); JPY and KWD runs pass |
| **R-9**: shares when the net is negative (#923) | **Already correct since #991**: each row shows its signed share of the size of its own total, so it never reads 0.0% for everything. Added the hand-worked loss-month test the item asked for. No maths change. | `ed44f46` | `src/tests/report-negative-net-923.test.ts` (4 tests) |
| **FLO-6**: customer address on the server | **Done.** `lookup_us_sales_tax` takes a `customerId`, and the server reads that customer's saved address in these books. | `1e051a1` | `src/tests/flo6-customer-tax-address.test.ts` |
| **S-5**: idempotency audit of every money route | **Audited**, with one new finding filed as **#1123** for AI #1 (no posting change). See the table below. | probe script in this PR | `scripts/audit/s5-command-door-probe.ts`, `src/tests/security-s5-idempotency-matrix.test.ts` |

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
| **`POST /api/v1/commands/journal.create`** | **twice** (probe: 2 entries; with a key: 1) | no implicit key: **#1123** |
| **`POST /api/v1/commands/journal.bulk`** (`transactions`) | **twice** (probe: 2 entries) | no implicit key: **#1123** (bank lines are deduplicated by `importIdentity`) |
| `payment.creditrefund`, `payment.apply`, `asset.costaddition`, `inventory.adjust`/`count`, `period.depreciation` | not probed; a partial amount can be repeated up to what is left | by design an identical payload can be a new intention; listed in #1123 for AI #1 to decide |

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
- GitHub CI on PR #1122: see the PR checks. This file is updated when they report.

## For AI #1

1. Apply `20261202120000_cur4_projection_minor_unit_rate.sql` after merge. It is idempotent and ends with a full backfill.
2. #1123: one line, `implicitIdempotency: true` on `journal.create` (and `journal.bulk` with `transactions`).
3. #1119 also edits `docs/security/authz-reviewed-coverage.json` and `authz-inventory.json`. Whichever merges second needs the inventory regenerated (the command is in `docs/security/authz-inventory.md`).
4. `src/server/` was touched for CUR-4 (`workspaceRestoreService`), A-231 (`periods`, `billingCompute`, `formatTzDate`), F-27 (FX, external data, AI gateway) and FLO-6 (`sandboxRoutes`, new `customerTaxAddress`), as lane B allowed. Each is small and in its own commit.
