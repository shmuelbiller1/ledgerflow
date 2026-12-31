# F-0: ledger lines table for F-1 to F-4

Status: design note for owner and AI review. No code changes.
Owner: F-0 (30 Dec). Writer: AI #21. Date: 31 Dec 2026.
Related: issue #2086, DB-1 migration `20261130020000`, F-1 to F-4, F-8, TB-7, TB-14.

The ledger lines table already exists: `public.transaction_lines`. The migration
`20261130020000_db1_projections_and_extension_records.sql` (DB-1) creates it, fills it from
`public."transactions"` with the trigger `lf_sync_transaction_lines`, and copies existing entries
with `lf_rebuild_workspace_transaction_lines`. Later migrations change the extraction and the
balance trigger, but not the table columns. Do not build a second ledger lines table. This note
says what the table has, what it lacks for F-1 to F-4, which reports can read it, and which
checks and rules should come next.

## 1. What the table has today

Table `public.transaction_lines`, from migration `20261130020000`:

| Column | Type and rule | What it holds |
| --- | --- | --- |
| `workspace_id` | `text not null` | Workspace of the entry. Part of the primary key. |
| `transaction_id` | `text not null` | Id of the entry in `public."transactions"`. Part of the primary key. |
| `line_idx` | `integer not null`, check `>= 0` | Position of the line in the entry's JSON `lines` array, starting at 0. Part of the primary key. This is the order of lines within an entry. |
| `id` | `text generated always as (transaction_id || ':' || line_idx) stored` | Generated line id. It is not unique across workspaces; the key is `(workspace_id, transaction_id, line_idx)`. |
| `book_date` | `text not null` | First 10 characters of the entry's `date`, copied as text. No format or real-date check. |
| `is_postable` | `boolean not null` | Same test as `isPostable()`: posted and not draft, void, failed, deleted, ghost, forecast, or year-end close. |
| `account_id` | `text not null` | Line account id, or `''` when the line has none. No check that the account exists. |
| `amount_cents` | `bigint not null` | Signed amount in the entry's currency, in whole minor units (debit positive, credit negative). |
| `base_amount_cents` | `bigint not null` | Signed amount in the books' home currency, in whole minor units, fixed at posting. |
| `party_id` | `text` | First non-empty of line `partyId`, line `customerId`, line `vendorId`, then the entry value. |
| `project_id` | `text` | Project label from the line's dimensions, else the line field. One project per row; joins to `dimensions` for other labels. |
| `dimensions` | `jsonb not null default '{}'` | Merged label map for the line: line map, legacy fields (`class`, `location`, `project`, `department`), `label:value` tags, then entry labels as defaults. Company lives inside this JSON under the company/world axis key (usually `world`). |

Indexes: `(workspace_id, is_postable, account_id, book_date)`, `(workspace_id, is_postable, book_date)`,
`(workspace_id, party_id, book_date)`, `(workspace_id, project_id, book_date)`, and a GIN index on
`dimensions`. Row level security is on and all table privileges are revoked from `public`, `anon`,
`authenticated`, `service_role` and `lf_sandbox`; the server reads through its own database role.

How the table stays filled:

1. `lf_sync_transaction_lines` runs after insert, update or delete on `public."transactions"`.
2. On update or delete it deletes all lines for the old `(workspace_id, transaction_id)`.
3. On insert or update it inserts the rows returned by the latest
   `lf_extract_transaction_lines_in(...)`.
4. `lf_rebuild_workspace_transaction_lines(target_ws)` rebuilds one workspace or all workspaces.

Before the lines trigger, `lf_enforce_balanced_ledger` checks a posted entry before it is saved on
`public."transactions"`: at least two lines, whole minor units, positive exchange rate, and a zero sum
in the entry currency and in the home currency. It assigns any rounding remainder to the largest
converted line. It skips drafts, void entries, year-end close entries and similar non-posted entries.
The trigger fill and the balance rule are two copies of the same ledger facts, so they can drift if
only one side changes.

## 2. What the table lacks for F-1 to F-4

Check by column and by missing column:

