# Structure: one end design (AI #21, Step 1)

Design only; no code moves. AI #1 agreed with this page (comment 8051872180) and #1702 is merged. Step 3 (moves) waits
for #1707 to merge.
Step 2 has begun on #1707: the counted structure guard and the shared file-set helper (point 1 of AI #1's review).
Keep behavior, figures, permissions, API answers and saved data the same.

Measured on `main` (25 Dec, `92162c6a8`): **2,467** source files in the old folders (`structure-baseline.json`),
**51** production files outside `src/server` importing `src/server/reports` (counted list in the same file), **1**
existing impure file in `src/kernel`, 46 write routes outside commands (all 46 have a reviewed protocol reason and test in
`scripts/command-route-protocols.ts`), 764 screen files, 593 server source files. HARD-11 is part of this work.

## 1. Business areas and ownership

| Area | Owns |
| --- | --- |
| **Accounting** | Chart, journals, ledger door (only posting place), periods/locks/close, labels, consolidation, FX revaluation. |
| **Sales** | Customers, quotes, orders, invoices, customer credits, returns, price lists, sales reps, payment links/signing. |
| **Purchases** | Vendors, purchase orders, bills, vendor credits, approvals, returns, vendor portal/uploads, evidence to draft bills. |
| **Banking** | Bank feeds/lines, rules, matching, reconciliation, payments, deposits, clearances, refunds, write-offs. |
| **Stock** | Items, moves/transfers, counts, valuation/costing, consignments, landed cost, revaluation, closing. |
| **Assets** | Asset register, place in service, transfers, maintenance, depreciation, disposal. |
| **Payroll** | Employees, pay runs, payroll import, pay and deduction records. |
| **Work** | Projects, tasks, time entries, rates, billable hours. |
| **Tax** | Tax codes, dated rules/profiles, sales/purchase tax, returns, compliance reports/filings. |
| **Reports** | Report contracts, pure report functions, explain/drill-down, registry, exports, scheduled reports. |
| **Assistant** | Flo turns/sandbox proposals, memory/quality, partner surface (grants, evidence, drafts, work requests, handoffs), agent runs. |
| **Platform** | Workspace lifecycle, auth, roles/access, API keys/partner auth, billing/quota, settings, audit, notifications, storage, jobs, events/webhooks, integration/extension runtimes, i18n, app shell. |

Shared code with no area lives in `src/kernel/` (pure primitives) or `src/ui/` (design system and shared browser shell).

## 2. One area's folders and import rules

```
src/areas/<area>/
  model.ts      saved record schemas (Zod) and the TypeScript types inferred from them (`z.infer`), pure
  domain/       pure rules/calculations (money with its currency; no I/O, fetch or wall-clock)
  reads/        pure read/report functions shared by screen and server; every filter applied or refused
  commands/     input schema, roles, apiKeyScope, risk, peopleOnly, preview, handler(tx), audit, inverse, describe
  server/       server-only services, DB inside commands, jobs, provider adapters
  routes.ts     thin HTTP: auth/role middleware, validate, call command or read (or routes/ when many)
  ui/           React screens/components/hooks
  public.ts     only browser-safe entry other areas/screens may import
  server.ts     only server entry other areas may import
  help.ts       help rows for this area's pages, by text ID
```

