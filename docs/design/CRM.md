# CRM: leads, deals and the forecast (design)

Owner task: `docs/prompts/CRM.md` (27 and 28 Dec 2026). Agent: AI #3. Status: design,
written before the code branch. No code branch starts until #2015 is merged. New code goes
in `src/areas/crm/`.

## The idea

A lead becomes a deal. A deal becomes an estimate or an invoice. Accounting stays as it is.

- A lead is not a customer. It is not in the customer list, the reports or any balance.
- A deal is not money. It posts nothing: no journal entry, no tax, no balance.
- "Won" is set by a person. "Paid" is read from the linked invoices and payments.
- Expected money is always shown as expected. It never shares a total with real money.
- A company is a label of the deal, not a customer. One customer can have deals for
  several companies.
- The old customer fields `pipelineStage`, `expectedRevenueCents`, `probability` and
  `score` stay where they are. No CRM screen reads or writes them. They are not deleted.

## 1. Data model

Two new top-level, workspace-scoped collections: `leads` and `deals`. Tables follow the
standard shape (`id` text, `data` jsonb, `workspace_id` generated stored, timestamps).
New files: `src/areas/crm/model.ts` (types) and `src/model/` re-export if a public type is
needed by shared code (`src/types.ts`).

### `leads` table

```sql
create table public.leads (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index "leads_ws_idx" on public.leads (workspace_id);
create index "leads_owner_idx" on public.leads (workspace_id, (data->>'ownerUid'));
```

Fields in `data` (type; rules):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Record id. Stable, no spaces. |
| `uid` | string | Creator uid. Set by the server from the caller. |
| `workspaceId` | string | Must equal the command workspace. Immutable. |
| `name` | string | Required. 1–200 characters. |
| `companyName` | string? | The lead's company name. Max 200. Not a customer and not a label. |
| `email` | string? | Max 320. Stored trimmed; compared lowercased for duplicate warning. |
| `phone` | string? | Max 60. Compared by digits only for duplicate warning. |
| `taxNumber` | string? | Max 60. Compared by digits only for duplicate warning. |
| `source` | string? | Max 80. Suggested from earlier lead values. Free text. |
| `ownerUid` | string? | A member of this workspace. Default: the caller. |
| `notes` | string? | Max 4000. Plain first note. Notes panel keeps later notes in `metadata.recordNotes`. |
| `convertedCustomerId` | string? | Server only. Set by `crm.dealestimate` / `crm.dealinvoice`. |
| `metadata` | object? | `recordNotes` only through the notes save. Other keys refused or kept as known. |
| `createdBy` | string | Server only. Caller uid. |
| `createdAt` | string | ISO time. Server only. |
| `updatedAt` | string | ISO time. Server only. |

`lf_rules` row for `leads`:

- `allowed_keys`: `id,uid,workspaceId,name,companyName,email,phone,taxNumber,source,ownerUid,
  notes,metadata,convertedCustomerId,createdBy,createdAt,updatedAt`
- `immutable_keys`: `id,workspaceId,convertedCustomerId,createdBy,createdAt`

### `deals` table

```sql
create table public.deals (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index "deals_ws_idx" on public.deals (workspace_id);
create index "deals_stage_idx" on public.deals (workspace_id, (data->>'stage'));
create index "deals_close_idx" on public.deals (workspace_id, (data->>'expectedCloseDate'));
create index "deals_customer_idx" on public.deals (workspace_id, (data->>'customerId'));
create index "deals_lead_idx" on public.deals (workspace_id, (data->>'leadId'));
```