| Item | What the table has | What is missing or weak |
| --- | --- | --- |
| All F items: entry and line identity | `workspace_id`, `transaction_id`, `line_idx`; primary key gives stable order inside one saved entry. | No source `line_id` from `TransactionLine.id`. `id` is only `transaction_id:line_idx`, and an edited/reordered entry gets new line ids. A combined report can see the same generated `id` in two workspaces. Add `line_id` (source line id, else a stable generated value) and include `workspace_id` in any cross-workspace line key. |
| All F items: company | Company is only in `dimensions` JSON under the company/world axis key. There is no explicit column and no company index. Raw labels can be names or aliases; the table does not resolve them to a stable node id. | Add `company_id text` extracted from the company/world axis, with indexes for company and date. Resolve aliases through the axis nodes when grouping, or store the stable value. The same applies to entry labels: they are defaults, not proof that every line names a company. |
| All F items: project | `project_id` and a project index. | Project is one value; a line split across projects is not expanded. Same split problem as labels below. |
| All F items: account and amount | `account_id`, `amount_cents`, `base_amount_cents`; whole minor units, fixed at posting. | The table does not record which currency `amount_cents` is in, which home currency `base_amount_cents` is in, or the exchange rate used. `base_amount_cents` follows the books' currency at posting, but a workspace can later move currency (#1319), so old rows can be in an old home currency. Add `currency`, `base_currency`, `exchange_rate`, and `rate_used_id`. Keep amounts as whole minor units. |
| All F items: label split shares | One row per JSON line with one merged `dimensions` map. | `splitAllocations` is not extracted. `lineLabelShares` and `lineAllocationParts` in `src/lib/labelShares.ts` split one line across values by weight in whole cents, in both currencies. A direct SQL sum on `transaction_lines` will overstate every split line for reports by company, project, class, location, customer, or any other label. Add split parts to extraction (for example one row per allocation part, or a `split_allocations` column plus a shared SQL splitter) before label or company totals rely on the table. |
| All F items: posting state and entry kind | `is_postable` only; it is false for drafts, void and year-end close alike. | No `status`, `entry_type`, or close/reversal flags. A reader cannot tell a year-end close entry from a draft, cannot find a reversal pair, and cannot exclude forecast/consolidation-only layers by name. Add `entry_kind`/flags (`is_year_end_close`, `is_reversal`, `reversal_of`, `consolidation_only`) or a small status column, filled by the extractor. |
| All F items: dates | `book_date` is text copied from the JSON date. | No real-date rule and no date type. A value such as `2026-02-30`, a partial date, or an empty string is stored as written. Rules in section 6. |
| F-1 year-end close | `book_date`, `account_id`, `amount_cents`, `base_amount_cents`, `is_postable` give posted activity and balances by account. | Close entries have `is_postable = false`, so they are mixed with drafts and cannot be found as close entries. P&L versus balance-sheet classification needs the account chart join (`chartAccounts`) or copied account type/normal side; it is not in this table. Add the close flag and either join the chart or add account type/role columns. Retained earnings and prior-year profit need posted, non-close activity plus the explicit close entries, with no double count. |
| F-2 combined reports across companies | `workspace_id`, account, amounts, home amount, dates; `dimensions` has company labels within one workspace. | No explicit company column, no split shares, no entry currency/base currency/rate. For companies that are separate workspaces, each table row is in that workspace's home currency and there is no reporting-currency translation; for companies as labels in one workspace, `company_id` and split shares are missing. Consolidation eliminations also need the intercompany/elimination layer markers and counterparty information, which live in JSON metadata today. Add the shared columns first; keep consolidation logic on JSON until then. |
| F-3 company balances inside one entry with due-to / due-from lines | Whole-entry native and home sums are enforced on save. Per-company sums can be computed from lines that carry company labels, and `companyBalanceGaps` in `src/areas/accounting/domain/companyBooks.ts` already defines the rule in the app. | No `company_id` column, no split shares for a line shared by companies, no line marker for automatic due-to/due-from lines, and no counterparty company column. The database cannot yet check "each company's lines sum to zero" without parsing JSON and ignoring splits. Add `company_id`, `split_allocations` handling, and later `due_to_from`/`counterparty_company_id` when F-3 adds those lines. |
| F-4 credit balance per customer and statements in the customer's currency | `party_id`, account, native and home amounts, dates. | `party_id` loses party kind (customer or vendor) and has no document link, document type, due date, or open-item status. There is no entry/document currency or exchange rate to state a balance in the customer's currency. A statement is built from invoices, bills, payments and credits with allocations (`computeStatement`), not from general-ledger lines alone. Add party kind, document type/id, currency and rate columns before ledger-based customer balances; keep statements on documents for now. |