| Layer | May import | Must not import |
| --- | --- | --- |
| `kernel/` | `kernel/` and pure utility packages | **any area (including another area's `public.ts`)**, `src/ui/`, old places, `server/`, `commands/`, DB, React, fetch, wall-clock `Date` |
| area `domain/`, `reads/` | `kernel/`, own `domain`/`reads`, other areas' `public.ts` | `server/`, `commands/`, DB, React, fetch, `Date.now()` |
| area `ui/` | own and other areas' `public.ts`, `kernel/`, `src/ui/`, `src/ui/state/` | any `server/` or `commands/` |
| area `commands/` | own `domain`/`reads`, platform command types/runner, posting via Accounting's ledger door | `routes.ts`, `ui/`, raw HTTP |
| area `server/` | db/auth/platform server, own `commands`/`domain`; another area via its `server.ts` | writing another area's records or the ledger directly |
| `routes.ts` | auth middleware, command definitions, `reads/` | business maths, direct DB writes |

**Until the shared parts have moved** (steps 4 to 6 of section 5: money, dates, tables, hooks, stores, the database layer), area
code may use them in their old folders. Not allowed there either: `domain/` and `reads/` using `components`, `core`, `hooks`, `stores`,
`services`, `firebase` or `src/server`; `ui/` using `src/server`; `server/`, `commands/` and `routes.ts` using screens, hooks or stores. `kernel/` and `src/ui/`
use no old place. A folder that has moved is added to `OLD_PLACES_OUT_OF_REACH` in `scripts/structure-baseline.ts`. (25 Dec: without this,
closed old folders plus no use of them left no place for any new feature.)

`kernel/` is its own row: it is shared by every area, so it may import nothing from any area. Area `domain/` and `reads/`
are shared inside their area and may use another area's browser-safe `public.ts`; `kernel/` may not.

Only **Accounting** writes ledger entries, inside its ledger door. Extensions follow the same boundary (DA-04): no database handle,
no direct ledger door/accounting service; they use commands, the posting port and context.

**Where a document's entry is worked out.** Which lines a document posts is a pure rule of the area that owns the document
(e.g. invoices in Sales; bills and vendor credits in Purchases). The shared parts every posting uses (`postingCore`, labels)
are Accounting's `public.ts`. Writing is only the Accounting ledger door, inside the caller's transaction. Today
`services/ledgerPost` mixes these three jobs: `creditPosting.ts` holds both a customer's credit and a supplier's; it splits by
document owner (customer credit rule to Sales, vendor credit rule to Purchases), both call the shared parts from Accounting's
`public.ts`, and only the ledger door writes. The existing browser callers of pure posting helpers follow the pure rules to
the owning area's `public.ts`/`reads/` (or `src/ui/` for browser-only helpers).

**How two areas save together (one transaction).** A document, its entry, its stock move and its history are saved in **one
transaction**. One command owns that transaction and passes it (`tx`) to the other area's `server.ts` function. The called
`server.ts` function uses the caller's `tx` and never opens a transaction of its own; it does not call back to the area that
called it. The calling command owns the transaction and its outcome; the called area owns the rule for its own records (what
is paid on an invoice or bill; what lines an invoice posts). Calls between areas are one way, so no circle can arise:

| Direction | Allowed call | Who owns the transaction | Who owns the record change |
| --- | --- | --- | --- |
| Operational areas (Sales, Purchases, Banking, Payroll, Assets, Work, Tax) → Stock | Stock move, valuation, COGS via Stock `server.ts` | the calling command's `tx`; Stock never opens its own | Stock owns its move/valuation rule |
| Operational areas and Stock → Accounting | ledger posting via Accounting's ledger door | the calling command's `tx`; Accounting never opens its own | Accounting owns the ledger door and posting |
| **Banking → Sales** | write what is paid on the invoice and change its open balance via Sales `server.ts` | Banking payment command's `tx`; Sales never opens its own and never calls Banking back | Banking owns the payment; Sales owns the invoice and paid-field rule |
| **Banking → Purchases** | write what is paid on the bill and change its open balance via Purchases `server.ts` | Banking payment command's `tx`; Purchases never opens its own and never calls Banking back | Banking owns the payment; Purchases owns the bill and paid-field rule |
| **Work → Sales** | create the invoice and mark the hours or job as billed via Sales `server.ts` | Work billing command's `tx`; Sales never opens its own and never calls Work back | Work owns the hours/job; Sales owns the invoice rule |
| **Never** | the reverse call (Sales or Purchases → Banking/Work; Stock or Accounting → an operational area) | — | a later step uses an event/outbox row, or a read through `public.ts` |

So Accounting and Stock are called downward, and the two one-transaction operational calls go in one direction only: Work to
Sales, Banking to Sales and Purchases. Sales, Purchases, Work and Banking never call each other back; if they need to know
something later, they use the way back below. For example Sales → Stock → Accounting is allowed, and never the reverse.

**What happens when a later step needs to ask something back.** A later write is an event/outbox row written in the same
transaction as the change; its handler runs later in its own command transaction and calls only in the allowed direction.
A later question that is only a read uses the other area's `public.ts`/`reads/` (browser-safe) or its `server.ts` read; a read
never writes, never opens a transaction and never changes a balance. If a new need wants a synchronous call back (for
example Sales asking Banking or Work to change something), it is not allowed; design it as an event, or as a command in the
area that owns the change. No forwarding files: callers move with the file.
One home per kind: rules in `domain/`, saved schemas and types in `model.ts`, writes in `commands/`, reads/reports in `reads/`,
server work in `server/`, screens in `ui/`, text in `src/locales/<lang>/<area>.json`, help in `help.ts`, generated files in
`src/generated/`, shared primitives in `src/kernel/`, shared UI in `src/ui/`. Tests stay in `src/tests/`.

**Checks must see old and new places.** `scripts/source-sets.mjs` is the one shared answer to "all server files"
(`allServerFiles`, `allServerFilesWithEntry` with `server.ts`/`api/`), "all screens" (`allScreenFiles`) and "all shared code"
(`allSharedCodeFiles`, plus `allSourceFiles`). It knows today's folders and the final places: `src/server` and an area's
`server.ts`/`server/`/`commands/`/`routes.ts` are server files; `src/components`, `src/ui` and an area's `ui/` are screens;
`src/lib`, hooks, stores, services, `src/kernel` and an area's `model.ts`/`domain/`/`reads/`/`public.ts`/`help.ts` are shared
code. Every check that reads a folder set (62 files in `src/tests`, `scripts` and `.github` name today's folders; examples named
in review: `scripts/quality-metrics.ts`, `security-sec5-keys-stepup-outbound.test.ts`, `aud05-job-registry.test.ts`,
`scripts/api-ui-parity.mjs`, `scripts/i18n-server-sentences.ts`) must use this helper, never only an old folder name. The five
named checks use it now in #1707; each move pull request switches any remaining check for the folders it moves. Record what
each check reads before and after the move; the count may not drop. `src/tests/source-file-sets.test.ts` fails when a source
file under `src/` belongs to none of the known places and holds the recorded read-count floors.

**Generated files and merge conflicts.** `src/generated/` is output only: regenerate it (today `npm run commands:generate`
for `src/generated/commands/*` and future tool output), never edit it by hand. Every command change moves generated
`assistant/tools.json` and the assistant version pin, and open branches today fight over the same hand-made number. The
version pin is worked out from the content (a hash of the generated tool/schema content), not a hand-made number, so two
different command sets get different pins without editing the same constant. A merge conflict in generated files is resolved
by rerunning the generator, not by merging hand edits. Generated files are skipped by the hand-written source counts.

## 3. One feature, described once

A **write feature** is one command definition in its area: strict `input`, `roles`, `apiKeyScope`, `peopleOnly`, `risk`, `preview`,
transactional `handler(tx)`, `audit`, `inverse`, `describe` (sentence, example, refusals with code/when/next). `executeCommand` is the
single gate: sign-in, role, workspace, plan/quota, period lock, idempotency, transaction, audit, events/outbox, extension bridge.
`npm run commands:generate` produces schemas/manifests, Flo tools, API/OpenAPI docs and partner action catalog from it. Screen, Flo,
public API and outside-agent `actions/find`/drafts all come from it; permissions come from `roles`/`apiKeyScope` and authz lists;
history from `audit` and events; undo from `inverse`; repeat-safe from the same idempotency key.

A **read feature** is one report/query contract: report id, parameter allowlist, scope/currency/basis, pure function in the owner's
`reads/`, registered once. Screen, API route, Flo tool, outside-agent report, export and explain call that function. Unknown filters
are refused, not dropped. No second browser calculation.

**One saved field, described once (HARD-10).** Today one optional field is written by hand in several places: the type
(`src/model/documents.ts`), the schema (`src/schemas.ts` or the area schemas), the `lf_rules` migration and its checksum,
`src/tests/allowed-fields-guard.test.ts`, `documentChangedMeanwhile.ts`, the generated schemas and the assistant version pin.
That is the opposite of described once. The rule: the **schema in the area's `model.ts` is the one definition**; the
TypeScript type comes from it (`z.infer`); the allowed-fields guard, the "changed meanwhile" field list and the text of the
`lf_rules` migration (`allowed_keys`/`immutable_keys` and checks) come from that schema through a generator or a check; the
generated schemas and the assistant version pin follow the same content and pin rule. A person changes the schema and runs the
generator; the checks fail if a generated or hand-written copy disagrees. The migration is still committed with its checksum
after the generated text is reviewed.

**Both languages:** each human text (screen, help, PDF/email, command `describe`, refusal message) refers to a text ID in
`src/locales/<lang>/<area>.json`, per `docs/design/I18N-ONE-TABLE.md`. Codes/fields decide behavior, never words; saved text stays as
saved. Command `describe` and some server messages are English strings today; they move to text IDs as I18N reaches them, same table.
**Extensions** declare manifest (custom fields, views, report contributions, commands, event handlers) once and use the same command
machinery and posting port; a pack is only off by default.

## 4. An outside agent working a whole day alone

| Need | Exists today | Missing |
| --- | --- | --- |
| Find what it may do | `/api/v1/agent/v1`, OpenAPI/MCP, `capabilities.read`, `actions/find`, command `describe`, grants/scopes/policy/role/plan checked per request, `books.read`. | One answer combining allowed operations with current owner limits and plan state. |
| Preview | `drafts.prepare` puts up to 50 steps in one sandbox draft; planner shows counts, eligibility, exclusions, amounts; old/new values shown; person reviews. | A preview that leaves no draft; today preview means preparing a draft. |
| Retry safely | `Idempotency-Key`/operation identity on commands, evidence, proposals, work requests; implicit idempotency for money; Flo turn IDs; token rotation in one transaction; drafts/record re-check state in the transaction. | Read-back of a draft/record result by the agent's own operation key after a lost response; `status.read` covers evidence, work requests and proposal links, not every action. |
| Continue after a stop | Grants, refresh tokens, drafts, work requests, UTC schedules persist; internal agent runs have queue/pause/resume/cancel/lease fencing; handoff has claims/expiry. | No partner-visible durable multi-step run with checkpoint/cursor resuming after a disconnect; schedules only trigger a reminder/draft; internal run worker is not a partner surface. |
| Clear refusals | `normalizeAgentError` gives one envelope (status, code, message, retryable, correlationId, details); contract-version refusals; command codes and `describe.refusals` with next steps. | Codes/next steps are not uniform across partner routes and commands; command/refusal text is not yet in both languages. |
| Limits | 1,000 rows/answer; 50 steps/draft; daily draft allowance; 90-day evidence retention; sensitive fields hidden; owner-set recording amount/kinds; schedule once per slot. | Caller cannot read remaining allowance and current limits in one contract before acting. |
| A person's approval | Partner never accepts/approves/posts/pays/deletes/closes; steps wait for accept/edit/drop; recording alone is off unless owner turns it on with amount/kinds; high-risk needs the person's second step; handoff gives one named accountant one claim. | General draft outcome (accepted/changed/rejected) is not one consistent next-step answer back to the agent. |

The rule stays: an outside agent proposes; a person decides money, access, payroll, periods and settings.
The four most important gaps are tracked in `docs/TRACKER.md` as OR-5 to OR-8: read back a result by the agent's own key;
remaining limits in one answer; a run that goes on after a stop; one answer about what the person decided.

## 5. Where each present folder goes, in which order, with risk

Skip a hot area while another agent has open changes there. Each move is one pull request: move first, duplicate removal in a separate
commit, big-file splits by responsibility. Same tests pass without weakening; money areas compare USD, JPY and KWD figures; saved data
uses a real database. Each pull request updates `RECIPES.md`, `AGENTS.md`, switches the checks that read the moved folders to
`scripts/source-sets.mjs`, records the before/after read counts (the count may not drop), and lowers the counted guard number.

**Order of moves: 1 generated files, 2 Assets with only the shared pieces Assets needs, 3 review the results and correct the design,
then the rest.** Wide shared moves (all of `src/kernel`, the whole design system, all of Platform) wait until after the Assets
review because they touch nearly every open pull request. No open pull request touches the asset files now, so Assets is quiet.

| Order | Present folder | Goes to | Risk |
| --- | --- | --- | --- |
| 1 | `commandSchemas.generated`, `commandManifests.generated` (and future tool output) | `src/generated/commands/*` (regenerate; content-derived assistant version pin) | Low; mechanical |
| 2 | **Assets only**, plus only the shared pieces Assets needs: `components/assets`, `commands/assets.ts`, asset* services, asset/depreciation rules in `lib`, `accounting/depreciation.ts` | `src/areas/assets/` — **first complete area example**; shared primitives/UI Assets uses move only if Assets needs them now | Medium: money/depreciation + DB; worked figures, audit; quiet now |
| 3 | **Review and correct the design** (not a move): compare read counts before/after, helper sets, guard numbers and the Asset PR lessons; update this page, `AGENTS.md`, `RECIPES.md` before the rest | this file | Low |
| 4 | `src/kernel` + pure `src/lib` primitives (`currencyMinorUnits`, `cents`, `moneyFormat`, `calendarDate`, `documentTotals`, `postingCheck`, `periodLock`, validation) | `src/kernel/` (imports no area) | Low behavior, wide imports, medium conflict |
| 5 | `components/{ui,common,layout}`, `core/layout`, shared `hooks`, `stores` | `src/ui/` (`state/` for stores); area hooks to their area | Medium visual/conflict; UI tests as proof |
| 6 | `server/{db,auth,middleware,http,utils,config,events,jobs,storage}`, `entitlementGate.ts`, `quotaMeter.ts`, command registry/runner; platform services/routes; `modules/billing`; `core/auth` | `src/areas/platform/` (`server/`, `commands/`, `ui/`) | Medium behavior, high auth/DB/limits sensitivity; audit |
| 7 | Payroll: `components/hr`, `commands/payroll.ts`, pay-run services | `src/areas/payroll/` | Medium: personal data, pay maths |
| 8 | Tax: `accounting/tax.ts`, `lib/tax/*`, tax rules/profiles/returns, tax UI/routes/services | `src/areas/tax/` | High: tax rules/filings; unknown owner rule stays blocked |
| 9 | Stock: `components/inventory`, inventory/stock code, `accounting/inventory.ts`, valuation rules | `src/areas/stock/` | High: valuation/COGS |
| 10 | Banking: `components/banking`, bank/Plaid/reconciliation/payment code, `lib/banking` | `src/areas/banking/` | High: money movement/provenance |
| 11 | Purchases: `components/purchases`, bill/PO/vendor/credit/approval/portal code | `src/areas/purchases/` | High: bills/credits/approvals |
| 12 | Sales: `components/sales`, quote/estimate/order/invoice/credit/return/price-list code | `src/areas/sales/` | High: invoices/credits/revenue |
| 13 | Accounting: chart/journal/periods/dimensions/consolidation, `accounting/{posting,close,allocations,fx,money}`, `kernel/ledger`, `server/services/ledgerDoor`; `services/ledgerPost` splits: shared `postingCore`/labels → Accounting `public.ts`, document-specific line rules → owning area `domain/`, writing → ledger door | `src/areas/accounting/` | Highest: ledger door/period locks; strictest audit |
| 14 | Work: `components/projects`, project/task/time code | `src/areas/work/` | Medium: time billing (leave while AI #7's PRs are open) |
| 15 | Reports: `server/reports/*`, `components/reporting`, report routes/contracts, exports | `src/areas/reports/` (pure functions in `reads/`; removes the 51 allowed `client → server/reports` imports) | Medium-high: figures identical |
| 16 | Assistant: `components/intelligence`, `ledger/AskLoop`, Flo/agent services, sandbox review, partner routes/runs | `src/areas/assistant/` | High: access/approval/evidence/idempotency |
| 17 | Remaining `src/lib`: area rules → `domain`/`reads`; browser helpers → `src/ui`; DB/local store → platform; i18n → `src/locales`/platform | owning area/shared layer | Medium; done with each area |
| 18 | `src/model`, `src/types.ts`, `src/domain`, `src/modules`, `src/plugins`, `src/services`, remaining `src/server/{routes,services}` | owned records → area `model.ts`; shared shapes → `src/kernel`; `TruthEngine` → reports/kernel; delete `plugins`; rest → areas | Medium; `types.ts` stays only until callers move, then deleted |
| 19 | `src/extensions` | stays as the one extension boundary (`contract`, `runtime`, `loader`, installed packs) | Low; already guarded |

Step 15 moves `src/server/reports`, turning all 51 allowed client imports into `lib/kernel → area reads`; the guard's allowed
list then falls to 0 and stays closed. HARD-11 files (Sales, Purchases, Reconciliation, Ledger, estimates, BillModal…) split by
responsibility in their area move or follow-up, lowering the count each time.

## 6. Decided against, and why

- **Rewrite/new framework**: no; behavior, permissions, saved data and API answers stay.
- **Layer-first folders only** (`src/lib` for all rules, `server/services` for all services): this caused the flat 686/269 folders.
- **One flat module folder mixing browser and server**: no; every area separates `domain/reads/ui` from `commands/server/routes`.
- **A second command/report/text system**: no; commands, report contracts, extension contract and one text table are the description.
- **Turning the 46 protocol routes into commands**: no. They are provider webhooks/events, sign-in/token/consent/upload/public-link
  protocols, external side effects (PDF/zip, email, AI, provider sync), per-item partial protocols, and private grant/evidence/sandbox
  rows with no book command actor. They keep their reviewed reason and test; book changes still run through command gates. Read-only
  POSTs keep their separate reviewed exceptions.
- **Moving tests into areas or leaving forwarding files**: no.
- **Splitting by line count**: no; split by responsibility.
- **Folding packs into core or moving `src/extensions` into an area**: no; it is the partner-facing boundary.
- **Each check keeping its own folder list**: no; checks use `scripts/source-sets.mjs`, which knows old and new places.

## 7. Test on paper: three unbuilt features

**A. HARD-10 — supplier credit to the expense account the person names (Purchases, Tax, Accounting).**
The real change in #1703 needed one optional field in the type (`model/documents.ts`), the schema (`schemas.ts`), the
`lf_rules` migration with its checksum, `allowed-fields-guard.test.ts`, `documentChangedMeanwhile.ts`, generated schemas and the
assistant version pin. In the end design the schema is the one definition: `src/areas/purchases/model.ts` defines the saved
schema and the type via `z.infer`; a generator/check derives the allowed-fields list, the changed-meanwhile field list and the
`lf_rules` migration text (with checksum committed); generated schemas and the assistant pin follow the content. Which lines
the credit posts is the pure rule `src/areas/purchases/domain/vendorCreditAccounts.ts` (named account/tax choice);
`src/areas/purchases/commands/vendorCredits.ts` owns the transaction (input, roles, preview, refusals, audit, inverse) and calls
`src/areas/purchases/domain/vendorCreditPosting.ts` for the lines; shared parts come from `src/areas/accounting/public.ts`
(`postingCore`, labels); writing goes only through `src/areas/accounting/server/ledgerDoor.ts` using the caller's `tx`.
Customer credits keep their own pure rule in Sales (the old `creditPosting.ts` splits by document owner). Screens:
`src/areas/purchases/ui/VendorCreditModal.tsx`; texts `src/locales/{en,he}/purchases.json`; help
`src/areas/purchases/help.ts`; tests (USD/JPY/KWD, wrong role/company, real DB). No special case: one command serves screen,
Flo, API, outside agent.

**B. OR-3 (left) — owner's own fields in the journal grid and reports (Platform, Accounting, Reports).**
`src/areas/platform/domain/customFields.ts` (moved `lib/customFields.ts`), `src/areas/accounting/reads/entryQuery.ts` (own-field
filter/column over entry metadata), `src/areas/accounting/ui/JournalView.tsx`, shared `useOwnFieldColumns` in `src/areas/platform/ui/`
or `src/ui/`, `src/areas/reports/domain/reportContracts.ts` (allow only defined journal field keys; refuse others), journal-based
report `reads/`, `src/areas/reports/ui/` column builder, `src/areas/platform/server/workspaceExports.ts` (reuse columns),
`src/areas/platform/commands/workspaceSettingsPanel.ts` (definitions already saved), `src/locales/{en,he}/{accounting,reports}.json`,
help rows, tests. No special case: one definition/column helper serves grid, report, export and search.

**C. K-35 — per-workspace inbox address (Platform, Purchases, Assistant evidence).**
Migration under `supabase/migrations/` (hashed inbox token/address, `lf_rules`, policies, RLS tests), `src/areas/platform/model/workspace.ts`,
`src/areas/platform/commands/workspaceInbox.ts` (owner-only create/rotate/revoke, preview, audit, inverse, `peopleOnly`),
`src/areas/platform/routes/inboundEmailRoutes.ts` (provider callback: signature over raw bytes, rate limit, token lookup; reviewed
protocol boundary, never posts), `src/areas/platform/server/inboxMailService.ts` (resolve workspace by hashed token, stage through
evidence intake, never create a bill), `src/areas/assistant/server/evidenceIntake.ts` (reuse), `src/areas/purchases/commands/vendorUploads.ts`
(accept makes draft bill only), `src/areas/platform/server/retentionService.ts` (expire forwarded files; legal hold),
`src/areas/platform/ui/settings/InboxSettings.tsx`, `src/areas/purchases/ui/InboxView.tsx`, `src/locales/{en,he}/{platform,purchases}.json`,
help rows, tests (wrong role/company, replay, bad signature, retention, migration). No special case: inbound is a protocol boundary;
settings is a command; book changes use existing commands.

## Review

AI #1 reviewed `74b5345c3` (comment 8050591801): direction agreed, five changes requested. This version addresses them:
shared file sets with a new-place-aware helper and counts (and #1707 starts the list), the one-transaction cross-area save rule
with the allowed direction, a separate `kernel/` row, one home for the document-entry rule with `postingCore`/labels in
Accounting's `public.ts`, the schema-as-one-definition rule for saved fields, the new order (generated → Assets → review → rest),
the four outside-agent gaps in `docs/TRACKER.md`, and the content-derived assistant version pin. AI #1 agreed with this
design (comment 8051872180); #1702 is merged. Step 2 work is in #1707. Step 3 (moves) waits for #1707 to merge. First area:
**Assets** (small, quiet); hot areas wait. The one-way operational calls (Work → Sales, Banking → Sales and Purchases) are
decided in §2 above, so Banking, Sales and Work can move later without a way back.