Fields in `data` (type; rules):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Record id. |
| `uid` | string | Creator uid. Server set. |
| `workspaceId` | string | Must equal the command workspace. Immutable. |
| `title` | string | Required. 1–200 characters. |
| `leadId` | string? | A lead in this workspace, or null. |
| `customerId` | string? | A customer in this workspace, or null. One of lead/customer may be set. |
| `expectedAmountCents` | integer | Whole minor units of `currency`. `0` or more. No decimals. |
| `currency` | string | 3-letter ISO 4217 code, uppercase. Default: the books' currency. |
| `expectedCloseDate` | string | Real day `YYYY-MM-DD`. Required. |
| `stage` | string | Open stage id from the workspace stage list, or `won`, or `lost`. |
| `ownerUid` | string | A member of this workspace. Required. Default: the caller. |
| `lostReason` | string? | Required when `stage` is `lost`. Max 500. Cleared when moved back to an open stage. |
| `labels` | object | `{ [dimensionId]: valueId }`. Each axis exists in the workspace; each value exists and is active in that axis. When the workspace has a world axis, the deal **must** carry exactly one value of it. A company is one of these labels. |
| `estimateIds` | string[] | Server only. Estimates made from this deal. |
| `invoiceIds` | string[] | Server only. Invoices made from this deal. |
| `closedAt` | string? | Server only. Set when moved to `won` or `lost`; cleared when reopened. |
| `closedBy` | string? | Server only. Caller uid of that move. |
| `metadata` | object? | `recordNotes` and `crmDealId` link data. |
| `createdBy` | string | Server only. |
| `createdAt` | string | Server only. ISO time. |
| `updatedAt` | string | Server only. ISO time. |

`lf_rules` row for `deals`:

- `allowed_keys`: `id,uid,workspaceId,title,leadId,customerId,expectedAmountCents,currency,
  expectedCloseDate,stage,ownerUid,lostReason,labels,estimateIds,invoiceIds,closedAt,closedBy,
  metadata,createdBy,createdAt,updatedAt`
- `immutable_keys`: `id,workspaceId,estimateIds,invoiceIds,closedAt,closedBy,createdBy,createdAt`

The linked estimate or invoice gets `metadata.crmDealId = dealId`. That is the link read
back from the document side. The deal arrays and the document metadata are written in the
same transaction.

### Stage list

Open stages belong to the workspace. Won and lost always exist and are not in the list.

- Stored on the workspace row as `crmStages: { stages: Array<{ id: string; name?: string }> }`.
- Built-in default stages when unset: ids `new`, `qualified`, `proposal`. They have no
  stored name, so each language shows its own words. A custom or renamed stage stores its
  typed name and shows it as typed.
- Limits: at most 12 open stages; ids are stable (`[a-z0-9-]{1,40}`, unique); a stage name
  is 1–40 characters, unique by case-insensitive compare; `won`, `lost` and names matching
  them are refused as open stages.
- A stage can be renamed (same id, deals stay in it). A stage cannot be removed while an
  open deal uses it: refuse and say how many deals use it. Won and lost deals do not block
  a rename of the stage they were in? They use `won`/`lost` as their stage, so they never
  reference an open stage id.

### Central company filter

`src/areas/crm/domain/companyScope.ts` is the only place that decides which deals a
caller may see.

```ts
type CompanyScope = { dimensionId: string; value: string } | null;
companyScopeFor(workspace): CompanyScope
visibleDeals(deals, scope): Deal[]   // fail closed: null scope sees all; set scope needs labels[dimensionId] === value
```

- The axis is the workspace's world axis (`findWorldAxis(workspace)`).
- Today `companyScopeFor` returns the axis and `configuredAssistantWorldScope(workspace)`
  for assistant calls, and `null` for people (no per-person limit exists yet).
- A later per-person company limit only changes `companyScopeFor` to return that person's
  value. Every read, total, search, export, forecast, Flo tool and connected-app read
  already calls the same functions, so no rewrite is needed.
- The filter is applied before grouping, counting, summing, sorting, paging and CSV. A
  hidden deal is `NOT_FOUND` for a direct read, update, stage move, delete or conversion.
- With a scope set, a deal without the company label is hidden (fail closed).

## 2. Migration, RLS and `lf_rules`

New migration `supabase/migrations/20261228XXXXXX_crm_leads_and_deals.sql`:

1. Create `leads` and `deals` with the columns and indexes above.
2. Enable row level security on both.
3. Insert `lf_rules` rows for `leads` and `deals` with the allowed and immutable keys
   above.
4. Add `lf_guard` triggers on both tables.
5. Policies on both tables, like the newest server-only tables:
   - `member_read` for select to authenticated using `public.lf_is_member(workspace_id)`.
   - No insert, update or delete policy and no write privilege for `anon` or `authenticated`:
     all writes go through server commands.
   - Restrictive policy `two_step_login` for all to authenticated using and checking
     `(select private.lf_mfa_ok())`.
   - `grant select` to authenticated; `revoke all` from anon.