Summary of needed columns, in order: `line_id`, `company_id`, `currency`, `base_currency`,
`exchange_rate`, `rate_used_id`, `entry_kind`/close and reversal flags, `party_kind`,
`document_type`/`document_id`, and split shares (or split rows). These are additions to
`public.transaction_lines`, not a second table.

## 3. Which reports read the table, and which stay on JSON

The table is currently not read by application reports in `src`; reports load the
`transactions` collection and compute on the JSON model. Move a report only after the shared
columns and split handling exist, and compare its totals with the JSON result before switching.

Read `public.transaction_lines` first, once the shared columns exist:

- Trial balance by account and period: posted lines grouped by account, with home amounts and
  optional account/date cuts. This is the simplest test of the table and the balance rule.
- General ledger detail and account activity: posted lines by account and date; `line_idx` gives
  the stable row order inside each entry.
- Profit and loss, accrual basis: posted lines, account chart join, period and label filters. It
  needs the split handling before label-filtered figures match `lineLabelShares`.
- Balance sheet, accrual basis: posted lines and opening balances, with close entries handled by
  their explicit flag. Label-filtered balance sheets also need split handling.
- F-2 combined trial balance, P&L and balance sheet across companies after `company_id`,
  currency/rate/base currency and split handling are in place. The consolidation computation and
  elimination journals stay outside the table until their metadata is extracted.

Stay on JSON for now, with the reason:

- Cash-basis P&L and balance sheet: they build settlement copies from payments, allocations and
  cash-basis helpers (`cashBasis.ts`, `cashBasisPayments.ts`); those copies are not ledger lines
  in `transactions`.
- Customer and vendor statements, aging and open items: they use document dates, due dates,
  allocations, credits and payment applications (`computeStatement`, `statementService.ts`), not
  just posted ledger movement. `transaction_lines` has no document link or due date yet.
- Consolidation and intercompany eliminations: they use group metadata, reporting-currency rates,
  entity workspaces and elimination layers (`consolidation.ts`, `worldEliminationService.ts`).
- Cash forecast, budgets, recurring and scheduled items, tax breakdown, inventory/COGS by item,
  and any report that uses quantity, unit price, tax codes or split shares: those fields are not
  in the table or are not expanded.
- F-3 automatic due-to/due-from posting: the app rule and account choice stay in the posting
  service. The table can check the result after F-3 defines the lines.
- F-4 statements in customer currency: the table can later check the ledger balance per customer
  and currency; the statement itself stays on document JSON until document links and customer
  currency rules are settled.

## 4. Database check: every posted entry balances at commit

Today `lf_enforce_balanced_ledger` refuses a bad entry before it is written to
`transactions`. Keep that trigger. Add a second line of defense on the projection, so a direct
change to `transaction_lines`, a trigger bug, or a future extractor change cannot leave an
unbalanced entry in the table.

Proposal:

1. Add a deferred constraint trigger `lf_transaction_lines_balanced` on
   `public.transaction_lines` after insert, update or delete, `DEFERRABLE INITIALLY DEFERRED`,
   for each row.
2. The trigger function reads the current rows for the changed `(workspace_id, transaction_id)`
   where `is_postable` is true. It raises an exception when the sum of `amount_cents` is not 0,
   when the sum of `base_amount_cents` is not 0, or when there are fewer than two lines.
3. Because the check is deferred, it runs at commit, after `lf_sync_transaction_lines` has
   deleted the old rows and inserted all new rows. A reader never sees the half-finished
   delete/insert state, and a failed commit rolls back the entry change, the projection change
   and both triggers together.
4. Keep the existing before-save trigger as the fast, clear refusal for normal saves. The
   projection check uses the same whole-minor-unit and home-currency rule, so a rounding
   remainder is already settled by the time it runs.
5. Non-posted rows (draft, void, year-end close, forecast) keep their lines but are not blocked
   by this check. F-1 can still read them through their explicit flags.

`lf_rebuild_workspace_transaction_lines` must run in one transaction with the deferred check
enabled, or rebuild in workspace/transaction batches if the deferred checks are too heavy for a
large workspace. Test the check with: a balanced posted entry, an entry whose native sum is off
by one minor unit, an entry whose home sum is off by one, a single-line posted entry, and a
draft that does not balance (must pass).

## 5. Balance per company: warning first, blocking after F-3

