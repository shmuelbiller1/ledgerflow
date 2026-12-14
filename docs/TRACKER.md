# LedgerFlow tracker (kept by Claude)

Finished items moved to [`docs/archive/TRACKER_DONE.md`](archive/TRACKER_DONE.md) on 20 Oct and 10 Nov 2026.


This is the working plan: what is done, what is next, and the full 864-item list. Claude
updates it as work lands. Things that need the owner are in [FOR_YOU.md](FOR_YOU.md).

**Automatic restart:** a Routine ("LedgerFlow: keep working (wakes this session)") wakes this
Claude session every 5 hours, so work continues by itself after a 5-hour or weekly usage limit
resets, and any approval still waiting is cancelled so the session can't stay stuck. (A version
that started separate new sessions did nothing: they had no code or connectors.) To stop it:
tell Claude, or delete it under Routines on claude.ai.

**Second AI:** if another AI works on the repository too, the lanes and the "who edits which
files" board are in [COORDINATION.md](COORDINATION.md).


**Setting up a fresh machine (for Claude):** Node 24 and PostgreSQL 16. Create a local test
database, apply `supabase/migrations/*` with `LF_TEST_DATABASE_URL=... npx tsx scripts/db-test.ts setup`,
then the checks: `npx tsc --noEmit -p tsconfig.json`, `LF_TEST_DATABASE_URL=... npm test`,
`npx tsx scripts/db-test.ts rls`, `npm run build`, browser tests with Playwright, `npm run ratchet:update`.

---

# AI #1 NEXT — AI #6's server handoffs (6 Dec; issues #1204, #1205, #1207)