6. `call sandbox.install_overlay('leads');` and `call sandbox.install_overlay('deals');`.
7. Add `crmStages` to `lf_rules.allowed_keys` and `immutable_keys` for `workspaces` (server
   command only). Update `src/tests/schema-drift.test.ts` expected workspace keys with
   `crmStages` (recipe 3, step 4). Do not edit `workspaces` in any other way.
8. Add lines to `supabase/tests/rls.test.sql`:
   - a member of the same workspace reads a lead and a deal;
   - another workspace cannot read them;
   - a browser insert, update and delete on both is denied (server only);
   - a row with an unknown key is denied by `lf_guard`;
   - the two-step policy blocks a session without two-step sign-in where the test suite
     covers that pattern;
   - a migration re-run is safe.
9. Run `node scripts/migration-checksums.mjs` and commit the checksum change. Test the
   migration on the local test database with records from before the migration.

Also add `leads` and `deals` to:

- `src/constants/collections.ts` `WORKSPACE_SCOPED_COLLECTIONS` (purge covers them; server-only
  write tables still need a purge path).
- `src/lib/recordLinks.ts`: `RecordType` includes `lead` and `deal`; both open tab `crm`.
- `src/lib/recordNotes.ts`: `NoteableType` and `NOTE_COLLECTIONS` include `lead` and `deal`.
  `RecordNotesPanel` gets an optional `onSaveNotes` callback so CRM saves through its own
  update commands; existing callers keep their current path and no shared behavior changes.
- `src/areas/work/domain/tasks.ts`: `TASK_RECORD_TYPES` includes lead and deal; task
  service accepts these record types for workspace members.
- `src/lib/ledgerCollections.ts`, `src/stores/useLedgerStore.ts`,
  `src/hooks/useLedgerData.ts`: keys `leads` (cap 5000) and `deals` (cap 5000), store slices
  `leads: Lead[]`, `deals: Deal[]`, setters `setLeads`, `setDeals`, and their collection
  labels in en/he/es. `useLedgerCollections('leads', 'deals')` loads them on demand. A list
  that is not loaded yet shows loading, never empty.

Do not run the migration on the live database.

## 3. Commands

New commands live in `src/areas/crm/commands/` and are added to an existing command barrel
(`src/server/commands/barrels/...`); run `npm run commands:generate` and `npm run pins`.

Roles: readers are all members; a viewer reads and changes nothing. Writers are
`WRITERS` (owner, accountant, bookkeeper). The stage settings command uses `ACCOUNTANTS`
(owner, accountant), like other workspace settings.

| Command | Input (strict) | What it does | Audit |
| --- | --- | --- | --- |
| `crm.leadcreate` | `{ lead: { name, companyName?, email?, phone?, taxNumber?, source?, ownerUid?, notes?, metadata? } }` | Validates fields and that `ownerUid` is a member. Saves the lead. Duplicate check returns a **warning** (known email, phone or tax number in leads or customers), never blocks. | `CRM_LEAD_CREATED` |
| `crm.leadupdate` | `{ id, data, opened? }` | Edits the allowed lead fields. Keeps `convertedCustomerId`, ids and times. Rejects fields the command does not own. | `CRM_LEAD_UPDATED` |
| `crm.leadremove` | `{ id }` | Deletes only the lead. Deals keep their own fields. No customer, estimate, invoice or payment changes. | `CRM_LEAD_REMOVED` |
| `crm.dealcreate` | `{ deal: { title, leadId?, customerId?, expectedAmountCents, currency?, expectedCloseDate, stage?, ownerUid?, labels } }` | Validates money, currency, real day, stage, owner, lead/customer in workspace, labels against workspace axes, and company label requirement/scope. Saves draft deal. | `CRM_DEAL_CREATED` |
| `crm.dealupdate` | `{ id, data, opened? }` | Edits title, lead/customer, expected amount/currency/date, owner, labels and notes metadata. Does not change stage, links, closed fields or creator. Checks company scope on old and new record. | `CRM_DEAL_UPDATED` |
| `crm.dealstage` | `{ dealId, stage, lostReason? }` | Moves to an open stage or `won`/`lost`. `lost` needs a non-empty `lostReason`. Sets or clears `closedAt`/`closedBy`/`lostReason`. Checks scope. | `CRM_DEAL_STAGE_CHANGED` |
| `crm.dealremove` | `{ dealId }` | Deletes only the deal row. Leaves every estimate, invoice and payment untouched, including link metadata. Checks scope. | `CRM_DEAL_REMOVED` |
| `crm.stages` | `{ stages: [{ id, name? }] }` | The stage settings command. Saves the workspace open-stage list. Refuses a removed stage that open deals use, duplicate ids/names, reserved names, more than 12. Inverse restores the previous list. | `CRM_STAGES_CHANGED` |
| `crm.dealestimate` | `{ dealId, customerId? }` | Makes the customer when needed, then one draft estimate. See below. | `CRM_ESTIMATE_MADE` |
| `crm.dealinvoice` | `{ dealId, customerId? }` | Makes the customer when needed, then one draft invoice. See below. | `CRM_INVOICE_MADE` |