Rule: if an entry names a company on any line, every nonzero line must name a company and the
lines for each company must sum to zero in the entry currency and, apart from the allowed
rounding cent per line, in the home currency. This is the rule in `companyBalanceGaps` and
`companyBalanceRefusal` (TB-7).

Now: show this as a warning in Data Health, `check_the_books` and the month-end close checklist.
Add a read-only SQL function or view, for example `lf_company_line_gaps(workspace_id)`, that
returns `(workspace_id, transaction_id, company, native_cents, home_cents, line_count,
reason)` from `transaction_lines`. It must use the split shares, not just the merged company
label, or split lines will show false gaps. Do not add a blocking database trigger for company
balance yet, and do not rewrite existing entries to make them pass. An entry that balances in
total but not per company can be valid today when a cost is paid by one company for another and
no due-to/due-from lines exist.

Later, after F-3 adds automatic due-to and due-from lines: enable a blocking deferred check per
`(workspace_id, transaction_id, company)`, using the same rule and the same rounding tolerance.
Enable it workspace by workspace after the warning count is zero, or after the owner chooses how
to fix old rows. A company balance refusal must not block F-1 or F-2 before that point.

## 6. Rules for dates, currencies and invoice numbers

These rules should start as checks on new or changed records and as reports on old rows. First
check existing rows. This workspace has no database connection (`DATABASE_URL` and
`LF_TEST_DATABASE_URL` are not set), so no row counts were measured in main for this note. No
database update was run. Run these read-only queries on main before adding a blocking rule:

Dates (entry date copied to `transaction_lines.book_date`):

```sql
-- Counts entries with a missing, non-ISO or impossible date.
select coalesce(nullif(btrim(data->>'date'), ''), '') = '' as missing_date,
       count(*) as entries
from public."transactions"
group by 1;

select count(*) as bad_date_entries
from public."transactions"
where coalesce(data->>'date', '') <> ''
  and not pg_input_is_valid(left(data->>'date', 10), 'date');
-- If the server is older than PostgreSQL 16, use a date parser in a read-only check instead.

-- Same check on the projection, split by posted state.
select is_postable,
       count(*) filter (where book_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or
         not pg_input_is_valid(book_date, 'date')) as bad_dates,
       count(*) as rows
from public.transaction_lines
group by is_postable;
```

Rule for new or changed entries: a date must be a real calendar day in `YYYY-MM-DD` form (or an
ISO timestamp whose first 10 characters are a real day). Missing and impossible dates are
reported in Data Health and refused on new saves. Old rows are reported, not rewritten. A future
date is not by itself a format error; keep the current future-date warning separate.

Currencies:

```sql
-- Every explicit currency code on entries, with its row count.
select upper(btrim(data->>'currency')) as currency,
       count(*) as entries
from public."transactions"
where btrim(coalesce(data->>'currency', '')) <> ''
group by 1
order by 2 desc;

select count(*) as missing_currency_entries
from public."transactions"
where btrim(coalesce(data->>'currency', '')) = '';
```

A missing currency means the books' home currency, as it does today. An explicit code must be a
known ISO 4217 currency with a defined minor-unit exponent in the same list as
`currencyDigits()` / `lf_currency_digits()`. Today `lf_currency_digits` returns 2 for an unknown
code, which hides a bad value; add a `lf_known_currency(text)` check that is kept equal to the
app's list, and refuse new unknown codes. Do not guess a currency or rewrite old rows. Old
unknown codes stay visible in Data Health and block a report only when the owner chooses that.

Invoice numbers:

```sql
-- Duplicate invoice numbers among issued documents (same rule as Data Health:
-- trim, ignore case, ignore void and draft).
select workspace_id,
       lower(btrim(data->>'number')) as number,
       count(*) as copies,
       array_agg(id order by id) as invoice_ids
from public.invoices
where coalesce(lower(btrim(data->>'status')), '') not in ('void', 'draft')
  and btrim(coalesce(data->>'number', '')) <> ''
group by 1, 2
having count(*) > 1
order by copies desc;

-- Counts of affected documents and duplicate groups.
with d as (
  select workspace_id, lower(btrim(data->>'number')) as number, count(*) as copies
  from public.invoices
  where coalesce(lower(btrim(data->>'status')), '') not in ('void', 'draft')
    and btrim(coalesce(data->>'number', '')) <> ''
  group by 1, 2
  having count(*) > 1
)
select count(*) as duplicate_groups, coalesce(sum(copies), 0) as documents_in_groups from d;
```