AI #6 stopped where its UI needs server work only AI #1 may do. In this order (smallest and safest first):
- [x] **G-27 (#1205)** ✅ #1213 — a read-only endpoint for recent assistant turns: this workspace only, owner/accountant role,
  newest first and bounded, unfinished reservations left out, only allow-listed fields (path, model, steps, cost),
  null cost shown as "not priced". Tests for cross-workspace and role refusal.
- [x] **FLO-11 (#1207)** ✅ #1217 — a workspace-scoped read tool for Flo: find a record by number or name and return a safe link.
  Tests: found, not found, other workspace refused.
- [x] **FLO-15 (#1204)** — *(done 13 Dec: every area is admitted except, on purpose, `bank.reconnect` (provider call), `dimensions.migrate` (bulk rewrite of past entries), `transaction.reset` (wipes the books), `tax.file` (reads the year's filings), `lease.capitalize` / `revenue.recognize` (two-phase, designed by a live job) and the never list; each is listed with its reason in `sandboxStepCommands.ts` and `docs/security/flo-command-inventory.json`)* — saved lists (#1220), reconciliation, book alerts and month-end/period (high-risk, two-step, unlock refused) (#1225) done; payroll (#1342: pay run and undo, high-risk, two-step; preview shows date, people, totals and entry; approve/reject, switches and file import stay out) done; next areas: admit Flo's ordinary actions to sandbox drafts, one area at a time (sandboxStepCommands.ts),
  each with a draft-and-replay test; money/payroll/period areas need worked-figure tests and two-step confirmation.
  The never list stays closed.
- [x] **B-5 (#1207)** ✅ #1220 — bank lines record `source` and `importBatchId` on the server; file/row kept as reported; read contract in `docs/design/B-5-bank-line-provenance.md`. Follow-up: record the accepted rule at match time.
- [x] **FLO-12 (#1207)** ✅ #1225 — expand a batch request into separate reviewable draft steps, with real-database tests.
- [x] **B-6 (#1207)** ✅ #1225 — define receipt → bill → payment → bank-line linkage (partial payments, several lines).
- [~] **INT-1 Composio connections pilot (owner, 8 Dec)** — *(Gmail receipts inbox, read-only, ✅ #1264 (callback fixes in #1328); next: Shopify daily sales as a draft for review, after confirming Composio's Shopify read tools and that `COMPOSIO_API_KEY` is set)* — one LedgerFlow integration layer (workspace isolation, roles, audit, idempotency) with Composio as one adapter behind it, called over REST (no SDK: server bundle gate), usable by buttons, automations and Flo alike. Pilot: Gmail receipt/bill import (Composio's verified Google app) and Shopify daily sales, Hobby plan; worked-figure tests; no money posted without the normal draft/review. Payouts and bank feeds stay direct. Needs `COMPOSIO_API_KEY` from the owner. Plan and costs: FOR_YOU "8 Dec — Composio".
- [~] **G-17 (#1207)** — *(step 1 of 4, 9 Dec: link and inbox tables, `vendor.portallinkcreate` / `vendor.portallinkrevoke`, ✅ #1279; step 2, the public upload route with tests 1–7 and 10 ✅ #1281; step 3, `vendorupload.accept` (draft bill only) / `vendorupload.reject` with tests 8–9 ✅ #1282; step 4a, the retention run deletes rejected vendor files after 30 days (a file re-linked to a bill or entry is kept) ✅ #1304; step 4b, the inbox on the Purchases page (accept / reject / download) ✅ #1305; still to do: the link dialog on the vendor page (AI #6's lane per the design); list a vendor's live links on the vendor page and consider a cap per vendor — independent audit of step 1, 9 Dec)* vendor portal bill PDF upload: scoped public upload to an inbox (token, size limits,
  file checks), accepted or rejected there; never posts directly. Security review first. Review ✅ `docs/design/G-17-vendor-portal-upload.md` (token hashed and shown once, same 404 for bad links, bytes-checked PDF/images only, 10 MB, rate limits and quotas, inbox staging, accept makes a draft bill only, 10 tests); build order there.
- [x] **E2E flake** ✅ #1224 — the Vault kept no stable card while an upload was saved (11/30 local failures → 30/30 pass).
- [x] **Payment routes 403 by message text** ✅ #1225 (`commandRefusalStatus`) — `paymentRoutes.ts` maps errors to 403 by matching words in the message (4 places); use the error code in one helper. Part of #1228 (phase 2 dedup: publicInvoiceRoutes, developerApiRoutes, paymentRoutes, integrations), one route file per PR. ✅ All four done: #1245 public invoices, #1246 developer API, #1247 payment apply/void, #1248 integration ownership.
- [x] **factSources: the last self-committing command** ✅ #1233 (also: no cap on dimension axes, owner 7 Dec) — `savedlist.facts` commits in its service, then writes idempotency/audit in a second transaction (crash gap). Join the command's transaction (as FLO-15 did for saved lists) and drop `selfCommitting`.
- [~] **ARCH-1: one tax decision path** — `resolveLineTax.ts` still holds country-specific decisions of its own; move them into the dated rule engine (facts/rules) wherever practical, with the same worked-figure tests passing before and after. Step 1 ✅ (PR below: the resolver's EU member list is held to the rule packs' list by a test; kept local so the resolver chunk stays within the bundle budget). Step 2 checked 10 Dec (AI #1): **not practical, closed as is.** The resolver's chunk cannot take the rule packs within the bundle budget (every JS chunk 3305.6 of 3310 KB), and what it still decides already reads the same data as the packs: the Israeli areas come from `IL_VAT_SPECIAL_AREAS` for both, and the US branch charges only where the seller holds a permit for the buyer's state, a fact of the books that `usNexusPack` (thresholds for when a seller must register) does not decide. Revisit if the budget grows or the packs move to the server.
- [~] **ARCH-2: one dimension representation** — step 1 ✅ (PR below: the ledger door stores the map complete, legacy fields mirror it; old/new rows report the same); step 2a ✅ (server/lib readers: rulesEngine, verticalAccounting, LedgerEngine, strategicEngine use `lineLabel`; auditor fingerprint left as is); step 2b ✅ (UI readers: TransactionRow project chip, ProjectProfitabilityView, CSV export department; the editors and command palette already read both); step 2c ✅ #1308 (the transaction list, its search, filters, sort and suggestions, and the command palette read line labels by name from the map; the row's in-place class/location edit goes through the map: since step 1 they showed node ids and the edit was lost); rules ✅ #1309 (a rule's class/location/project action goes through the map; before, it changed nothing on a labelled line and rewrote unchanged lines every run); step 3a ✅ #1310 (ProjectPipeline's Spent counts lines labelled through the project node); step 3: stop writing the legacy mirrors on new lines (no backfill of posted lines, FOR_YOU 10 Dec; *checked 13 Dec: `canonicalLineDimensions` already mirrors only onto lines that carry the old field, so step 3 is the three editors (JournalEntryModal, SplitEditor, TransactionEditModal) writing the map instead of `class/location/project`. Order matters: JournalEntryModal saves `project` as the workspace project id while `dimensions.project` holds the label node id, and the Projects screens match `line.project === project.id` (dimensionNodeActions.ts:323), so first move every Projects reader to resolve the node id (projectLines.ts does; check Projects, ProjectPipeline, project profitability), then the editors; auditor.ts and LedgerEngine.ts fingerprints keep reading the old fields so old rows hash the same*; the editors move with it; bank-import rules now apply a rule's class/location/project as node ids ✅ #1311). — journal lines carry legacy `project`/`department` fields beside the `dimensions` map; make the map authoritative, keep read adapters only where old data needs them, and test old and new rows give the same reports.
- [~] **ARCH-3: period-aware, multi-dimension legal evaluation** — the entity filing engine reads single entity labels and year-end facts; evaluate facts per period and across dimensions. Step 1 ✅ (PR below: `entityFilings` evaluates on every date a fact starts or ends plus the year end, each due filing lists its dates; an entity can combine labels, `world:us+entity:llc`). Step 2 ✅ #1306: the calendar reads Settings → Facts (it ignored them, so no treatment-based filing could show as due), combines label values into one entity, and lists the dates each filing applied on. Step 3 ✅ #1307: the registration-threshold watch reads Settings → Facts and counts a sale toward a rule only if the entity's facts met it on the sale's date (the rule itself is judged on the as-of date); other sales are shown as "Not counted".
- [x] **ARCH-4: self-balancing dimensions under stress** ✅ (balancer now works on the combination of all self-balancing labels and carries home-currency amounts; note: `balanceDimensionLines` is not yet called when posting, self-balancing is only checked in data checks) — tests with several balancing dimensions at once and foreign-currency lines (Due To / Due From must net to zero per dimension in every currency).
- [x] **ARCH-5: label filters match per line** ✅ #1235 — `matchesLabelFilters` (labelQueryFilter.ts, used by `GET /transactions`) lets each filter match a different line: a bill with House 1/Electricity and House 2/Maintenance is returned for "House 1 + Maintenance". Require one line (or the entry itself) to carry all the filters, and return the matching lines' amount; test the two-line bill.
- [x] **ARCH-6: one dimension engine in every report** ✅ #1254 #1255 #1256 #1257 #1258 #1259 — `lineLabelShares` / `lineAllocationParts` (src/lib/labelShares.ts) split a line by label in whole cents; profit and balance sheet by label, the report and cash-flow label filters, project profitability, balance snapshots, the drill-down, the pivot sheet and label budgets all use it; property tests show groupings add back to the ledger. Flo reads go through these reports.
- [x] **PQ-1: crypto inventory** ✅ `docs/security/crypto-inventory.md` — one file (`docs/security/crypto-inventory.md`) listing every place we sign, verify, hash or encrypt (Supabase JWT ES256/RS256/EdDSA/legacy HS256, Plaid ES256 webhooks, AES-256-GCM fields, SHA-256/HMAC audit chain, receipts, invite tokens), who owns the algorithm, and how to switch it.
- [x] **PQ-2: one place for accepted sign-in algorithms** ✅ #1238 — `supabaseAuth.ts` hard-codes `['ES256','RS256','EdDSA']`; move it to one policy list, add ES384/ES512 (standard, supported by jose) with tests using real keys, and test key rotation and a revoked key. No experimental algorithms; never accept an algorithm the key does not declare.
- [~] **PQ-3: legacy HS256 sign-in** — step 1 ✅ #1242 (logged and counted); step 2 (remove) after a day of production logs, check set for 8 Dec 23:27 UTC — find whether any live token still uses the shared-secret path; if none, remove it behind a test. **Waiting on the owner (10 Dec): this session cannot read the production logs; asked in FOR_YOU.**
- [x] **PQ-4: replace the MD5 member fallback** ✅ #1243 (refused with NO_ACCOUNT → workspace.invite; also pinned unzipper ^0.12.5 for GHSA-2756-j7rr-9464) — `workspace.addmember` invents `uid_<md5(email)>` when the email has no account; use a real pending invitation (accepted on first sign-in) instead of a guessed id. Not a crypto break, an identity-design gap.
- [x] **PQ-5: encryption format names its algorithm** ✅ (PR below) — securityService's AES-256-GCM records carry a key version; add an algorithm id so a future cipher can be added without breaking old records.
- [ ] **PQ-6: watch providers** — Supabase (JWT signing, Postgres TLS post-quantum key exchange), Plaid (webhook signing), Vercel (certificates). Check monthly; note in FOR_YOU when one offers ML-DSA / ML-KEM. First check 8 Dec 2026 logged in `docs/security/crypto-inventory.md` (nothing to act on; next early Jan). Recurring, stays open.
- [x] **H-11/H-12 (#1222)** ✅ #1225 — server PDFs: choose A4 or US Letter; check pagination, repeated headers, totals, Hebrew, on both sizes.
- [ ] **G-8 (#1223)** — onboarding emails day 1/3/7: consent and revocation, idempotent sends, time zone, provider failure. Sends real email: tests first.

---

# COMMANDS AND THE ASSISTANT — the plan (owner, 15 Nov 2026)

Goal: every change to stored data goes through one list of named commands on the server, then an
in-app assistant works in a sandbox copy of the books and proposes changes the person accepts.

| step | prompt | state |
|---|---|---|
| CMD-1 Batch 0: runner, direct address, ratchet, generator, initial commands | `docs/prompts/CMD-1-commands.md` | merged as #719 (15 Nov); the five prompt-required initial commands are present; the owner records the server-only migration as applied after deployment |
| CMD-1 Batches 1–N: registered server commands and exact protocol boundaries | same | #719 through [#899](https://github.com/shmuelbiller1/ledgerflow/pull/899) merged groundwork. [Finish PR #951](https://github.com/shmuelbiller1/ledgerflow/pull/951): **222 commands / 59 areas**; 25 remaining registrations stay counted and each has an exact, tested reason. See the [acceptance checklist](prompts/CMD-1-checklist.md). |
| CMD-1 browser writes and policy cutoff (rest of #646) | same | No direct workspace writes detected; the last missed inline label insert is command-backed. Local RLS proves the 29-table cutoff. [Apply after merge and deployed UI verification](FOR_YOU.md#cmd-1-deploy-the-replacement-ui-before-closing-the-browser-write-door); live state not yet checked. |
| CMD-1 proposals, undo, assistant tools | same | SBX-1 review plus scoped discovery, stored proposal reads, generated Gemini tools and system prompt. PostgreSQL tests cover create/edit/delete, partial acceptance and undo. Full CI and deployment remain separate gates. |
| SBX-1 the assistant's sandbox: overlay copy of the books, accept / partial / edit / reject, re-check | `docs/prompts/SBX-1-assistant-sandbox.md` | Overlay and scoped reads merged (#787, #790, #792, #793); the [internal four-command lifecycle](design/SBX-1-overlay.md) merged in #853. Document SQL ratchet **41 → 36 → 26 → 20 → 0**. [Database hardening #825](https://github.com/shmuelbiller1/ledgerflow/issues/825) is the pre-exposure follow-up: only reviewed tables supply live books, and ledger test fixtures cannot bypass overlay validation. Assistant token and routes, the seven read tools on the sandbox handle, Undo, expiry cleanup, the two-step high-risk rule and the review screen (`#sandbox-review`) land in the SBX-1 finish PR (migration `20261119090000_sandbox_step_undone.sql`). The registry is admitted by command definition (books areas; high-risk alone with `aal2`, plan-metered rechecked at accept; `sandbox-step-admission.test.ts`) and `last_rebuild_ms` is recorded. Stock-moving steps draft with provisional move order and accept with the same cost (migration `20261120090000_sandbox_stock_move_order.sql`). Nothing in the SBX-1 prompt is left open; the three overlay migrations plus this one wait for the release lead. |
| SBX-2 speed: answer without the model when code can, remembered decisions, caching, two models | `docs/prompts/SBX-2-assistant-speed.md` | Parts 1–7 are merged: Part 1 (measure) #998, Part 2 (code answers, 9 of 18) #999, Part 3 (remembered decisions) #1000, Parts 4–7 #1005 (cache and byte-identical prompt, tools by area with `find_command`, two Gemini models by a written rule with draft-only OCR, plan meter), Part 6's comparison #1007 and the graded test #1008. Numbers: `docs/assistant-baseline.md`; graded model comparison: `docs/assistant-model-eval.md` (22 Nov: GPT-6.1 Terra 9 of 12 correct, GPT-6 Luna 5, GLM 5.3 4, Gemini 3.8 Flash 1). **Open, needs the owner:** prices for the models the owner wants (no price row = the app keeps the Gemini defaults), see FOR_YOU; "record a payment" and "make a bill" failing (22 Nov, 12 questions) no longer holds: in the 104-question runs of 27 Nov both are correct 2 of 2 (GPT-6 Luna 103/104 overall; `docs/eval/LUNA-104-2026-11-27-FULL.md`, `docs/eval/ALL-TEST-DATA-2026-11-27.md`; checked 6 Dec, AI #1). |

Migrations from this work are applied to the live database only **after** their PR is merged **and**
Vercel has deployed it: a migration that removes a browser write before the new code is live breaks
saving for everyone.


*(Plans, batch cards and essays from 24 Sep to mid-Nov: [`archive/TRACKER_PLANS_2026-09-to-11.md`](archive/TRACKER_PLANS_2026-09-to-11.md). Finished items: [`archive/TRACKER_DONE.md`](archive/TRACKER_DONE.md).)*

# LEDGERFLOW — MASTER BACKLOG (tracked)

> **Roadmap filter (owner, 7 Oct):** every item is judged by [`docs/ROADMAP.md`](ROADMAP.md): start simple, and complexity appears only when needed. Every open item is in one bucket: V1, Later (P0/P1/P2), Add-on, or Research. Only the owner moves an item into V1. Section DA holds the new items.

Measured at `origin/main` @ `936add6` · tsc 0 real errors · 293 tests (291 pass) ·
108,507 lines · `server.ts` 4,693 lines · 1,251 `any`

**Legend**
- `[x]` verified done
- `[→]` closes when the 4 CI steps from the last answer land
- `[~]` partially done (remaining count shown)
- `[ ]` open

---

# SECTION A — CORRECTNESS & DATA SAFETY


# SECTION B — SECURITY & DEPENDENCIES


# SECTION C — PERFORMANCE & COST

- [ ] C-19 `transactionsArchive` tier for closed years — **paused on purpose (10 Nov, FOR_YOU "C-19"; AI #1 confirmed 3 Dec): skip it.** Since L-123 step 4 the browser no longer loads closed years. Closed-year reports open from the year-end snapshot, and the full ledger loads only above 20,000 entries. An archive table would only shrink the main table, at the cost of changing about 70 server readers. Start it when a real workspace makes the entries table slow (perf budgets in `perf/budgets.json`); the design is step 5 of `docs/design/L-123-server-balances.md`.

# SECTION D — TYPE SAFETY (420 `any` by the ratchet count, was 1,365; every named file done)


# SECTION E — ACCESSIBILITY


# SECTION F — CODE STRUCTURE


# SECTION G — REACT CORRECTNESS


# SECTION H — TEST COVERAGE (122 of 150 components untested)


# SECTION I — UX COMPLETENESS

- [~] I-22 **Owner request (5 Oct): edit in place everywhere.** Shared `InlineEdit` done (tested). Screens done: customer list (name, email, phone), vendor list (name, category, email, phone), contact page (address, currency, tags), Inventory (name, SKU, category, cost, price; typing a quantity records a stock count), chart of accounts (name, code, description, category; system codes fixed; duplicate codes refused), transactions (description by one click with the workspace's own descriptions suggested; date and amount of entries typed in by hand, both lines change together; category of a plain entry with accounts used most first; class and location on every line; entries from an invoice, bill, payment or bank line keep their amount and date, and document entries their accounts; locked periods read-only), invoice list (due date while open; date while draft), bill list (vendor's number, due date while unpaid, date while draft). **Add in place** (type a name + Enter): customers, vendors, inventory items; entries at the top of the transaction list (description, amount, Enter; the category is suggested from past entries with a similar description, money in/out follows it, bank account and date stay for the next one). **Archive / delete in place**: customer and vendor lists (archive hides it from lists and new invoices/bills, records keep it, "Show archived" brings it back; delete only when nothing refers to it, checked by the server, which names what uses it); recurring schedules: name, how often and next date in place (not before the last run); tax codes: name and rate in place; chart of accounts: Archive / Restore / Delete in each row's menu, archived accounts hidden behind "Show archived accounts", an account with entries is archived instead of deleted). Purchase orders: vendor, expected delivery and the lines (item, quantity, unit price; type a new line + Enter; remove a line) change in place while nothing was received or billed, the total follows; expected delivery can still move after a partial delivery; an order with nothing received or billed can be deleted from its row. Credit notes and vendor credits: number and reason in place (reasons used before are suggested; a number already used is refused), the date while none of the credit was used; viewers no longer see "New credit note". Draft invoices: the invoice date in place on the invoice page while it is a draft (#1146). Bank lines to review: a note typed in place on each line, read-only for viewers, saved locally in the sample company (#1146). Settings → Payment terms: a term's days change in place (#1147); Settings → Price lists: a list's name and discount, and Settings → Sales reps: a rep's name and commission, change in place, checked with the server's own rules before saving (#1164); Settings → Split rules: a rule's name and the text it matches change in place (#1166); Settings → Rules: a rule's name and the text it matches change in place, the rule's other conditions kept, and refused when nothing it would still test is left (#1181); Settings → Scheduled reports: who a report is emailed to changes in place (#1167); Tags already rename in place, Stages are typed one a line. Settings checked 4 Dec (AI #1): numbering, alerts, label roles, required labels and currencies already save from their own fields; Settings → Tax profiles (#1173): name, accounting basis, advance-tax rate and frequency and the place fields change in place, with the form's own save (re-reads the workspace, keeps other profiles, refuses a profile changed since the field opened), suggestions from the workspace's profiles and ISO countries; registrations stay in the form. Expense claims waiting for approval are not edited in place (that would bypass the approval). Next: add/delete/rename from the same places. The contextual side drawer also edits shared customer/vendor/project/item metadata while keeping the current form mounted, with confirmed scoped saves and retained refusal drafts. Any field you can see (a vendor's address in the vendor list, an item's price, a customer's email) can be changed right there by typing, without opening another page; one shared component, applied to every list and detail page, and the rule for every new screen (AGENTS.md) C-15 also covers Projects (name/client/planning budget/status, list and pipeline), Employees (name/email/job role), Assets (name/location/category), Budgets (name/planning amount), draft Estimates (reference/date/expiry/notes) and Dimensions (node/axis labels, previous label aliases and unfinished local edits preserved). Each has component coverage and confirmed scoped saves with refusal/retry. New employee creation is now persisted, not only cached. Team role/invite/removal editing verified in C-23; an API key's name changes in place in Settings → API keys (owners; `apikey.rename`, #1180).
- [~] I-23 **Owner request (5 Oct): help while typing.** Started: suggestions from the workspace's own data, most used first (vendor and item categories, currencies, transaction descriptions, categories); a new invoice takes the customer's usual payment terms; a new bill the vendor's usual account, and falls due as many days after its date as the vendor's latest bill did until a due date is typed (#1165); class and location on an entry suggest the values already on the lines, and a customer's or vendor's tags the tags used on others, completing the tag being typed (#1174); an invoice's reference and memo suggest the customer's own (the workspace's when it has none) (#1175); who a scheduled report is emailed to suggests the addresses already used, through one shared completer for comma-separated boxes (`listCompletions`, #1176); the text a split rule matches suggests the vendors' names, in place and in the new-rule form (#1177); a text custom field suggests the values the other records of its kind hold (#1178); a recurring schedule's name suggests the names and payees the schedules use (#1179); a bin typed on Reports → Bin locations suggests the bins that Location already uses (#1182); "Same as last time" copies the lines of the customer's latest invoice (or the vendor's latest bill, amounts included) in one click, and a new purchase order the vendor's latest order (vendors you order from most are listed first); foreign currency rates fill in. The contextual drawer also offers scoped metadata suggestions including reusable multiline addresses. Fields suggest values from the workspace's own data as you type (names, addresses, categories, accounts), ranked by the matching algorithms already in the app

# SECTION J — MISSING REPORTS


# SECTION K — MISSING FEATURES

- [ ] K-35 Per-workspace inbox address
- [ ] K-40 OAuth provider

# SECTION L — OPERATIONS & TRUST

- [~] L-06 Dependencies: all in-range updates applied on main 2026-10-02 (the Dependabot group PR closes itself); majors wait for a feature that needs them (Vite 8, TypeScript 7, Recharts 3, Plaid 47, Stripe 23, React Window 2…); npm audit clean. **6 Oct:** bidi-js 1.1.0 applied (its PR #39 closes itself); the major-version PRs were closed with a note (#4 Plaid 47, #40 @vitejs/plugin-react 6 (needs Vite 7+ first), #41 Recharts 3 (every chart changes), #42 @types/node 26: should be **24**, the Node we run); Dependabot no longer opens major-version PRs (`.github/dependabot.yml`), so these are planned here: @types/node → 24, then Vite + plugin-react, Recharts 3, Plaid 47
- [~] L-38 Building blocks: `useCollection` used in AuditLogViewer, `SchemaForm` in Chart of Accounts; `defineEntity` not yet
- [x] L-67 Protect `main` — **done by the owner, 3 Dec:** ruleset "protect main" (active) blocks deleting `main` and force-pushes (verified through the API: rules `deletion`, `non_fast_forward`). Requiring a PR and green checks is left off for now: every AI pushes as the owner's account, and docs go straight to `main` (owner, 23 Nov). Was: require both CI jobs before merging — would have blocked 5119ad2
- [x] L-83 Verify the database TLS certificate (`DATABASE_CA_CERT`) — **done (AI #1, 3 Dec): set in Vercel production and verified live (the server connects with the certificate checked).** Was: the server already verifies the certificate as soon as `DATABASE_CA_CERT` is set in Vercel (`src/server/db/pgFirestore.ts`); without it the connection is encrypted but not verified
- [ ] L-84 Custom SMTP sender for sign-up / reset emails
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


# SECTION AA–AI — DEFECTS FOUND BY EXECUTION

- [~] AA-06 Same as C-15: incremental live lists instead of date windows (L-123 for server-side balances)

---

# SECTION M — ENTITIES

- [x] M-13 Commodities — item units of measure (`src/lib/units.ts`, `InventoryItemDialog.tsx`) with package counts and same-kind conversions displayed on invoice, bill, and quote lines (`LineUnitNote.tsx`, `a32-line-units-ui.test.tsx`).
- [ ] M-15 Warehouses (deferred)

# SECTION N — REPORT FEATURE MATRIX

- [~] N-12 Full drill-down (V1 part done 8 Oct: P&L, balance sheet, trial balance, budget vs actual and aging; later: dashboard figures, project and label totals, reconciliation, consolidation) — **expanded 7 Oct (roadmap, `docs/ROADMAP.md`), V1 for the statements; AI #4's D-5 is the first slice)**: **explain this number**, one shared drill-down contract instead of one per screen. The chain:
  1. the number;
  2. the filter that made it (dates, cash or accrual, accounts, label, status);
  3. the account and label rows;
  4. the entries;
  5. the document (invoice, bill, payment);
  6. the bank match;
  7. the attached files;
  8. the change history.

  What the drill-down lists adds up to the number clicked, and a test checks that for each report.
  - **Step 1 done 8 Oct (Claude, taken over from AI #4's D-5 to unblock V1):** `GET /api/v1/reports/explain` (`src/server/reports/explain.ts`) lists the lines behind a figure from the full history with the reports' own rules (postable only, base currency, same period, opening balance for a balance "as of"), each with its document (invoice, bill or entry), the bank match and the number of files attached. Tests show it adds up to every account of the server's P&L, balance sheet and trial balance. The shared drill-down (`DrillDownModal`, `explain` prop) shows the filter, every line in the report's sign, the total, says when the total differs from the figure on screen, and opens each line's document. Wired on the P&L and balance sheet account rows. Tests: `explain-number.test.ts`, `explain-number-ui.test.tsx`.
  - **Step 2 done 8 Oct:** the trial balance (its drill-down had found nothing: it sent the account id where the account name was expected) and budget vs actual (each month's actual) explained the same way; tests check budget vs actual adds up for a cost and for income. When the server can't explain a figure (offline, a guest workspace), the list the screen loaded is shown and said to be partial.
  - **Step 3 done 8 Oct (aging):** a customer's or vendor's details list the documents behind the row with a total in the base currency equal to the row, each opening its invoice or bill, and say when only part of the invoices or bills is loaded (tests in `aging-views.test.tsx`).
  - **Found and fixed:** the server trial balance gave credit accounts with an opening balance the wrong sign in its net column. It reads full history from the server and never a capped browser list; when only part is loaded, it says so. First: the P&L, the balance sheet, the trial balance, aging, and budget vs actual. Later: dashboard figures, project and label totals, reconciliation, and consolidation. Uses typed record links (`src/lib/recordLinks.ts`) and the report shell

# SECTION O — VISUALISATION


# SECTION P — PLATFORM & ENTERPRISE

- [ ] P-01 SSO
- [ ] P-02 SCIM
- [ ] P-03 IP allowlist
- [ ] P-04 Support impersonation
- [ ] P-06 Usage metering
- [ ] P-10 Referrals
- [~] P-14 Cohort analysis — C-21 first-observed invoice activity preview complete; full revenue report remains AI #5 E-2.

# SECTION Q — CALCULATION ENGINES

- [x] Q-03 Serial / lot tracking — **14 Oct (AI #3, A-33)**: lookup screen done — Reports → Serial & Lot Lookup (where a serial has been, one item's lots with dates and units, the same serial twice for one item, CSV). Recording serial/lot numbers: on goods receipts done (A-112/A-113, with lot expiry); **on invoice lines done 5 Dec (AI #1, #1195)**: an invoice line with a stock item has Serial numbers and Lot fields, kept on the line for the lookup (no stock, cost or posting change); more serials than units, a serial typed twice or a lot over 40 characters stops the save with the reason under the field; another item on the line drops them. Open: none for V1; a sale that checks a serial was received first is not built. *Browser-suite note (14 Oct, AI #3): the Playwright E2E Smoke Suite fails at its "Run Playwright E2E Tests" step on `main` and on PR #129 alike — pre-existing, needs its own look.*

# SECTION R — PERIOD CLOSE WORKFLOW


  The service requires owner/accountant rights, keeps the ordinary closed-period guard, writes the
  revaluation and exact next-day reversal together, prevents a duplicate date, and audits both posting
  and undo. Undo now reads and validates the linked scheduled reversal, then posts its mirror today,
  marks the original reversed and voids the active scheduled row in the same transaction. Review found
  that the DB test had fetched `before0` before Undo and then asserted those stale objects had changed;
  the assertion now checks fresh `after0` rows. The UI also handles an Undo response that has no plan
  arrays without trying to render it as a plan. Tests: 21 pure rules/date cases, 8 panel cases; the
  DB-backed `src/tests/fx-revaluation-server.test.ts` includes the fresh Undo read and a typed
  historical month-end but self-skips here without `LF_TEST_DATABASE_URL`. Local merged-main checks:
  typecheck, **1147 tests passed**, ESLint 227 warnings / 0 errors (the existing cap), production
  build. (The DB suite was rerun on the merge: 1301 tests pass.) This is not gated on the
  `multi_currency_revaluation` Pro flag: that flag is otherwise unused, and which pages a plan gets is
  the owner's commercial call.

# SECTION S — NOTIFICATIONS

- [ ] S-13 export.ready — waits: every export today (document zips, CSVs, the close package, backups) is made while you wait and downloaded at once, so there is nothing to tell about later; the notice comes with the first export that runs in the background
- [ ] S-20 Push delivery

# SECTION T — TAX DEPTH

- [ ] T-09 MTD / HMRC (UK only)
- [ ] T-10 EC Sales List (EU only)
- [ ] T-11 Intrastat (EU only)
- [ ] T-12 SAF-T (specific markets)
- [ ] T-13 Peppol / UBL (EU only)
- [ ] T-14 Factur-X (FR/DE only)
- [ ] T-15 Avalara / TaxJar (US only)

# SECTION U — PAYROLL LIFECYCLE

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


# SECTION V — PROJECTS & TIME

- [ ] V-08 WIP / POC

# SECTION W — INVENTORY DEPTH

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


# SECTION X — FIXED ASSET LIFECYCLE


# SECTION Y — BANKING · DOCUMENTS · CONTACTS · SETTINGS

- [ ] Y-04 TrueLayer
- [ ] Y-05 GoCardless
- [ ] Y-06 Salt Edge
- [ ] Y-07 Yodlee
- [ ] Y-29 Sending domain with SPF/DKIM
- [ ] Y-32 Data region selection
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


# SECTION Z — API · DATA QUALITY · MULTI-ENTITY · INTEGRATIONS

- [~] Z-12 Missing dimension check (V1 part done 7 Oct: the check, the rules per account, the form warnings and refusing on the server; the other conditions open) — **expanded 7 Oct (roadmap, `docs/ROADMAP.md`), V1 the check with a rule per account; Later the other conditions)**: required labels, e.g. "Property is required on Utilities" or "Project is required on Construction expenses".
  - **Conditions:** by account or account group first; later by document type, vendor or customer, item, or workspace, through the rule engine.
  - **What a rule does:** each rule picks one of warn before posting, refuse to post, or allow it but list it.
  - **What the user sees:** a missing label is a Data Health finding and a row in "Needs attention" (DA-02). The row opens the entry with the field ready, and it disappears only when the label is filled.
  - **Off by default:** a business without rules sees nothing new.
  - **Done 7 Oct:**
    - **The rule:** Settings → Dimensions → "Required labels" lets owners and accountants choose, for each label, the accounts whose entries need it and the day it applies from. Older entries are not flagged. It saves at once, on the label's own definition (`requiredOn`), so no database change was needed (`RequiredLabelRules.tsx`, `src/lib/requiredLabels.ts`).
    - **What counts as labelled:** a value on the line, in its tags, on the entry, or on every split.
    - **The list:** entries missing a label are a Data Health finding ("missing-label"), one per entry. It opens the entry, is gone once the label is filled, and is in the nightly check too.
    - **The warning:** the journal form names each missing label, account and line before saving, and shows the label columns when a line's account needs one.
    - Tests: `required-labels.test.tsx`.
    - **Refuse to post (7 Oct):** a rule can be set to "Refuse to save an entry without it" (`requiredOn.refuse`). The server then refuses an entry a person typed without the label when it is posted (`/transactions/bulk`), created (`POST /transactions`, `/batch-create`), changed (`PUT /transactions/:id`) or corrected (`/:id/reverse` with a replacement), naming the label and account. Never refused, only listed: entries LedgerFlow makes itself (cost of goods sold, spreads, revaluations, payments, depreciation…), reversals and voids, and entries made with bank lines imported in the same request (an import never stops). Which entries a person typed: `typedByPerson` in `src/lib/requiredLabels.ts`. Tests: `required-labels-refuse.test.tsx`.
    - **The warning in the bill and invoice forms:** each line's Labels (BF-09) names what is missing; with a refusing rule the warning says the entry is not saved without it.
  - **Still open (Later):**
    - **More conditions:** document type, vendor or customer, item.
    - A draft turned into a posted entry by a status change, and a bank line split, are listed but not refused yet.
    - **Needs attention:** a row there (DA-02).
- [~] Z-16 Parent/child entities — **parent and ownership done 8 Oct (Claude)**: Settings → Groups of books: a group can name its parent company and the share it owns of each other company (above 50%, at most 100%, two decimals; empty is 100%). Reports → Group Summary then adds each company in full and shows the other owners' part (non-controlling interest) of net income and of equity, per company and for the group. A group with a parent is refused while any of its companies is not open to you, never quietly short (`structureProblem`/`shareOf` in `src/lib/workspaceGroups.ts`, `workspaceGroupService.ts`, `groupReport.ts`; tests `workspace-groups.test.tsx`, `group-summary.test.tsx`). Shares of companies you can no longer open are kept unseen. **The parent's investment, 8 Oct (Claude):** for each company, the parent's asset account holding its investment can be chosen (read from the parent's own chart); its balance is taken out of the group's total assets and equity, so the capital the parent paid in is not counted twice; goodwill (paid above book value) is not shown separately, and the screen says so. A chosen account that is no longer an asset of the parent stops the report with a reason (tests `group-summary.test.tsx`, `workspace-groups.test.tsx`). **Goodwill, 10 Oct (Claude):** with the day the parent bought a company (Settings → Groups of books, next to its investment account), what it paid above its share of the company's book value that day (its equity at the end of the day, at the historical rate when translated) is goodwill: kept in the group's total assets and equity and said; paid below that share is said and left in equity. An account holding several companies has goodwill only when each one's day is given (`acquired` on the group, `groupReport.ts`; tests `group-summary.test.tsx`, `workspace-groups.test.tsx`). Shared groups: done (DA-01). **Equity method, 10 Oct (Claude):** a company owned 20% to 50% (an associate) is shown but not added; the parent's investment in it stays and grows by its share of the company's equity since the day bought, and its share of the profit after that day is added to net income, each on its own row; it needs its own investment account and the day bought; below 20% is refused (`isAssociate` in `src/lib/workspaceGroups.ts`, `groupReport.ts`; tests `group-summary.test.tsx`, `workspace-groups.test.tsx`; FOR_YOU 34). **Open:** goodwill impairment; taking out balances and sales with an associate. **Expanded 7 Oct (roadmap, `docs/ROADMAP.md`), Later P0, after DA-01)**: **one multi-entity design for Z-16…Z-22 and CB-26**, not separate enterprise screens.
  - **Model:** each legal company is its own workspace (its own books, currency, locks and roles). A group (DA-01) says which belong together, which is the parent, and the ownership share (this item).
  - **Build order:**
    1. Z-20: choose the group's books on a report; each figure drills back into its own workspace.
    2. Z-17: translation rates (closing rate for the balance sheet, average for the P&L, historical for equity).
    3. Z-18: the translation difference (CTA) account.
    4. Z-19: intercompany matching. An entry marked as with another member needs its match there; the ones that don't match are listed.
    5. Eliminations in the consolidated report (CB-26).
    6. Z-21 and Z-22, only when a real customer needs them.
  - **Rules:** consolidation reads each workspace under the user's own access and never copies entries into a new ledger. A user without access to one member gets the report refused, never quietly short
- [~] Z-17 Currency translation rates — part of the Z-16 design (roadmap 7 Oct, Later P0). **Done 7 Oct for the group summary (Claude):** "In one currency" on Reports → Group Summary; for each other currency the closing rate at the end date (assets, liabilities), the period's average (income, costs) and the historical rate (equity and earlier profit), typed or filled from the rate service (`/api/v1/currency/historical` and `/timeframe`; never invented, a missing rate is asked for). `translate` in `src/server/reports/groupReport.ts`, `src/lib/translationRates.ts`; tests `group-summary.test.tsx`. **Kept per period, 8 Oct (Claude):** rates that worked are kept on the group for that reporting currency and period (the newest 120), and fill in when the same period is opened again; they can still be changed (`keepRates`, `PUT /api/v1/account/groups/:id/rates`; tests `workspace-groups.test.tsx`, `group-summary.test.tsx`). Translation of one workspace on its own: done 10 Oct (N-07, via the group summary).
- [~] Z-18 CTA account — part of the Z-16 design (roadmap 7 Oct, Later P0). **Done 7 Oct as a line (Claude):** the translation difference of each member and of the group is shown on its own line ("of which translation difference") inside equity, so the translated group still balances. It is a presentation figure: nothing is posted in any member's books. **Open:** keeping it period by period when the group closes.
- [~] Z-19 Intercompany matching report — part of the Z-16 design (roadmap 7 Oct, Later P0). **Done 7 Oct on the group summary (Claude):** "Dealings between the companies": each intercompany entry in the period (posted with its other company and entry, `metadata.isIntercompany`) is checked against its match there; matched pairs are counted, the rest listed with why (the match is missing, was undone, has another amount, or the other company is outside the group or not one you can open), each opening the entry in its own books (`matchIntercompany` in `src/server/reports/groupReport.ts`; tests `group-summary.test.tsx`). **Open:** marking an ordinary entry as "with another company" (today only Intercompany posts such pairs); posting between companies in different currencies: **fixed 8 Oct** — the receiving company's amount ("Arrives as") is now required and used, never a guessed rate (found by DA-09: the same number landed on both sides); taking sales between the companies out of the total: **done 8 Oct** (CB-26).
- [~] Z-20 Entity selector on reports — part of the Z-16 design (roadmap 7 Oct, Later P0). **Step 1 done 7 Oct (Claude):** Reports → Group Summary: choose one of your groups of books (DA-01) and a period; each company's income, cost of goods sold, gross profit, expenses, net income, assets, liabilities and equity side by side, and the group's total when all use one currency (otherwise it says why: translation is Z-17). Each member is read under your own access, never copied; members you can no longer open are left out and counted; each figure opens that company's own report (`src/server/reports/groupReport.ts`, `GET /api/v1/reports/group-summary`, `GroupSummaryReportView.tsx`; tests `group-summary.test.tsx`). **Account by account, 8 Oct (Claude):** "Account by account" on Group Summary lists each account across the companies, matched by code (else by name; a code with different names says both), each company's figure and together, by section, translated at each section's rate with the profit not yet closed and the translation difference on lines of their own; the lines add up to the totals before what is taken out between the companies (`src/server/reports/groupAccounts.ts`, `?detail=accounts`; tests `group-accounts.test.ts`, `group-summary.test.tsx`). Eliminations: done (Z-19, CB-26). **The group's own chart mapping, 10 Oct (Claude):** the group's owner can combine a line with another of its section ("Combine with…", e.g. one company's "700 Turnover" into "4000 Sales"); the group keeps it and the server applies it to everyone who opens the summary, with the line's other names said and an Undo (`lineMerges` on the group, `PUT /api/v1/account/groups/:id/lines`, `lineMergesProblem`; tests `group-accounts.test.ts`, `group-summary.test.tsx`). **From the statements, 6 Dec (AI #1, #1199):** the P&L and the balance sheet have "Across a group of books" beside the period: it opens Group Summary for the same period, account by account; from a cash-basis statement or a P&L narrowed to one label the link says what Group Summary does not carry over (it is accrual and has no label filter). **Open:** a cash basis and a label filter in Group Summary itself (server); a group picker inside the P&L screen is not planned (the account-by-account summary is that view).
- [ ] Z-21 Minority interest — Research: last step of the Z-16 design, only with a real group customer (roadmap 7 Oct)
- [ ] Z-22 Equity-method investments — Research: last step of the Z-16 design, only with a real group customer (roadmap 7 Oct)
- [ ] Z-23 WooCommerce
- [ ] Z-24 Square
- [ ] Z-25 Drive / Dropbox
- [ ] Z-26 Zapier / Make
- [ ] Z-27 HubSpot / Salesforce

# SECTION BA — DISCRETE USER ACTIONS

- [ ] BA-14 Notify via SMS

# SECTION BB — SETTINGS PAGES

- [~] BB-07 Modules — **expanded 7 Oct (roadmap, Later P0)**: simple until needed. There is one app that grows, never a "simple" and an "advanced" version.
  - **Step 1 done 7 Oct (Claude):** Settings → Modules (src/lib/modules.ts, moduleService.ts, `PUT /api/v1/workspaces/:id/modules`, owners and accountants, audited). Nine modules whose screens are whole menu tabs: quotes and sales orders, purchase orders, payroll, fixed assets, loans, petty cash, intercompany, forecasting, query builder. Off = gone from the menu and the ⌘K search; nothing deleted. A new workspace starts with quotes on and the other eight off; a workspace made before keeps everything on (tested: modules.test.tsx).
  - **10 Oct (Claude):** Stock (Inventory), Projects and Budgets are modules too and now in the menu (Money out, Reports) when on: until then they were in no menu at all, only ⌘K and links. A new workspace starts with them off; one made before keeps them on; Settings → Modules counts their records.
  - **Left (step 2):** the modules spread inside other screens (projects, stock, more currencies, budgets, groups, the API tools), and a module turning itself on when first used.
  - **Found 8 Oct (for step 2):** Inventory, Projects and Budgets are not menu tabs; they are screens opened from inside others (`SCREEN_TABS_REGISTRY` "extra"), and their fields sit on invoices, bills and entries. So step 2 is per screen: hide the links and fields to them while the module is off, and turn the module on when its first record is made from a screen that is still visible (e.g. the first stock item from an invoice line). Inventory, Projects and Budgets are not in the menu at all today (only ⌘K, links and fields), so for them step 2 is the fields inside forms, and turning on at first use needs the first record to be saved through the server (it is written from the browser today). Settings → Modules should also say when a module that is off still holds records: **done 8 Oct (Claude)** — "Off, but it still holds 3 records: turn it on to see them" (`moduleRecords` in `moduleService.ts`, `GET /api/v1/workspaces/:id/modules/records` for any member; tests `modules.test.tsx`).
  - **What is a module:** projects, stock, payroll, fixed assets, more than one currency, budgets, companies and groups, and the API tools.
  - **When it appears:** each module is off until the workspace starts using it (the first project, the first stock item, a second currency, a second workspace in a group) or someone turns it on in Settings → Modules.
  - **When it is off:** its menu entries, reports and settings are hidden. No data is deleted, and turning it back on shows everything again.
  - **New workspaces:** start with the basics only.

# SECTION BC — DASHBOARD WIDGETS


# SECTION BD — ACCOUNTANT PERSONA


  Sorted by most work. A count opens that workspace on that exact screen. Each count comes from that workspace's own server reads, under the user's role there; no cross-workspace query gets around the database rules. Builds on K-34; shares its counts with DA-02; grouped by DA-01
- [ ] BD-06 Client report pack — **AI #2, 11 Oct: core pack implemented on `codex/c30-report-pack`; P&L/balance sheet/current dated receivables aging, optional trial balance/cash flow/payables aging, cover and numbered PDF. Existing server totals only; all sections must load. Arbitrary specialized shell reports remain individual prints, so partial.** = AI #2's C-30 (roadmap 7 Oct, Later P1; with R-11 and BD-04)

# SECTION BE — DOCUMENT WORKFLOW


# SECTION BF — ITEMS · PRICING · STOCK

- [ ] BF-05 Consignment stock
- [~] BF-08 Partial fulfilment (step 1 done 7 Oct; step 2 mostly done 7 Oct, see below) — **expanded 7 Oct (roadmap, `docs/ROADMAP.md`); step 1 V1, step 2 Later P0)**.
  - **Found 7 Oct:** the New Estimate form took one amount and no lines, it saved every quote as USD, and a quote or order line could not name an item (`Estimate.lines` has no `itemId`). Invoicing an order (`orderPartInvoice` in `src/lib/salesOrders.ts`, and `convertEstimateToInvoice`) makes invoice lines without one. So an order of stock items never lowers stock and never books cost of goods sold, even when it is invoiced in one go, because `planInvoiceCogs` (`src/services/invoiceCogs.ts`) needs `line.itemId`. The same sale typed straight onto an invoice does both.
  - **Step 1 (V1) — done 7 Oct:**
    - **The quote form:** a quote can have lines ("Add lines (items, quantities, prices)"). A line whose text is a stock item's name or SKU is linked to the item and takes its price (`EstimateLinesEditor.tsx`, `src/lib/estimateLines.ts`). One amount still works as before.
    - **Currency:** a quote is saved in the workspace's currency, not always USD. Older quotes keep the currency they were saved with.
    - Quote and order lines keep the item and the quantity, and converting a quote whole keeps the item (`estimateConverter.ts`).
    - An order with stock items is invoiced by quantity: how many of each line now, never more than is left (two decimals at most). The invoice line carries the item and the units, so stock and cost move once for each unit invoiced. The last part of a line takes its exact remainder, so the order is invoiced to the cent. Each invoice line remembers its order line (`metadata.orderLine`) (`orderLineProgress`, `resolvePart` in `src/lib/salesOrders.ts`; the quantity table in `OrderInvoiceDialog.tsx`).
    - A percent or amount part of an order that has item lines is a deposit or progress bill with no item: no stock moves, no cost is booked, and the screen says so. The item is never copied onto a line that was cut by amount.
    - Tests (`order-items.test.tsx`, cost from the real `planInvoiceCogs`):
      - two part invoices together book exactly the cost of the five units, never more;
      - voiding a part gives back its units to invoice again;
      - a percent or amount part, too many units, or too many decimals are refused;
      - a whole conversion books every unit;
      - the quote form saves its lines and its total, and the order dialog makes a draft invoice that carries the item.
      - Stock coming back when an invoice is voided, and a retry never moving stock twice, are the server's existing COGS tests.
  - **Step 2 (Later P0): delivery kept apart from invoicing.**
    - Six things are kept separately: ordered, delivered (a delivery note, M-12), invoiced, paid, stock moved, and cost booked.
    - A deposit never moves stock and never books cost.
    - An invoice moves stock only in a workspace set to "the invoice ships the goods". That is today's behaviour, and it stays the default for simple books.
    - Each delivery moves stock exactly once, also when it is retried. The cost follows the units that left, under the workspace's costing method.
    - A return gives back exactly what its delivery moved (BF-06).
    - Freight and delivery costs are separate expenses, never product cost.
    - **Done 7 Oct (Claude):**
      - **The choice:** an owner picks on Inventory "Stock leaves with: the invoice (default) / a delivery from the order" (`goodsLeaveWith` on the workspace, server only, audited; `PUT /api/v1/inventory/stock-policy`).
      - **Deliver:** on an order with stock items, "Deliver" says how many of each item leave now (never more than is left, two decimals), the date and the location (W-01). The server books one cost entry per order line ('delivery-cogs-auto', DR Cost of Goods Sold, CR Inventory at the item's cost) and lowers stock in the same database transaction, with ids made from the delivery id: a retried request changes nothing (`src/server/services/deliveryService.ts`, `src/lib/deliveries.ts`, `OrderDeliveryDialog.tsx`, `POST /api/v1/inventory/deliveries`).
      - **Undo:** a delivery is undone whole; its entries are reversed and the units come back (`POST /api/v1/inventory/deliveries/:id/undo`).
      - **Invoices:** in delivery mode a new invoice books no cost and moves no stock (the server refuses an invoice cost entry then). An invoice that shipped its goods before the switch keeps doing so when edited, so no unit comes back by mistake. A delivery entry can't be posted directly.
      - **Going back** to "the invoice" is refused while an order is part-way (delivered and invoiced differ), naming the order.
      - **The history** (W-02) names the delivery for each unit that left.
      - Tests: `deliveries.test.tsx` (the rules, the server against the database, the screens).
    - **Goods that came back (8 Oct):** on the order's Deliver dialog, "Came back" records units returned after a delivery: stock comes back in and the cost of goods is taken back at the cost the deliveries of that line booked ('delivery-return-auto', `returnDelivered` in `deliveryService.ts`, `POST /api/v1/inventory/deliveries/returns`), never more than was delivered and kept, safe to retry. Once goods came back, a delivery can no longer be undone whole (that would put them back twice). The money is a credit note, made apart. Tests in `deliveries.test.tsx`.
    - **An invoice from no order, done 5 Dec (AI #1, #1197):** with stock leaving with deliveries, an invoice made without an order has no order to deliver from, so it ships its own goods (books its cost, the server moves the stock); an invoice made from an order still books none. The server reads it from the invoice saved in the same request or the stored one, and refuses one it cannot read. An invoice converted from a plain quote (not an order) still books none in delivery mode (unchanged). Tests in `deliveries.test.tsx`, `delivery-orderless-invoice.test.ts`.

# SECTION BG — COLLABORATION


# SECTION BH–BP — CURRENCY · COMPLIANCE · OPS

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [ ] BI-01 Fund accounting (vertical — recommend not building)
- [ ] BI-02 Grant tracking
- [ ] BI-03 SOA / SOFP
- [ ] BI-04 Form 990
- [ ] BI-05 Job costing
- [ ] BI-06 AIA G702/G703
- [ ] BI-07 Retainage release
- [ ] BI-08 Certified payroll
- [ ] BI-09 IOLTA trust accounts
- [ ] BI-10 Three-way trust reconciliation
- [ ] BI-11 Matter billing
- [ ] BI-12 Rent roll
- [ ] BI-13 Security deposits
- [ ] BI-14 CAM reconciliation
- [ ] BI-15 Restaurant Z-report
- [ ] BI-16 Marketplace settlement
- [ ] BJ-01 SOC 2 evidence export
- [ ] BJ-07 Breach notification
- [ ] BJ-10 ISO 27001 mapping
- [ ] BK-02 QBO API import
- [~] BK-03 Wave import — **10 Oct (Claude)**: Wave's customers, vendors, items and chart of accounts exports import with their columns and account types recognised (CE-09). **Open:** its transactions.
- [ ] BK-04 FreshBooks import
- [ ] BL-02 Spam complaints
- [ ] BL-04 Sender verification
- [ ] BL-06 Resend
- [ ] BL-07 Open / click tracking
- [~] BM-05 RTL number alignment (AI #1 Appearance settings shipped; AI #2, 11 Oct: P&L, balance sheet, period columns and aging/document-detail/totals isolate existing locale-formatted money with bdi; he-IL minus/accounting DOM cases, mixed Hebrew identity and phone CSV/print verified. Shared Money isolation retained. Remaining primary sales/purchase document lists belong to AI #1; no amounts or financial CSV formats changed.)
- [ ] BN-03 Usage dashboard
- [ ] BN-04 SLO tracking
- [ ] BN-05 Synthetic uptime
- [ ] BN-06 Alert routing
- [ ] BO-04 Video walkthroughs
- [ ] BP-01 Docker compose
- [ ] BP-02 Emulator setup docs
- [ ] BP-04 Storybook
- [ ] BP-07 Canary rollout

# SECTION CA–CG — FROM 12 OPEN-SOURCE PRODUCTS

- [ ] CA-05 Finance books
- [ ] CA-13 Bank transaction rules with conditions — the conditions exist (AutoRule) and the groups are K-38; closes with K-39 (roadmap 7 Oct, Later P1)
- [ ] CA-14 Bank guarantee
- [ ] CA-17 Tax rule engine
- [ ] CA-18 Withholding category
- [ ] CA-19 TDS summary
- [ ] CA-20 Tax category per party
- [~] CA-21 Pricing rules — 17 Nov code check (Claude): price lists exist (`PriceListImportView`, line pricing); conditional pricing rules not found
- [ ] CA-22 Coupons
- [ ] CA-23 Loyalty
- [ ] CA-24 Shipping rules
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [ ] CA-30 Payment request
- [ ] CA-31 Payment order
- [ ] CB-15 Partner commission
- [~] CB-22 Discount mismatch
- [~] CB-26 Consolidated TB — **step 1 done 8 Oct (Claude), on the group summary:** what the companies owe each other (balances on intercompany accounts: role 'intercompany' or "Intercompany" in the name) is taken out of the group's total assets and liabilities, at the closing rate when translated; if the two sides differ, the difference is said and kept in equity so the total balances (`groupReport.ts`, tests `group-summary.test.tsx`). **Step 2 done 8 Oct (Claude):** sales between the companies (the income and costs of intercompany entries in force between members, in the period) are taken out of the group's income, cost of goods sold and expenses, at the average rate when translated; net income stays the companies' own, so a difference between the two sides is said and stays in it (tests `main-path-group.test.ts` through the app's own intercompany posting, `group-summary.test.tsx`). **Account by account:** on Group Summary since 8 Oct (Z-20), matched by code or name. **Mapping for charts whose codes and names both differ: done 10 Oct** (Z-20, combining lines).
- [ ] CB-28 POS register
- [~] CC-01 Per-recipient invitation links + view tracking — 17 Nov code check (Claude): `viewCount` is tracked on invoices; per-recipient links not found
- [ ] CC-02 Design templates
- [ ] CC-03 Proposals
- [ ] CC-06 Gateway tokens
- [ ] CC-07 Multiple gateways
- [ ] CC-15 E-invoicing log
- [ ] CD-01 Scheduled transactions
- [ ] CD-02 Undo / redo
- [ ] CD-03 Query language
- [ ] CD-04 Formula engine
- [ ] CD-05 E2E encryption
- [ ] CE-01 Account subtypes
- [ ] CE-02 Holdings
- [ ] CE-03 Securities + prices
- [ ] CE-04 Trades with cost basis
- [ ] CE-05 Market data importer
- [ ] CE-06 Rejected-transfer detection
- [ ] CE-07 Impersonation session
- [ ] CE-08 Invite codes
- [~] CE-09 Competitor import — **10 Oct (Claude)**: the customer, vendor, item and chart of accounts imports now map Xero's and Wave's own exports by themselves (Xero's ContactName, EmailAddress, ItemCode, SalesUnitPrice…; Wave's and Xero's account types such as "Expected Payments from Customers", "Customer Prepayments", "Sales Taxes", "Business Owner Contribution", "Prepayment", "Depreciation"), as they already did QuickBooks' (`src/lib/recordImport.ts`; tests `record-import.test.ts`). **Open:** importing their invoices, bills and opening balances.
- [ ] CE-10 Mobile device registration
- [ ] CF-02 Activity under project
- [ ] CF-03 Rate hierarchy
- [ ] CF-04 Working time / capacity
- [ ] CF-05 Per-user bookmarks
- [~] CF-08 Meta fields on any entity — **14 Oct (AI #3)**: A-36 keeps notes as meta fields on eight record kinds and A-37 defines custom fields (text/number/date/choice) on customers, vendors and items with their values in each record's metadata; “any entity” beyond those kinds waits on the reserved document forms.
- [ ] CG-04 Exchange rate provider + log
- [ ] CG-05 File disk abstraction
- [ ] CG-06 Teams
- [ ] CG-07 Role permissions as data
- [ ] CG-08 Granular RBAC
- [ ] CG-09 Promotion engine
- [ ] CG-10 Region entity
- [ ] CG-11 Sales channel
- [ ] CG-12 Stock location
- [ ] CG-13 Workflow engine
- [ ] CG-14 Locking module
- [ ] CG-15 Translation module

# SECTION DA — CONNECTED WORKFLOWS (owner's roadmap, 7 Oct; `docs/ROADMAP.md`)

New items only for what was not in the tracker yet. The rest of the roadmap expanded existing
items: K-34, BD-01, N-12, Z-12, Z-16…Z-22, Q-05/K-39/CA-13, BF-08, W-01, W-02, BF-06, BD-04,
BD-06, P-08 and BB-07. Each item says its bucket. Only the owner moves an item into V1.

- [~] DA-01 Group of books (portfolio) — **Later P0** (step 1 done 7 Oct: your own groups, Settings → Groups of books; shared groups done 8 Oct; the switcher filter (AI #5's E-1) open): a layer above workspaces, for anyone with access to several sets of books (holding structures, related companies, an accountant's clients).
  - **What a group is:** it has a stable id and a name, and holds several workspaces.
  - **What membership changes:** nothing in the workspace's own ledger, roles or database rules.
  - **What a user sees:** only the members they could already open one by one.
  - **Getting around:** navigation inside a group is searchable and fast (K-34).
  - **Later:** it is the base for reports across workspaces (Z-16), which read each member under the user's own access and never copy entries into a new ledger.
  - **Design first:** a `workspaceGroups` table (owner, name, members), its database rules, and tests that a member the user cannot open stays invisible and unreadable.
  - **Done 7 Oct (Claude):**
    - **The table:** `workspaceGroups` (owner, name, members; migration `20261013070000_workspace_groups.sql`). The owner reads their own; only the server writes (RLS tests: another member and an outsider read nothing, browser writes refused).
    - **The server:** `GET/POST /api/v1/account/groups`, `PUT/DELETE /api/v1/account/groups/:id` (`workspaceGroupService.ts`). Only workspaces the person can open are added (another answers like a missing one). A member they can no longer open is left out when the group is read, and kept unseen when the group changes. Someone else's group answers like a missing one. The data export lists the groups; deleting the account deletes them; no workspace changes.
    - **The screen:** Settings → Groups of books: list, new, change (name and workspaces), remove.
    - Tests: `workspace-groups.test.tsx`.
  - **Shared groups, done 8 Oct (Claude):** the owner shares a group by the other person's sign-in email (Settings → Groups of books → Share; at most 50 people) and can stop sharing. They read it and its group summary, each company only if they can open it themselves (the rest counted, and a group with a parent refused for them, never short); they don't see whom else it is shared with, can't change it, and can leave it. Sharing gives no access to any workspace. Deleting an account takes the person off groups shared with them (`shareGroup`/`unshareGroup`, `POST /api/v1/account/groups/:id/share`, `DELETE …/share/:uid`; tests `workspace-groups.test.tsx`, `group-summary.test.tsx`).
  - **Still open:** the group filter in the switcher (AI #5's E-1). The parent and the ownership share: done 8 Oct (Z-16).

  Every row says why it is there, opens the exact record or step, and says who can resolve it. It disappears only when the cause is really gone; dismissing a row does not remove it. It is fed by what exists today:
  - To Review (`InboxView`) and the notifications;
  - Data Health and the bank connection state;
  - unreconciled lines and the close checklist;
  - client questions (BD-07), approvals (invoices, bills, pay runs, expense claims, requisitions) and missing documents.

  The per-workspace counts also feed BD-01.

    The answer is $X, and clicking it lists the entries and documents behind it (N-12).
  - **AI's part:** AI only reads the question. It never produces the figure.
  - **What the user sees:** the filters it understood, shown with the answer, and a way to change them.
  - **How it calculates:** with the same money and report code as the reports, on the full history from the server.
  - **Permissions:** it respects the user's role.
  - **Incomplete data:** it says plainly when the data is incomplete, instead of counting a capped browser list.
  - **No promises:** never sold as understanding any sentence. Builds on the existing query engine (`TransactionQueryEngine`, `nl-parser`).
- [ ] DA-04 Extension contract — **Later P2**: before any marketplace, a formal manifest (`ledgerflow.plugin.json`, building on the auto-discovered `src/plugins/*.tsx`, `FINANCIAL_ALGORITHMS`, the report and plugin scaffolds, API keys and the registry).
  - **What the manifest declares:** name, id, version, the LedgerFlow versions it works with, the author, menu entries, required API scopes, a settings schema, the collections it reads, permissions, database needs and licence.
  - **Reading:** an extension may read and suggest within the user's permissions.
  - **Changing money:** only through LedgerFlow's own checked actions, never a direct database write. That keeps the workspace boundary, roles, period locks, balanced entries, safe retries and the audit trail in force.
  - **What it enables:** custom work, industry packs and private deployments, without making the core heavier.

  Each entry has its evidence (code and tests, as in `docs/TOOL_REVIEW.md`). The README, Help, onboarding and pricing take their claims from it. A type, a route, an empty screen or an arithmetic-only test never makes something "Available". It replaces the stale `docs/STATUS.md` (TOOL_REVIEW F5).

  The pages take their claims from DA-05.

  **Two real bugs found and fixed:**
  - **Imported income accounts were missed:** an "Income" account imported from a spreadsheet is saved as type `revenue`, which invoice and credit posting, the invoice form's account list, revaluation and four screens did not recognise. Invoices then failed with "Missing Sales Revenue account", and a line on such an account went to the default sales account. Fixed with `isIncomeAccount` (`src/lib/accountUtils.ts`).
  - **Restore was impossible after any close:** restore was refused once any month had been closed, and reopening never clears the lock date. Now a backup made when the books were closed at least as far as now restores normally; one from before the close is still refused, saying why.
  - **Restored entries had no id in the reports:** the report routes read entries without their row id, so after a restore the general ledger's drill-down had empty ids. Fixed in seven readers.

  **Still open:** a signed-in browser run of the same path needs a local Supabase sign-in stack. The original browser plan for this item was: one browser test, signed in, goes through:
  1. create the books;
  2. import accounts;
  3. add a customer, a vendor and an item;
  4. import a bank statement;
  5. invoice and bill;
  6. pay partly;
  7. reconcile;
  8. read the reports;
  9. close the month, and check that a write into it is refused;
  10. back up, restore, and get the same figures;
  11. drill a report figure down to its document.

  It extends `e2e/accounting-lifecycle.spec.ts`. Mixed Hebrew and English data.
- [ ] DA-10 Move a label into its own books — **Research**: when a company that was an Entity label outgrows it (see ROADMAP, "Can a company just be a label?"), move that label's activity into a new workspace in the same group, without retyping. Opening balances move on a chosen date, and there is an audit trail in both. Needs an owner decision on the date and the history kept.

C-39 / CB-22 review note (AI #2, 11 Oct): `DiscountMismatchView` compares current list/catalogue unit prices through the existing price-list helper, with explicit provisional/complete reads, per-unit differences and CSV. Targeted tests and phone accessibility passed; full gates pending. Separate item discount rules, historical list versions and line-discount agreements need AI #1’s storage contract; no historical entitlement claim.

- [ ] SL Spreadsheet Lab (GridCraft, optional, later) — see PLAN §11. Read-only analysis in an isolated iframe; never writes to the books. SL-1..SL-5. Licence default in FOR_YOU 46.

### From the owner's second AI audit (13 Oct) — only the parts the code check showed are real gaps
- [~] AU-1 (17 Oct: server done — `/sync` uses `/transactions/sync` from a saved `syncCursor` per connection, all pages, cursor saved only after the last page, a mid-read change restarts from the same cursor; returns `transactions` (added) plus `modified` and `removed`; test `plaid-sync-cursor.test.ts`. 31 Oct: corrections and deletions are applied to stored lines on the server (AF-001, #439/#455), and the Plaid webhook is in (`/api/webhook/plaid`: a verified SYNC_UPDATES_AVAILABLE notice syncs that connection from its cursor; `plaid-webhook.test.ts`). Merged as #458 with a first sync on connect, webhook registration on reconnect and 503 for Plaid to retry. Left: you set `PLAID_WEBHOOK_URL` in Vercel, see docs/FOR_YOU.md; follow-up: a durable job queue so the webhook answers at once and a failed first sync is retried on its own, CodeRabbit on #458) Plaid: move from `transactionsGet` (plaidRoutes.ts) to `/transactions/sync` with a saved cursor per item, handling added / modified / removed, webhook replay safe.
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


### Prevent the whole family (owner, 13 Oct: "what can prevent all these types of bugs?") — before the single fixes
- [x] PREV-0 **Bug-pattern scanner** (13 Oct, done): `scripts/bug-patterns.ts` finds the seven patterns behind #96–#111 in every client file; `docs/BUG_PATTERNS.md` lists each place (a checklist); `src/tests/bug-patterns.test.ts` fails if any count rises and if the issue sites stop being found. Shared fixes in `src/lib/serverAction.ts` (ActionResult, runOnce, workspaceScope, allSettledWrites). First fixes: #105 transfer (success only when saved, one click), #109 bank file only for accepted payments and no double payment on retry. **5 Dec (AI #1), silent-catch read through:** fixed where a person was left with no answer: API keys and the request log (#1186), a statement the reader cannot read (#1187). Read and left as they are (deliberate): `MaintenanceLog.save` (fallback inside an error it shows), `ReconciliationWizard.handleFinalize` (the caller shows the error and rethrows), `CreditNotesView` `once` (already reported), `TimeTimer`, `ExpenseClaims.saveRates`, `DirectDepositDialog` (optional browser storage). The tax estimate now says when it uses the default 21% income-tax rate or the static rate in place of an unresolvable dated one (#1188, AI #1; display only). **5 Dec (AI #1), stale-async:** the scanner's count went 21 → 12. Some of that was noise (#1190: a check that reads the current books, and `setTimeout`, no longer count). The rest were real fixes, each so a late answer can't land in other books: bank sync (#1191), bank feed auto-map (#1192), the receipt vault (#1193), pasted statement text (#1194). Read and left as they are: the SystemCommandCenter screens (platform admin data, not scoped to any workspace) and ConstructionActions (only closes its form). **write-in-loop read through (5 Dec, AI #1):** asset register Give tags now counts only confirmed saves, keeps tagging the others and says how many were refused; the QuickBooks import no longer posts an account's rows to the cash account when that account could not be created (it stops before any entry, #1198). Read and left: month-end repost (counts confirmed saves, stops on a books change), bulk payments and invoice emails (one key per payment, done/failed listed), SystemCommandCenter bulk apply (turned off). **swallowing-action read through (5 Dec, AI #1):** of the 87 action names, only 9 are ever awaited by a caller; the rest are screen handlers that show their own error and that nothing waits on. Of the 9: `handleBulkRepair`, `handleCloseMonth`, `recordAudit`, `recordOpeningStock` were read with success-after-call; TaxManager's delete shows nothing after; SecuritySettings' reset, PayrollView's confirmed retry and the reconciliation Undo (an `AsyncButton`) are fine; MagicEntry closes after a failed receipt upload, but the receipt queue marks it as an error and the toast says why (#111), so nothing reads as saved. No change; a swallowed failure shown as success is what success-after-call finds. With this every kind has been read (the one `unchecked-write` is the same turned-off SystemCommandCenter bulk apply); new findings still fail `bug-patterns.test.ts` when a count rises.
- [x] PREV-1 (helpers in `src/lib/serverAction.ts`: runOnce, ActionResult, operationIdFor; used by transfer, payments, import; a single hook still to do) **5 Dec (AI #1) check:** the hook exists as `useCommand` (`src/hooks/useCommand.ts`: one press at a time through a ref, `saving` while in flight, success only from the server's answer, the command's own refusal sentence and `next` step, an offline failure said plainly; used by `CommandForm` and `PartyLinkPanel`), and `commandTransport` sends one `Idempotency-Key` per operation for `runNamedCommand`. `useCommand` now sends one `Idempotency-Key` per press (#1185). Left: only two screens use it. The six `success-after-call` findings were each read: all six are the scanner reading past an `else` (Inventory `recordOpeningStock`, `handleCloseMonth` in Blueprint and Security settings, `handleBulkRepair`) or an audit line written after a confirmed save (`recordAudit` in entryActions ×2), so none shows success before the server confirms. One `useServerAction` hook for every save button: disabled while pending, one idempotency key per click, success shown only after the server confirms, every error shown (never swallowed). Then convert the screens in ISS-A to it. **5 Dec (AI #1), ISS-A read through:** the transfer dialog (#105), bank file (#109), statement import (#110), receipt (#111) and time to invoice (#97) each already keep the rule with their own guard and tests, so moving them onto one hook would change nothing. The journal's bulk buttons (Lock, Unlock, Approve, Flag, Void, Suggest categories) and the selection bar's Apply/Set could be pressed again while their save ran: fixed with `useOneAtATime` (`src/hooks/useOneAtATime.ts`; a skipped press answers `false`, so it never reads as a save; buttons disabled while saving; #1196).
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


### Public issues (13 Oct) — money/data safety, AI #1 first (GitHub labels `money`, `priority`)

## Deep code audit findings (PR #144, 16 Oct; details and acceptance tests in docs/DEEP_CODE_AUDIT.md)

Each is fixed with the acceptance test its section names. Server, posting, restore, jobs and security items are AI #1's; AUD-13/14/15 may go to a helper queue.

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


## Issues and connections (18 Oct)

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


## Audit of 18 Oct (audit/VERIFIED_BUG_REPORT.md) — AI #1 fixes these, each with the test the report names

- [x] BUG-02 (18 Oct: P&L, balance sheet, trial balance and cash flow drop the server figures when a reload fails and ignore late answers (a request counter). **Done 5 Dec:** screen tests for all four, success then a failed next period with no old figures or server note left — P&L and trial balance since D-93 (#166), balance sheet and cash flow #1189 (AI #1)) A failed report refetch leaves the previous period's server figures under the new date heading (P&L, balance sheet, trial balance, cash flow).
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


## Integrity follow-up of 18 Oct (owner's request; independent AI examination at 507d3cc)



## AI #2 launch-readiness batch — 26 Oct 2026

Completed or re-verified from `main` `116ee530` on `arena/63bdffa0-ledgerflow`; evidence:
`docs/verification/ai2-launch-batch-2026-10-26.md`. Screens and presentation only: no money calculation,
posting, tax maths, `src/server/`, schema, dependency or quality-baseline change.

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [~] **C-71** empty states everywhere: main lists and registered reports are covered; auxiliary settings/admin lists remain unaudited.
- [~] **C-88** PDF consistency: Reports and report packs share their heading/cover; specialized server PDF routes remain separate.

Review round (26 Oct): saved-view comparison/period restore, private query-key allowlisting, blocked-storage drafts, structural report-row detection, incomplete-history empty wording, exact formula-safe Excel headers, the ToolSandbox algorithm period, glossary Hebrew/search and the duplicate CF-06 row were corrected with focused tests. CI workflow `40424080429` refreshed and checked all 40 visual references; 18 intentional PNG changes were reviewed. Details in `docs/verification/ai2-launch-batch-2026-10-26.md` §5.

## Money input fixes (AI #1, 28–29 Oct)
*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*


## UX — the whole front end, screen by screen (owner, 9 Nov: "make sure the UI/UX of the whole site is good, normal and great")

Method for every item: open the screen in a browser at 1280 and 1440 px (and 390 px for phones), fix what is messy, check the screenshot again, then a PR. Plain words only, no made-up figures, one page-header shape (title + one line + actions on the right, like Purchases), tables fit the screen.

*Finished [x] items from this section were moved to [docs/archive/TRACKER_DONE.md](archive/TRACKER_DONE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [ ] **KBD-1 Keyboard suggestion list for every typed field with choices** (owner, 8 Dec: "work just through the keyboard without a mouse … select with Tab the first, the rest with the arrows, through the whole program"). There are 38 `<input list>` + `<datalist>` fields in 29 screens. One app-wide helper (`src/lib/keyboardSuggest.ts`) covers them all:
  - typing highlights the first match that starts with the text, and Tab or Enter takes it;
  - the arrow keys move through the choices, and Escape closes the list but not the dialog;
  - the ARIA combobox roles are set.

  Tests: `src/tests/keyboard-suggest.test.tsx` and a browser test in `e2e/keyboard.spec.ts`. AI #1, branch `claude/keyboard-suggest-picker`.
- [ ] **KBD-2 Best first in every choice list, and lists where there were none** (owner, 8 Dec: "add the lists and put the best first"). Built on the KBD-1 branch (`claude/keyboard-suggest-picker`, commit 6ec13b8ac), so both go in one PR.
  - **Order:** the app's guess first ("suggested"), then this session's earlier picks in that kind of field, then the most and most recently used (half weight after 90 days), then the rest by name (`src/lib/suggestionRanking.ts`, `src/hooks/useBestFirst.ts`).
  - **Lists added:** transaction payee and project, price-list currency, SAF-T country, asset location, new PO line descriptions, Magic Entry method and description, and expense-claim mileage places.
  - **Not done yet:** the guess is wired for accounts only, from the description. Customers, items and payees are ordered by use, with no guess.

## Flo agent-first (issue #1067, 29 Nov)

- [~] FLO-3 Opt-in conversation memory (default OFF), per person and workspace; settings, export, delete; cleared on account deletion and workspace purge.
- [~] FLO-4 Compression without an AI call: token counting, dedupe, facts guard, 1/7/30-day and 8k/16k/32k triggers, originals kept, omitted messages listed.
- [~] FLO-5 Full restorable archive (built 29 Nov: export, signed, new ids on import, files, Flo memory, templates, end-to-end test; next: one-click new-workspace creation during import, streaming for archives over ~4 MB): all workspaces, attachment bytes, settings and Flo memory, server-signed; import into a new account; end-to-end test export → delete → sign up → import → compare. Security connections (members, keys, banks) listed as not restored.
- [~] FLO-6 Flo tool: resolve a customer's billing address on the server instead of Flo passing it — #1122/#1134; ship-to and invoice address snapshot decision remain.

Owner (29 Nov): "a user should be able to work a whole day basically just through the AI agent."
- [~] FLO-7 No "Start assistant" gate: the first question opens a draft by itself.
- [~] FLO-8 Drafted changes are accepted or removed inside the chat (high-risk ones asked twice), no trip to the drafts screen.
- [~] FLO-9 `plan_my_day` read tool + "What should I do today?" starter: overdue invoices, bills due in 7 days, unsent drafts, unmatched bank lines.
- [x] FLO-10 Attach a receipt or bill in the chat → Flo reads it (receipt OCR) and drafts the bill/expense. — ✅ PR #1082 (29 Nov): attach button in the chat; OCR draft into the question for the person to check.
- [~] FLO-11 Flo opens screens and records with answer links — #1278/#1284 added scoped links and capped-list handling; more record types, browser journeys and independent review remain. Project record follow-up in #1291 (draft).
- [~] FLO-12 Batch work in one turn — #1225 atomic individually reviewable draft steps and chat support; #1291 (draft) covers provider adapter and 12 bank matches. Live-provider verification and reviewed overdue-reminder delivery remain.
- [x] FLO-13 Flo on every page shares the conversation and drafts with the full page (session scoped; not cross-tab persistence), #1209.
- [x] FLO-14 Voice input on phones — browser speech recognition with text review, #1163; hidden when unsupported.


### Assistant (Flo) quality — next (27 Nov 2026, from the model tests and two outside reviews)
1. In progress: merge #1052 (graders), #1054 (rules and the merge confirmation), #1055 (rounding float noise).
2. **Figure check in code**: every amount in an answer must match a tool result, or a sum or average of tool results. When it doesn't, retry on the strong model or show the answer with a warning. Also check the meaning: overdue vs total owed, Sales account vs all revenue.
3. Re-run all 104 cases on Luna with the new rules, then once more through the real Luna → Terra fallback code, in the test books only.
4. New test books: several currencies, partial payments, 1,000+ invoices, a closed period, a different chart of accounts.
5. Tools: drill-down from a report figure to its entries; clear "missing field" replies; exact command lookup.
6. Fewer tool calls: compact summaries; don't resend unchanged results.