Every command checks the workspace, the company scope and the role inside the transaction.
Ids that are not in the workspace or not in scope return `NOT_FOUND`, never a reason that
reveals another workspace or company. `opened` follows the existing update-command
convention: a colleague's later change is not put back unseen.

### Deal to estimate and deal to invoice

`crm.dealestimate` and `crm.dealinvoice` share `src/areas/crm/server/convertService.ts`.
They touch no accounting rules of their own: they call the existing customer creation,
estimate save and invoice create logic in one serializable transaction.

```ts
// logical idempotency key, stable for the deal and the kind
const logicalKey = `crm.convert:${workspaceId}:${dealId}:${kind}`; // kind = 'estimate' | 'invoice'
```

Idempotency, two layers:

1. **The request key.** The command executor's normal idempotency key (the caller's operation
   id) replays the same response for the same request. `idempotencyHash` covers `dealId`,
   `customerId` and `kind`, not the draft's stamps.
2. **The logical key inside the transaction.** Re-read the deal with its scope check. If
   `estimateIds[0]` (or `invoiceIds[0]`) is set and that document still exists and is not
   deleted/void, return it with `created: false`. Otherwise continue in the same
   transaction. Two clicks or two people at once: the serializable transaction lets one
   through; the loser re-reads the deal, finds the link and returns the first document.
   The loser never makes a second customer or a second draft.

Steps inside the transaction:

1. Check role, workspace and company scope on the deal.
2. Take `lead` (when `leadId` is set) and its fields. Refuse if a lead/customer id is not
   in the workspace or not visible.
3. Find the customer:
   - `deal.customerId` set: use it (must exist in the workspace).
   - Else look at customers in this workspace by normalized email, normalized phone and
     normalized tax number from the lead (or deal/lead text). One match: reuse it. More
     than one match: refuse `CONFLICT` with the matching `customerIds`, and accept
     `customerId` to choose. No match: create a customer with the existing customer
     creation rules from the lead name/companyName/email/phone/taxNumber/notes (or deal
     title when there is no lead). Set `deal.customerId` and `lead.convertedCustomerId` in
     the same transaction.
4. Create the draft through the existing estimate/invoice creation logic in the same
   transaction. Known fields filled in: `customerId`, `customerName`, `currency` =
   `deal.currency`, `date` = the command date (period lock rules apply as for
   `invoice.create`), labels from the deal placed on the line's `dimensions`, metadata
   `crmDealId` and `crmDealTitle`. For a non-zero expected amount, one draft line:
   `description = deal.title`, `quantity = 1`, `rateCents = expectedAmountCents`,
   `amountCents = expectedAmountCents`. No account or tax rate is invented. Status is draft
   only; nothing posts until a person uses the existing send/post flow.
5. Append the new document id to the deal's `estimateIds` or `invoiceIds`. Write history
   through the audit log. Return `{ dealId, customerId, customerCreated, estimateId?,
   invoiceId?, created }`.

`crm.dealestimate` and `crm.dealinvoice` are `apiKeyScope: 'write:transactions'` (they make
a document). Lead and deal commands use `apiKeyScope: 'write:customers'`. `crm.stages` uses
`write:workspaces`.