Current Data Health warns on duplicate invoice numbers across the workspace, ignoring case and
spaces, and ignoring void and draft invoices. Bills use vendor plus number. The owner has not
decided whether invoices should be unique per workspace or per customer, and whether credit
notes count; see the questions below. Safe default: keep the existing Data Health rule as a
warning, refuse a new non-void, non-draft invoice whose trimmed, case-folded number already
exists under that rule only after the owner confirms the scope, and do not add a unique index
until the duplicate count is zero. Do not delete, renumber or void old invoices without a person.

Counts found in main: **not measured** (no database connection in this workspace). The PR should
carry the query results when someone can run them against the main database; this note does not
invent numbers.

## 7. Questions for the owner

Each item changes records without a person or settles a money rule. Until answered, use the safe
default in the right column.

| Question | Safe default until answered |
| --- | --- |
| 1. Can automatic entries post without a person? This covers F-1 year-end close entries and F-3 automatic due-to/due-from lines. | No. F-0 adds no automatic posting. F-1 and F-3 start with a preview and a person confirms; the owner chooses accounts, date, and reversal behavior first. |
| 2. For existing bad rows (invalid dates, unknown currencies, duplicate invoice numbers), do we refuse new bad rows only, or also block reports until old rows are fixed? | Report old rows in Data Health only; refuse new bad values after the checks exist; never rewrite, delete or renumber old rows automatically. Blocking a report needs a separate owner decision and a cleanup plan. |
| 3. What is the invoice-number uniqueness scope: whole workspace or one customer? Do credit notes and estimates share the same number series? | Keep the current Data Health rule as a warning: workspace-wide for invoices, ignoring case and edge spaces, ignoring void and draft; bills use vendor plus number. Add a unique index only after duplicate count is zero and the owner confirms the scope. |
| 4. Should a year-end close entry be included in reports for the closed year? How should later reports show it? | Keep close entries out of ordinary posted reports (`is_postable = false`) but store an explicit close flag so F-1 can list and use them without mixing them with drafts. Do not auto-post a close entry. |
| 5. What exchange rate and date should F-2 combined reports use to translate each company's home currency to the group reporting currency? | Use the rate already stored with each entry (entry rate or line rate) and add `currency`, `base_currency`, `exchange_rate`, and `rate_used_id` to the projection. No new rate policy in F-0; the owner picks the group rate source in F-2. |
| 6. For F-4, what is "the customer's currency": the customer's default currency, the invoice currency, or the workspace home currency when they differ? Which rate is used for statements? | Use the workspace home currency until the owner decides; do not convert old statements. Store entry/document currency and rate first, and keep statements on document JSON. |
| 7. When should the per-company balance check start blocking instead of warning? | Warning only in F-0 and until F-3 due-to/due-from lines exist and old gaps are zero. Then enable blocking workspace by workspace, with the owner's approval. |
| 8. On a moved-currency workspace, what currency do old `base_amount_cents` rows mean? | Add `base_currency` and keep old rows in the home currency they were stored in; do not restate old `base_amount_cents`. A report that mixes currencies must convert explicitly or refuse. |
| 9. Should a line split across companies, projects or customers be stored as split rows in `transaction_lines`, or should the table keep one row per source line and share it in SQL? | Keep one source row per line and add split metadata, or add split rows only after checking existing splits. Do not let direct sums over `transaction_lines` drive label totals until this is implemented. |
| 10. Does a voided/draft invoice or a duplicate old invoice count for the new uniqueness rule? | Follow the current Data Health rule and exempt void and draft; keep old duplicates visible as warnings; no automatic void or renumber. |

## 8. Smallest next steps

1. Add the projection columns (`line_id`, `company_id`, `currency`, `base_currency`,
   `exchange_rate`, `rate_used_id`, entry flags) in one migration; update
   `lf_extract_transaction_lines_in` and rebuild in batches. Compare old and new counts.
2. Decide and extract label split shares, so company and label sums are exact.
3. Add the deferred balance check on `transaction_lines`; keep the existing before-save check.
4. Add the read-only per-company gap view as a warning in Data Health and `check_the_books`.
5. Run the date, currency and invoice-number queries on main, record the counts, then add
   warnings for old rows and refusals for new rows.
6. Move trial balance and general ledger first, compare against JSON, then accrual P&L and
   balance sheet; leave cash-basis, statements, consolidation and other JSON-dependent reports
   on JSON until their missing data is extracted.