"Won" and "paid" are separate readings. `won` is `deal.stage === 'won'`. `paid` is read
from the linked invoices with the existing open/paid helpers and payment allocations, per
invoice currency. Nothing writes `paid` onto a deal. Winning a deal makes no invoice and
makes no entry. Making an invoice does not win a deal.

### Reads, Flo and connected apps

- New read routes, mounted with `workspaceRoutes.ts`:
  `GET /api/v1/workspaces/:workspaceId/crm/leads`,
  `GET /api/v1/workspaces/:workspaceId/crm/deals` (list, search, filters),
  `GET /api/v1/workspaces/:workspaceId/crm/deals/:dealId` (details, linked estimates,
  invoices, paid amounts, notes, tasks, history), and
  `GET /api/v1/workspaces/:workspaceId/crm/forecast` (dates, optional conversion rate).
  Every route checks membership, role read access and the central company scope before it
  reads. Totals, search and CSV export use the same `visibleDeals` result.
- Flo and connected apps read through the existing record reads: add `leads` and `deals` to
  `READ_COLLECTIONS` (`src/server/services/sandboxTools.ts`) and `PARTNER_COLLECTIONS`
  (`src/lib/agentPartnerContract.ts`), add reviewed fields to the field policy, and apply
  the company scope (assistant world scope) to `list_records`, `get_record` and
  `search_records` for these collections. No new assistant read tool is added; the existing
  tool count stays 15. The forecast is a read route; a CRM screen and a read-only client
  call the same route.
- Flo and connected apps prepare changes through the existing draft review flow:
  add `'crm'` to `STEP_AREAS` in `src/server/services/agentOperations.ts` so
  `crm.leadcreate`, `crm.leadupdate`, `crm.dealcreate`, `crm.dealupdate`, `crm.dealstage`,
  `crm.dealestimate`, `crm.dealinvoice` and `crm.stages` can be drafted and wait for a
  person. Add the remove commands to `STEP_DENIED` (a person removes a record; an app
  prepares changes). `preview` states the fields and the draft customer/document the
  person will get. A draft changes nothing until the person accepts it.
- `src/areas/assistant/domain/personOnly.ts` currently says leads and opportunities are
  "not here". Update that rule and its test to say CRM leads and deals are now prepared as
  drafts; all other rules keep their tests.

## 4. Forecast function

Pure module `src/areas/crm/domain/forecast.ts`. It gets deals, stages, scope, a date range
and an optional conversion; it reads no data and fetches no rate.

```ts
export type ForecastRate = { from: string; to: string; rate: number }; // 1 unit of `from` = rate units of `to`

export interface ForecastInput {
  deals: Deal[];
  stages: Array<{ id: string; name?: string }>;
  scope: CompanyScope;
  months: { from: string; to: string }; // YYYY-MM, inclusive
  conversion?: { targetCurrency: string; rates: ForecastRate[] };
}

export interface ForecastRow {
  month: string | 'no-date';
  stageId: string;
  currency: string;             // the deal currency; never mixed with another currency
  count: number;
  expectedCents: number;        // integer minor units of `currency`
  kind: 'expected';             // every row says it is expected
  converted?: {                 // only when the caller gave an exact rate for this pair
    currency: string;
    rate: number;
    amountCents: number;        // integer minor units of the target currency
  };
  missingRate?: true;           // conversion asked, no exact rate supplied: shown, never guessed
}
```

Rules:

- Only open deals: skip `won` and `lost`. Remove deals outside `scope` first.
- Group by month of `expectedCloseDate` (or `no-date`), then by stage id, then by currency.
- Sum integers in minor units. No `* 100`, `/ 100` or `toFixed`. Use the shared minor-unit
  helper for conversion and round half away from zero, once per row, into the target
  currency's minor units (USD, JPY 0 decimals, KWD 3 decimals).
- No conversion unless the caller names `targetCurrency` and passes the exact rate for
  that currency pair. A missing or non-positive rate sets `missingRate: true` and leaves
  the row in its own currency; it never looks up or invents a rate. A rate is printed on
  the figure that used it.
- Every row and every screen total has `kind: 'expected'`, rendered with the word
  "Expected" next to the figure.
- No function in this module reads invoices, payments or reports. Expected money is never
  added to real money in any total.

## 5. Screens and files

All new UI files are in `src/areas/crm/ui/`. Shared pieces are used, not copied:

- **Board:** share the board parts from `ProjectPipeline.tsx`. Extract the reusable column,
  card, drag/drop and "Move to…" menu into `src/ui/StageBoard.tsx` (final home), with a
  screen-reader live message that says where the card went. `ProjectPipeline.tsx` is
  changed to use it (small change; existing behavior kept). The CRM board adds keyboard and
  touch move through the same "Move to…" menu, plus mouse drag.
- **Notes:** `RecordNotesPanel` with lead/deal types and the CRM save callback.
- **History and activity:** share the row view inside `CustomerActivityTimeline.tsx` by
  extracting `src/ui/ActivityTimeline.tsx`; `CustomerActivityTimeline` uses it (thin
  wrapper, old behavior kept). The deal history shows deal created/updated/stage changes
  (from audit logs), notes, tasks, linked estimates and invoices, payments and who did
  what when.
- **Tasks:** use `src/areas/work` task domain, commands, and task UI pieces. Add lead/deal
  as record types so a task links to the deal and opens it.
- **Customers, estimates, invoices:** use existing commands, forms, dialogs and documents;
  the deal conversion calls the existing logic.

Screens:

| Screen | File | Contents |
| --- | --- | --- |
| CRM page | `CrmView.tsx` | Tabs: Board, List, Today, Forecast. One main button on the screen: New deal (and New lead beside it as a tonal action). Filters and search, loading/empty/failed/refused states. |
| Board | `CrmBoard.tsx` | One column for each open stage, plus Won and Lost. A card opens the deal page. Move with mouse, touch and keyboard ("Move to…"), live announcement. Column totals are expected and per currency. |
| List | `CrmListView.tsx` | Shared `TanStackDataGrid`: title, customer/lead, company label, stage, expected amount with currency, expected close date, owner, won/paid as two columns. Filters and search. |
| Deal page | `DealPage.tsx` | Details edited in place (`InlineEdit`), labels, owner, stage, lost reason; "Make estimate" and "Make invoice"; notes; tasks; linked estimates, invoices, paid amounts; history. Won and paid are two separate badges. |
| Lead form/page | `CrmLeadForm.tsx` | Add/edit lead; duplicate warning with the known match; notes; "Make deal" action. |
| Deal form | `CrmDealForm.tsx` | Add/edit deal with customer or lead, amount and currency, close date, owner, stage, labels; money field uses the shared input and minor units. |
| Today | `CrmToday.tsx` | "What to do today": open tasks about leads/deals due today or late, assigned to the person (with a toggle for everyone), add task with a day, tick done. Reuses the task commands. |
| Forecast | `CrmForecastView.tsx` | Open deals by month and stage; each currency separate by default; optional conversion only with a stated rate typed by the person; every figure says "Expected"; export CSV through `src/areas/crm/ui/crmExport.ts` using the shared CSV writer with currency. |
| Stage settings | `CrmStageSettings.tsx` | List of open stages: rename, add, reorder, remove with refusal reason; Won and Lost shown as fixed. Uses `crm.stages`. |

Other files touched:

- `src/config/registry.tsx`: one lazy CRM entry and one `APP_TABS` row (minimal change;
  #1965 edits this file for the email inbox).
- `src/areas/platform/domain/screenAccess.ts`: add `crm` to `SCREEN_ACCESS_IDS`.
- `src/areas/platform/domain/pageAccess.ts`: page label suffix if the tab has a module.
- `src/areas/crm/help.ts` and locale files `src/locales/{en,he,es}/crm.json`, plus area help
  and menu labels in the shared locale tables. English, Hebrew (RTL) and Spanish. No text
  written in components.
- `src/server/routes/workspaceRoutes.ts`: mount CRM read routes (one line; #1965 and #1810
  also edit this file).
- `src/tests/schema-drift.test.ts`: add `crmStages` (new workspace field, recipe 3).
- `docs/FOR_YOU.md`: CRM owner questions with safe defaults (see below).

UI rules: shared `.btn-*` family and `AsyncButton` with `loadingText` and `aria-busy` for
saves; `useDialog`/`useGuardedClose` for windows; `.option-state` for view/segmented
choices; `ExpandableSection` for sections; `.input-field` for every field; 44 px targets;
logical start/end utilities and RTL; dates in the person's format; amounts through `Money`
or `formatCurrency` with their currency; loading, empty and refused are different states.

## 6. Tests to write

One test for each rule that may never break (prompt, "Rules that may never break"):

1. **A lead or a deal posts nothing.** Create a lead and a deal, move it through stages to
   won and to lost: no transaction, journal entry or payment is created; P&L, balance
   sheet, trial balance and AR aging are byte-identical before and after. Real database.
2. **Expected money never stands in the same total as real money.** Forecast totals carry
   `kind: 'expected'`; no screen or report adds them to invoice/payment/report totals; unit
   and rendered screen test, plus CSV export.
3. **"Won" is not "paid".** A won deal with no invoice shows won and not paid. An invoice
   and payment made outside the deal stay paid only through the invoice; paying an invoice
   does not move the deal; winning does not mark paid. Real database and screen test.
4. **Income follows the accounting rules when an invoice is made, never when a deal is
   won.** Winning a deal posts nothing. Making a draft invoice posts nothing. Posting or
   sending the invoice follows the existing invoice path and the existing reports show the
   income only then. Worked figures in USD, JPY and KWD.
5. **A company is one of the labels, not a customer.** Two deals for one customer under two
   company labels work with the same customer; no customer is created for a label; the
   customer list count does not change; label ids and values are checked against the
   workspace; a workspace with a world axis requires the company label.
6. **Losing or deleting a deal never changes or deletes an estimate, an invoice or a
   payment.** Make estimate, invoice and payment, then lose and then delete the deal: all
   three still exist with the same amounts, dates, links and status; no posting changes.
   Real database.
7. **Amounts are whole numbers in the smallest unit of their currency.** Reject decimals,
   negatives, strings and missing currency. Worked figures in USD, JPY (no decimals) and
   KWD (three decimals), using the shared currency test helpers. Forecast and conversion
   tested with the same currencies; conversion only with a stated rate.
8. **Another business gets nothing; one company only; viewer changes nothing.** Other
   workspace gets empty list/404 for reads, updates, stage moves, deletes, conversion and
   forecast. Assistant company scope hides other companies in list, board totals, search,
   deal page, forecast, CSV export, Flo read tools and connected-app list/get/search; a
   hidden deal is refused on every write. Viewer reads but every CRM write command is
   refused. Real database and route tests.

Tests for the other requirements:

- **Leads and duplicate warning:** email, phone or tax number known in leads or customers
  gives a warning (with the match) and does not block. Normalization tested (case, spaces,
  punctuation).
- **Board and stages:** mouse, touch and keyboard move; `aria-live` says where the card
  went; "Move to…" menu; won and lost always present; stage settings rename/add/remove;
  removing a stage with open deals is refused; reserved names refused.
- **Deal to customer and invoice:** first call creates one customer and one draft with
  known fields; second call and two concurrent calls make one (real database concurrency);
  retry with same operation id returns the same answer; duplicate customer match reuses
  one customer; several matches ask to choose; viewer refused; other workspace and hidden
  company refused; no posting until the existing send/post flow.
- **Tasks and notes:** lead/deal can be the record of a task; a task due today shows in
  "What to do today"; tick done; notes save through CRM update and stay on the deal; a
  viewer sees notes but cannot add one.
- **History:** deal page history shows created, field changes, stage moves, notes, tasks,
  estimates, invoices, payments, with actor and time; losing/deleting does not rewrite
  history of linked documents.
- **Forecast:** by month, stage and currency; won/lost excluded; scope applied; per-currency
  rows never mixed; conversion with stated rate only; missing rate sets `missingRate` and
  never invents one; every figure says expected; export matches screen; USD/JPY/KWD.
- **Flo and connected apps:** reads of `leads`/`deals` honor scope and field allowlist;
  a prepared change waits for a person and changes nothing until accepted; a person accepts
  and it applies once; claiming a change twice acts once; viewer/preparer without role is
  refused; assistant company scope enforced; `personOnly` test updated for the new CRM
  rule.
- **Migration:** applies on a fresh test database, applies twice safely, keeps records
  created before it, checksums updated, RLS tests pass (same workspace read, other
  workspace denied, browser write denied, unknown key denied, two-step policy).
- **Browser journey (done means):** on the local test database, a person adds a lead and
  makes a deal, moves it on the board, sets a follow-up task in Today, makes an estimate,
  wins the deal, makes the invoice and records a payment. The books show the invoice and
  the payment only. The deal shows "won" and "paid" as two separate things. Run at 390 and
  1280, light and dark, English and Hebrew.

Checks before the one push: `npm run ready`; targeted suites only (no full suite);
migration checksums; `npm run pins` and read the changes; look at the screens yourself at
390/1280, light/dark and Hebrew before pushing.

## 7. Open pull request overlap (27 Dec list)

Other open PRs change these files my plan touches. I keep each change in these files small
and will say so on the board.

| File | Open PR | My change |
| --- | --- | --- |
| `src/components/common/RecordNotesPanel.tsx` | #2015, #1980, #1974 | Add lead/deal types and optional save callback. Small. #2015 is left alone. |
| `src/config/registry.tsx` | #1965 (K-35 email inbox) | One CRM lazy entry and one `APP_TABS` row. Touch no inbox file. |
| `src/App.tsx` | #2009, #1952 | Small route/import line only if needed. |
| `src/server/routes/workspaceRoutes.ts` | #1965, #1810 | Mount CRM read routes: one line. |
| `src/lib/agentPartnerContract.ts` | #1958 (draft, six explain tools) | Add `leads` and `deals` to `PARTNER_COLLECTIONS` only. |
| `docs/FOR_YOU.md` | #2014, #1969, #1965, #1762 | Add one CRM section at the top; keep other lines untouched. |
| `src/server/commands/estimates.ts`, `src/server/commands/documents.ts` | #1969, #2014 | Not edited. Call existing estimate/invoice logic. |
| Sales, work and tasks UI (`EstimatesView`, `TasksView`, `ProjectActivities`, `ProjectRecordPage`) | #2015, #2009, #1986, #1974 | Not edited unless a small task/notes type change needs it; shared changes stay in `src/areas/crm/` and `src/ui/`. |
| `src/locales/{en,he,es}/*.json` | #1986, #1977, #2014, #1965, #1952 | Add new keys only; do not rewrite other agents' rows. |

## 8. One draft pull request?

Yes: all eight build items go in **one draft pull request** for the whole CRM, as the
prompt asks. That is leads, deals, board and list, deal page, deal to estimate/invoice,
follow-up tasks and "What to do today", forecast, and the commands for connected apps and
Flo. It is a large pull request; the design above keeps it one branch with one push after
`npm run ready`. If AI #1 asks to split it later, the natural cut is after item 5 (core CRM
and conversion) with forecast and app commands second, but I will not open a second PR
unasked. The pull request marks "Needs independent audit" for: access by company, the step
from deal to customer and invoice, the forecast by currency, and the migration.

## 9. Questions for the owner (`docs/FOR_YOU.md`)

The prompt says do not guess these. Safe defaults are used and written in `docs/FOR_YOU.md`:

- **One company per person:** use the safe default: one central company filter on deals'
  company label, enforce the existing assistant scope now, and design it so a per-person
  company limit can be added later without a rewrite. No new per-person scope in this PR.
- **Plans, limits, price, retention:** the CRM is on for every workspace; no lead or deal
  count limit; no price change; leads and deals are kept with the workspace until the
  workspace is purged (no automatic deletion).

## 10. Local test database used for this work

A local PostgreSQL 16.16 was started at `127.0.0.1:55433` (data in `/tmp/lf-pg-data`),
database `lf_test`, migrated with `npm run db:test-setup`, and `npm run test:rules` passed
("ALL RLS TESTS PASSED"). It is a plain local database, never Supabase or live. The exact
commands are in the reply and in the pull request. If the sandbox is archived, the server
and `/tmp` files do not survive; run the setup again before the migration tests.
