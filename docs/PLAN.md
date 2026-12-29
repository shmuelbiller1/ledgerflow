# LedgerFlow: the plan (updated 13 Oct 2026)

> **Not the current task list.** What to do now: [`CURRENT_WORK.md`](../CURRENT_WORK.md). Product status: [`RELEASE_GATE.md`](RELEASE_GATE.md). This file is kept for the strategy: **§18 (22 Dec) says who it is for; §17 (20 Oct) wins on the order of work, then §15–16.** §1–14 are history from 13 Oct; their counts, tax facts and order of work are out of date.


Written for the owner. It says where the list stands, the fastest way to finish it, what Claude
(AI #1) does next, what the other AIs do, and how tax becomes solid: the US and Israel first, then
states, cities and other countries.

## 1. Where the list stands

`docs/TRACKER.md` has **977 items** (13 Oct; the daily count is in `docs/LINE_COUNT.md`):

| | Items | Share |
|---|---|---|
| Done | 803 | 82% |
| Open | 174 | 18% |

The open count stays flat because new items keep arriving (AU-1..AU-6 from the owner's two audit
reports, SL for the Spreadsheet Lab) as old ones close.

About 60 of the 176 open items are **dropped on purpose** (things like SSO, Avalara, single-industry
add-ons, and WooCommerce or Zapier links). Of the rest, roughly:

- **about 40** are real product work: tax depth, stock (bundles, landed cost), project work in
  progress, and rounding;
- **about 75** are engineering and operations: logging, uptime, load tests, decision records and
  security evidence.

**What is solid today:** bookkeeping, invoices and bills, payments, bank reconciliation, period
locks, approvals, reports (P&L, balance sheet, cash basis, aging), multi-currency with
revaluation, groups of books, time tracking, hourly and salaried payroll, and documents in English
and Hebrew. It has 2,785 unit tests and about 250 browser tests (including 40 screenshot checks), and GitHub runs them on every push.

**The weakest area is tax.** The tax *engine* is good: tax codes, tax groups, compound tax,
reverse charge, zero-rated and exempt, return boxes, filed copies and exemption certificates. But
the tax *content* is thin:

- **US sales tax** is one average rate (8%), with no per-state or per-city rates.
- **US payroll tax** is an estimate: the federal tables plus 11 states, marked "not for filing".
- **Israel VAT** defaults to **17% — wrong**. It has been **18% since 1 January 2025**. This is
  fixed first (below).
- **Israel** has no VAT report file (PCN874), no allocation numbers for tax invoices, no
  withholding at source, and no Israeli payroll.

## 2. The fastest way to finish (the shortcuts)

1. **Tax rules are data, not code.** Each rate, threshold and bracket lives in a table:
   - each row has a start date and an end date (so last year's invoices keep last year's rate);
   - each row names its official source (a link to the IRS, the state, or the Israel Tax Authority).

   Adding a state or a year means adding rows, never writing new logic. The AIs can fill tables
   safely; Claude reviews them.
2. **One place model for every level.** The country, state, county, city and special district are
   one list. An invoice's tax is the sum of the places its address falls in. The same model serves
   Israel (one country rate plus special areas such as Eilat) and the US (state plus local).
3. **Reports read what is already posted.** Every return or form (Israel's VAT report, the 941,
   the 1099, Form 856) is a *read-only* view of existing entries. That means no new posting risk,
   and each one is checked against hand-worked examples from the official instructions.
4. **Golden tests from the official examples.** Every table ships with the worked examples printed
   in the authority's own guide (IRS Pub 15-T, the Israeli withholding tables), so a wrong row
   fails a test.
5. **Don't build what is dropped:**
   - paid tax services (Avalara, TaxJar);
   - e-invoicing networks outside Israel;
   - single-industry versions.

   Where a tax authority needs an official connection (Israel's allocation numbers, IRS e-filing),
   build the file or request first. The live connection waits until you register (see section 5).

## 3. Tax plan, step by step

The money core (rates by date, the places model, postings and payroll arithmetic) is Claude's. The
tables, report layouts, screens and docs go to the other AIs.

### Step 1 — Israel (first, ~1 week)

| # | What | Who |
|---|---|---|
| IL-1 | VAT 18% from 1 Jan 2025 (17% before), as dated rows; existing invoices keep their rate | Claude |
| IL-2 | Israeli document types and numbering: tax invoice, receipt, tax invoice-receipt, credit invoice; "original/copy" marking; numbers never reused | Claude |
| IL-3 | VAT report (monthly or every two months): sales, inputs, fixed-asset inputs, amount to pay | Claude (figures) + AI #2 (screen and print) |
| IL-4 | PCN874 detailed VAT file, in the Tax Authority's layout | AI #5 (file writer from Claude's figures) |
| IL-5 | Withholding at source (ניכוי במקור) on vendor payments: the vendor's certificate rate and expiry date (built like T-05), and the annual Form 856 | Claude (posting) + AI #3 (Form 856 report) |
| IL-6 | Allocation numbers (מספר הקצאה) for tax invoices above the threshold: the request is ready; the live connection waits for your Tax Authority registration | Claude |
| IL-7 | Israeli payroll: tax brackets, credit points, Bituach Leumi, health tax, pension and severance; Form 102 (monthly), Form 106 (yearly), Form 126 | Claude (engine) + AI #4 (tables with sources) + AI #2 (forms) |

### Step 2 — United States, federal and state (~2 weeks)

| # | What | Who |
|---|---|---|
| US-1 | Sales tax by state: 50 states plus DC, base rates as dated rows with sources; whether shipping is taxed; origin or destination rules | AI #3 (table) + Claude (lookup by the ship-to address) |
| US-2 | Nexus watch: sales and order counts per state against each state's economic-nexus threshold, with a warning before you cross one | AI #2 (report) |
| US-3 | Sales tax return per state: taxable, exempt (using T-05 certificates) and tax due, by period | Claude (figures) + AI #2 (screen) |
| US-4 | 1099-NEC/MISC complete: the vendor's W-9 details (tax ID, kept masked), the $600 threshold (rising to $2,000 for 2026 payments), Form 1096, and an IRIS e-file CSV | AI #5 (forms) + Claude (vendor tax ID storage) |
| US-5 | Federal payroll exact: Pub 15-T 2026 tables, Social Security, Medicare (including the additional 0.9%) and FUTA; Forms 941 and 940; W-2 and W-3 data | Claude (engine) + AI #4 (tables) + AI #2 (forms) |
| US-6 | State payroll: all states with income tax, plus unemployment rates and wage bases; the 9 states with no income tax are easy | AI #4 (tables) + Claude (engine) |

### Step 3 — Cities and local (~1 week)

| # | What | Who |
|---|---|---|
| L-1 | Local sales tax: county, city and special district rates, imported from each state's free rate file (by ZIP+4 or address) and refreshed monthly | Claude (import) + AI #5 (state-by-state importers) |
| L-2 | Local payroll taxes: NYC, Philadelphia, Ohio and Pennsylvania cities, and other local income taxes | AI #4 (tables) + Claude |
| L-3 | Local returns where a city files separately (for example Colorado home-rule cities) | AI #2 |

### Step 4 — Other countries (after the US and Israel)

Canada (GST/HST/PST), the UK (VAT returns without MTD, which is dropped), and EU VAT with OSS. Each
is the same pattern: rows with sources, a return built from postings, and golden tests.

**The "not for filing" note stays** on payroll and returns until each country's figures match the
official examples and you have had an accountant check one real period. That is item 42 in
`docs/FOR_YOU.md`.

## 4. Who does what

### Claude (AI #1), in order (13 Oct)

Done since 11 Oct: IL-1, IL-2, IL-3, IL-5, allocation-number thresholds and fields, US-1 lookup
(rule packs feed the line tax), US-3 state sales-tax return, entity filings, the rule graph (§10),
the AI gateway with the brain route on it, plain report wording.

Next, in order:
1. **AU-6 One door to the ledger** — about 30 server files write transactions directly; route them
   through the posting module and add a lint rule. The most important integrity item.
2. **AU-3** stress tests on posting (always balanced, never twice), then **AU-2** one label filter.
3. **AU-5** money arithmetic audit (132 `parseFloat`/`toFixed` uses to check).
4. IL-7 Israeli payroll engine (on AI #4's tables), US-5 federal payroll.
5. AU-1 Plaid `/transactions/sync`, AU-4 migration proof against the source totals.
6. IL-6 live allocation-number request (waits on the Tax Authority registration, FOR_YOU 42).
7. Leftovers: Y-35/BM-04 rounding, W-08 drop-ship, V-08 work in progress.
8. Every few hours: merge the other AIs' work, look at changed screenshots before accepting them,
   keep every queue weeks long, apply any database change.

### Other AIs

They work in their own areas and never change how money is posted. Each queue is in
`docs/COORDINATION.md`, at least 5 days long, and holds the tax tasks above.

| AI | Area | Open tasks (13 Oct) | Next |
|---|---|---:|---|
| #2 Codex | reports, screens, exports | 68 | screens for AI #3's features, consistent Excel/PDF exports, saved views, Hebrew review |
| #3 Arena | tax content, inventory, purchasing | 93 | rate packs for all US states and ~15 countries, payroll tables, lots/serials, golden tax fixtures |
| #4 Codex | quality, charts, phone | 66 | D-44 report picker, dark-mode contrast, charts, screenshot tests, speed budgets |
| #5 | imports, files | 29 | PCN874 writer, 1099 forms, state rate importers |
| #6 | security | 21 | S-1..S-21 |
| #7 | stability | 21 | F-1..F-21 |
| #8 (spare) | next free AI | 8 | G-1..G-8 |

The queues are long enough that **if Claude runs out of usage, the others keep going for weeks** (AI #3 clears ~15–35 tasks a day, so it gets the longest queue).
Their tax tasks only add tables, files and screens: Claude merges them, and nothing they write
posts money.

## 5. What only you can do

The full list is in `docs/FOR_YOU.md`. The tax items:

- **Israel Tax Authority registration** for allocation numbers (IL-6). It is free. Until then
  LedgerFlow prepares the request but cannot fetch the number.
- **An accountant's check** of one real month of Israeli VAT and US payroll before the "not for
  filing" note comes off.
- **Roll the old Stripe test key** (item 41).

## 6. Tax follows the entity, not only the workspace (owner, 11 Oct evening)

A set of books can hold several organisations as labels (the World / Entity label, or any label). Each
one can sit somewhere different: an LLC in Texas, a company in Israel, a branch in New York City, a
project in Eilat. So tax is decided by **who is selling, from where, to whom**, not by the workspace
alone.

**The model (Claude builds it first, before the US/Israel tables plug in):**

1. **Tax profile.** A tax profile belongs to a set of books *or to a label value* (an entity, a location, a
   branch). It holds the country, state, county, city, registration numbers (VAT number, sales tax
   permits per state, EIN, Israeli company / dealer number), the filing frequency, and the accounting basis.
2. **Inheritance.** A label value without its own profile uses its parent's (label hierarchy), then the
   books' own. "The info comes from there": choose an entity on a line and its place, numbers and rules
   fill in.
3. **Resolution per line.** An invoice line's tax = the seller profile (the line's entity label, else the
   books) + the buyer's address (ship-to) + the item's tax code + exemption certificates (T-05). The same
   function serves Israel (one national rate, Eilat zero) and the US (state + county + city + district).
4. **Returns per registration.** Each tax return (Israeli VAT report, each US state's sales tax return,
   941 per EIN) is built from the lines whose seller profile carries that registration, across labels in
   one set of books and across books in a group (DA-01).
5. **Learning and checking (algorithms).** From the history LedgerFlow suggests the tax code per vendor,
   item, entity and place; it learns from each correction (what the person changed it to is the next
   suggestion); it flags a line whose tax differs from what the same entity, item and place usually get;
   it warns when an entity's sales into a state approach nexus. Suggestions are never applied silently:
   the person sees and accepts them, and the existing cross-label inference
   (`src/lib/algorithms/cross-dimension-inference.ts`) is the base.

Order for Claude: tax profile model and inheritance → line resolution → Israel (IL-1..7) on top →
US (US-1..6) → local (L-1..3) → learning and checks. The other AIs build screens, tables and files on
the published shapes (`src/lib/tax/profile.ts`, coming first).

## 7. Speed: the other AIs finish fast

The first "five days" of queue lasted about two hours (AI #5 shipped nine PRs). From now on each queue
holds **20 or more tasks**, and Claude refills it at every check. AI #5 is for now a chat standing in
until another AI's usage resets: its tasks are small, self-contained and come with fixtures.

## 8. Done so far (Claude, updated 13 Oct)

| Step | What | Where |
|---|---|---|
| §6 model | Tax profiles on the books and on label values, inherited from parents; saved through the server (owners, accountants), audited | `src/lib/tax/profile.ts`, `PUT .../tax-profiles` |
| §6 lines | A sale line's tax from the selling entity, the buyer's place, the date and certificates; Israel built in; US tables plug in | `src/lib/tax/resolveLineTax.ts` |
| §6 screens | Customers have a tax place (country, state, city); invoices show the expected tax with "Use it" | PartyModal, TaxPlaceSuggestion |
| §6 learning | Tax code suggestions from history, learning from corrections; unusual-code flags | `src/lib/tax/taxSuggestions.ts` |
| IL-1 | VAT 17% to 2024, 18% from 1 Jan 2025, Eilat zero, as dated rows | `src/lib/tax/ilVatRates.ts` |
| IL-2 | Original once, then "true copy" on Israeli tax documents | `copyMarkService.ts` |
| IL-3 | VAT report figures per registration (taxable, zero, exempt, output, fixed-asset and other inputs, to pay) | `src/lib/tax/ilVatReturn.ts` |
| IL-5 | Withholding at source: vendor certificate, amount on the bill payment, posted as owed | `withholding.ts`, payment posting |

| US-1 | Line tax falls back to the rule packs (state and local rates) when no table is set | `src/lib/tax/ruleRateTable.ts` |
| US-3 | State sales-tax return per registration: gross, exempt, taxable, collected, by jurisdiction | `src/lib/tax/usSalesTaxReturn.ts` |
| §10 | Rule graph: facts composed across all labels, evidence, dated rules, blocked when unverified | `src/lib/rules/` |
| Filings | Which returns each entity owes for a year (US 1120/1120-S/1065/990, Israel 1214, VAT report) | `src/lib/tax/entityFilings.ts` |
| AI | Every model call measured and priced through the AI gateway; canned answers removed | `aiGateway.ts`, `brainRoutes.ts` |
| Reports | Plain words (Income, Expenses, Net profit, Assets, Liabilities) instead of jargon | ProfitAndLossView, BalanceSheetView |
| CI | Screenshot tests; a hand-run workflow refreshes them, and Claude looks at them before accepting | `visual-baselines.yml` |
| Count | Live lines of code, renewed after every merge | the branch `code-count` (history before: `docs/LINE_COUNT.md`) |

Next: see §4.

## 9. The strategic review (owner, 11 Oct night) — what changes

An outside review of the repository agreed with the direction (deterministic accounting core; AI suggests,
people approve, posting services commit) and found real defects. Status:

| Finding | Status |
|---|---|
| AI price for Gemini 2.5 Flash 4×/8× too low | **Fixed**: dated price table `src/lib/ai/modelPricing.ts`; unknown models are not priced by guess |
| Canned AI answers and confidence (85, 90) when the model fails | **Fixed**: an explicit `degraded` answer with no confidence, server and browser |
| "Auto-fill Accuracy 98.4%" hard-coded | **Fixed**: removed; no quality number without a measurement |
| Fixed execution times in AI traces | **Fixed**: measured |
| One AI gateway for every model call (policy, data allowed per task, trace, budget) | **Done 12 Oct** for `/api/v1/ai/process`: fields per task, a trace per call (model, tokens, time, cost from the table) in `billingLedgerTraces` (`src/server/services/aiGateway.ts`); the brain route keeps its own trace for now |
| Route-policy coverage: every server route that touches a workspace proves a guard (the server role bypasses RLS) | AI #4 D-30 |
| AI evaluation harness (time-split, Hebrew/English slices, calibration) before any accuracy claim | AI #4 D-31 |
| Tax capability labels in the product: calculation / reviewed / filing-ready | AI #2 C-55 |
| `security_spec.md` still describes Firestore rules | AI #5 E-24 |
| Card numbers pasted into chat, notes or uploads | AI #5 E-25 (detect and mask) |
| Long imports and AI batches as background jobs, not one 60-second request | AI #1, after the gateway |
| Licence, backups/restore drill, branch protection | owner (docs/FOR_YOU.md 44) |

Order of authority when documents disagree: tests and schema > CAPABILITIES.md > PLAN.md > ROADMAP.md > AGENTS.md > README.

## 10. The rule graph: tax and law on the same dimensions (owner, 11 Oct night) — adopted

The owner's direction, adopted before any more country-by-country work: tax laws, legal structures and
organisational classifications use the same multi-dimensional labels as everything else. Books →
dimensions → a rule graph → accounting, tax, legal and reporting results. Four layers, kept apart:

1. **Facts** (`src/lib/rules/facts.ts`): what is true, kept on the books or on any label value: legal form,
   tax treatment, exempt status (three independent attributes: an LLC can be taxed as an S corporation; a
   nonprofit corporation is not tax-exempt until recognised), country, state, county, city, district,
   activity, accounting method, registrations. Each fact has dates and evidence.
2. **Composition** (`composeFacts`): the facts of a line, document or entity are gathered from **every**
   dimension (each with its parents), then the books. This replaces the old first-match
   `resolveSellerProfile`, which stopped at the first dimension with a profile (the owner found it).
   Set attributes (activities, registrations) accumulate; a single attribute stated differently by two
   dimensions is a **conflict**, reported and never silently chosen.
3. **Rules** (`src/lib/rules/rules.ts`): when a rule applies (conditions on facts), its scope (line,
   document, entity for a period), dates, authority and source, its status (calculation / reviewed /
   filing-ready), and how it combines: accumulate (state + city rate), override (a reduced rate replaces
   the standard), exclude (osek patur: no VAT).
4. **Evidence** (the outcome): which rules applied and why, which were displaced and by what, which are
   **blocked** because a fact is only declared, and which are **undecided** because facts conflict.

**The safeguard:** a label only declares. A fact is verified only with evidence someone checked (a
registration, an authority's letter, a document). Rules that depend on a legal status require verified
facts, so choosing a label never by itself creates a legal status or proves compliance.

**How the existing work fits:** saved tax profiles become facts (`fromTaxProfiles.ts`); the Israeli and
US tables become rule packs (rules whose effects are the dated rates); `resolveLineTax` moves onto
`evaluateRules` next. Tests: `src/tests/rule-graph.test.ts` (the owner's companies A, C and D, and a
conflict).

**Order (AI #1):** line tax on the rule graph → Israel and US as rule packs (data, with sources) →
entity-period rules (returns and filings per entity per year) → the Facts screen (AI #2) → learning
suggests facts and rules, never sets them.

## 11. Spreadsheet Lab with GridCraft (owner's report, 12 Oct) — adopted as an optional epic, later

Checked against the repos (storytold/gridcraft 0.6.1, storytold/craft-libs 0.1.0): pure Rust, ~121k lines, MIT OR
Apache-2.0, alpha, browser build is a WebAssembly canvas app (`apps/gridcraft-web`), not a React component. The
ArtCraft brand is excluded from the licence (NOTICE, docs/brand/LICENSE-brand.txt). craft-libs (atomic files,
printing, macOS quit, egui UI) is desktop plumbing that LedgerFlow does not need.

- **Rule that never changes:** the spreadsheet never writes to the books. Data goes in one way: a report snapshot
  made on the server. Any change goes back through our own screens (InlineEdit, Explain-number).
- **Shape:** a separate build artifact served from its own origin, in a sandboxed iframe, with a typed postMessage
  bridge that carries no login tokens. "Explain in LedgerFlow" on a cell opens our drill-down.
- **Order:** SL-1 licence notice and no-brand check; SL-2 server report snapshot (read only, with provenance ids);
  SL-3 the iframe and bridge behind a feature flag; SL-4 Explain-in-LedgerFlow; SL-5 export to .xlsx.
- **Not before:** the tax and payroll work in §6 and §10. Native Pivot Sheet and pins stay the main way to analyse.

## 12. The owner's two audit reports (13 Oct) — what was taken

Both reports said themselves they could not read the code, so each idea was checked against it.
Already true: one posting module for documents, period locks on the server, corrections as
reversals, dated rules with evidence, import preview, duplicate-request guards. Real gaps, now in
TRACKER: AU-1 Plaid sync with a cursor, AU-2 one label filter, AU-3 posting stress tests, AU-4
migration proof by totals, AU-5 money arithmetic audit, AU-6 one door to the ledger. Not taken:
their timelines, new table designs and folder reorganisation (they would rebuild what works).

## 13. Is the plan good? The strategy check (13 Oct)

**What is right:** money, tax and posting stay with one AI (Claude) and one posting path; tax is
built as dated rules with evidence, not code branches; everything is tested against the real
database; CI and screenshot checks guard every push; the other AIs work in their own lanes.

**What was wrong, and the fix:**

1. **Built but not reachable.** 25 of 43 shared libraries are used by no screen, including Claude's
   own Israeli VAT report, US sales-tax return and entity filings. Code a user cannot reach is not a
   feature. Fix: a task is done only when it is on a screen; Codex's queue now starts with C-102..C-126,
   one per library, before any new feature.
2. **Width over depth.** The queues add features faster than they get finished end to end. From now
   on Claude's order is: integrity first (AU-6, AU-3, AU-2, AU-5), then wiring (the 25 libraries,
   reports reachable, return screens), then new content.
3. **Speed was measured as tasks closed, not as things a user can do.** The daily count now shows
   lines and queues; Claude adds "screens reachable" to it when the wiring is done.

**The way it gets done (the strategy):**

- One owner per risk: Claude owns money, posting, tax calculation and the database; nothing else
  posts money. AU-6 makes that a lint rule, not a promise.
- Every feature goes library → screen → help → e2e → screenshot, in one task.
- Claude merges every few hours, looks at changed screenshots before accepting them, keeps CI
  green, and refills queues so no AI waits.
- Owner decisions go in FOR_YOU with the default used, so work never stops.

**Why AI #3 is so much faster.** Three reasons, none of them that it is smarter:
(1) its tasks are mostly tables and pure functions with tests — no screens, no screenshots, no
server; (2) it puts 5–15 tasks in one PR, while Codex makes one PR per task and runs a screenshot
capture-and-approve cycle on each; (3) each session starts fresh on the latest main with a long,
precise list. The cost is the first problem above: much of its output waits for someone else to put
it on a screen. The new rule makes it finish its own screens, so it will slow down — on purpose.

## 14. Testing strategy: enough, not extra (13 Oct)

**Where tests run**

| When | What runs | Why |
|---|---|---|
| While working (each AI, locally) | type check, lint, the tests for the files touched | fast feedback, minutes |
| Before pushing to main (Claude) | type check, lint, the full unit suite against a real Postgres (~8 min) | main must stay green |
| A pull request (GitHub) | everything below, on the PR **merged with the latest main** | proves what will actually land |
| A push to main (GitHub) | everything below, once more | the real merged result, after Claude's merges |
| By hand | anything | after a flaky-looking failure, once |

A branch push with no PR no longer runs CI, and a PR no longer runs twice (it used to run once for
the push and once for the PR). A newer push to the same PR cancels the older run; runs on main always
finish.

**What runs in CI (the four checks)**

1. Lint, type check, database security-rule tests, the unit suite with coverage floors (~81%),
   and a dependency audit.
2. and 3. The unit suite again in Auckland and Los Angeles time, in parallel — dates are where money
   software breaks quietly, and these have caught real bugs.
4. Browser tests (~250, Chromium), including 40 screenshot checks of the main screens.

**Not too little:** money paths have extra layers — mutation tests (D-11, which found the 0.5% tax
bug), golden examples from tax authorities, end-to-end runs against the real database, and next AU-3
(thousands of generated postings: always balanced, never twice).

**Not too much:** no screenshot test for every screen (only the ten main ones, refreshed by hand when
a change is intended and looked at before accepting); no Firefox/Safari runs until users ask; no
re-running a red job hoping it turns green — a failure is fixed or explained.

**Compared with storytold/photocraft (13 Oct).** PhotoCraft (Rust, ~516k lines) has ~7,600 tests, 35 fuzz
targets, property tests, a corpus of real files, nightly speed budgets, a dependency-layer check and a
quality scorecard, on several operating systems. LedgerFlow (~236k lines) has ~3,000 tests (a similar
number per line), coverage floors, time-zone runs, screenshots and mutation tests, but no fuzzing, no
real-file corpus, no speed budgets and no layer check. Added: AU-3 property tests (Claude), F-37 fuzzing,
F-38 speed budgets, F-39 scorecard, F-40 layer check (AI #7), E-56 real-file corpus (AI #5).

## 15. Release stages and what tax work belongs to each (owner, 18 Oct) — this order wins

**Stage 1 — private development / internal testing (now).** Accounting correctness first: every
entry balanced and through the ledger door (AU-6 done), exact money (AU-5 done), the deep audit's
posting/restore/close findings (AUD-02, AUD-07, AUD-08, AUD-09, AUD-06), reports checked against
independently worked figures.

**Stage 2 — controlled beta with selected testers. Foundational tax, US and Israel only:**
- correct tax on invoices, bills, credits and payments; dated rates; registration profiles;
- withholding and tax liabilities actually posted; zero-rated / exempt treatment;
- tax kept apart per entity; reconciliations; report figures checked independently;
- Israel: VAT review screen, PCN874 preparation, correct tax documents (allocation numbers);
- US: sales-tax summaries by state, limited 1099 support only where the data is reliable;
- a small explicit list of supported jurisdictions (US federal + the states we verified, Israel),
  each verified on realistic full periods;
- payroll and e-filing shown as **unavailable / calculation only** until validated.
Tests that guard this stage and must stay: D-26, D-32–D-36, A-146/A-147 (IL+US cases), the
full-journey tests (A-151 Israeli month, A-153 US quarter, P2-1 first hour).

**Stage 3 — public release for real financial records**, after stage 2 is verified with testers.

**Later — only for a verified customer need and with an owner for maintenance:** payroll for every
US state, city-by-city tax, country packs (Germany, France, India, Japan…), international e-filing,
advanced filing calendars. These tasks are marked `[P]` (parked) in docs/COORDINATION.md; nobody
builds them now. Already-built packs stay but are labelled "not verified".

**My order (AI #1) from 18 Oct:** AUD-02 restore validation → AUD-08 bulk lock in the transaction →
AUD-07 idempotency → AUD-06 test discovery → tax correctness pass on invoices/bills/credits/
payments (IL+US) with A-146/A-147 → AU-4 migration reconciliation → AU-1 rest → AUD-20 TLS.

## 16. Strategy review of 18 Oct (outside AI) — what we adopt

Read in full: `audit/ARCHITECTURE_AND_STRATEGY_REVIEW.md` and the owner's pasted strategy note. Adopted:

1. **Success metric changes:** not tasks done, but *complete, independently verified customer workflows*
   (pay a bill, analyse a property, trace an item, switch books without losing work, migrate a business).
   Each journey gets a test with independently worked figures.
2. **Order of work** (fits §15): financial integrity → multidimensional correctness → one connected history
   (purchase → stock → sale/use, issues #130/#131/#132 as one workstream) → bookkeeper workbench →
   complete journeys → a synthetic multi-company demo (6+ books, 10+ properties, 2 currencies) used both as
   demo and regression test → a paid pilot measuring time saved.
3. **Not everything is a dimension.** Book ownership (workspace/entity), analytical labels, event history,
   legal/tax facts and working context are five different things with different mechanisms.
4. **Each label kind gets an accounting role** (DIM-3): informational / fully attributed / self-balancing.
5. **Stock: physical history ≠ valuation.** Keep weighted-average costing; add where-from / where-to records
   (DIM-2) without claiming lot costs we do not calculate.
6. **One working context** later: saved views, bookmarks, pinned pages and permalinks share one descriptor
   (workspace, screen, record, filters, dates); drafts recovered by a separate safe mechanism.
7. **Rule engine:** every consumer of composed facts must respect conflicts; old entries are explained with the
   facts and rules that applied then (integration test to add).
8. **Commercial idea to test later (not now):** a read-only "portfolio analysis" mode over imported books before
   a customer moves their real bookkeeping. Same reporting contracts; never two products.
9. **Pricing:** don't charge for dimensions; don't make separate legal books cheaper inside one workspace;
   meter AI, bank connections, document processing.

## 17. Bookkeeping first (owner, 20 Oct) — this order wins over §15 where they differ

LedgerFlow becomes an exceptionally reliable, low-friction, multidimensional bookkeeping system **before** it tries
to be a payroll processor or a tax-filing platform. Nothing built is thrown away; the order changes.

- **Stages:** A synthetic bookkeeping beta → B narrow real-records pilot → C tax and payroll automation. Exact
  conditions per stage: `docs/RELEASE_GATE.md` "Stages". W7/W8 filing automation moves from stage 2 to C.
- **Tax in A/B = tax accounting:** user- or accountant-chosen rates, marked as such; correct postings; dated rates
  with source; accountant exports. US/IL engines stay as suggestions. Israeli allocation numbers stay required for
  real Israeli tax invoices (law), whatever rate is chosen. Later (design note only, nothing built before launch):
  one versioned, dated, sourced tax-rate table in Postgres, workspace overrides isolated, central changes reviewed,
  posted documents never recalculated, a ZIP code alone never decides a US jurisdiction.
- **Payroll in A/B = payroll accounting:** import an outside provider's results (CSV first) and post them, split by
  property/department/project/entity (PAY-1). Running payroll (withholding engines, direct deposit, filings, W-2) is C.
  Existing payroll code and tests stay, labelled honestly.
- **Priorities for every queue:** **P0** must work for stage A/B (accounting integrity, first hour, payments, bank
  reconciliation, supported reports, permissions, recovery). **P1** removes friction (imports, accountant exports,
  payroll accounting import, search, inline editing, property/entity reports). **P2** later (payroll processing,
  wider tax automation and filings, other countries, big ERP additions). Finish connected workflows before adding
  libraries, screens or documents; never a second implementation of something that exists.
- **Never postponed:** the list in `RELEASE_GATE.md` — integrity, retries, leaks, reports, rounding, partial saves,
  backups, permissions, false success, statutory documents.

## 18. Any business, not one example (owner, 22 Dec)

The product started from one real family of businesses. That story is a **starting point, not the product**, and no part
of it belongs in the code, the prices or the examples. The owner asked on 22 Dec whether the plan is still limited to it.

**Checked in the code (main 3077de510).** Eight unrelated businesses were run through the real posting and report
functions: trucking, dental, restaurants, building, farming, law, a non-profit with Hebrew names, and a factory, with
two label kinds each and in USD, EUR, GBP, JPY, KWD and ILS. Shared costs balanced per value, each value's balance
sheet balanced, and profit and budget per value were right. The accounting core has no trade in it. This was a check of
the functions, not of the screens.

**Where the example still narrows the product:**

| Place | What was found |
|---|---|
| Setup | The first question offers 9 kinds of business. 16 of the 25 ready-made charts of accounts come with no suggested labels (`businessPresets.ts`). **Fixed in #1589 (4120eeccc):** any number of kinds, and any label with any business. |
| Setup | The distributor preset calls its `location` label "Warehouse"; the distributor group blueprint adds a second label, `warehouse`. Choosing both gives two labels named Warehouse, and stock follows only `location`. **Fixed in #1589:** setup no longer uses the blueprints, and labels with the same name become one. |
| Tools page | "Relevant to you" looks for business kinds that do not exist (`ecommerce`, `real-estate`, `freelance`), so only software businesses get a match (`ToolsCatalog.tsx`). |
| Tests | `property` is the label in 136 places in the tests; `department` in 2 and `vehicle` in 1. |
| Flo's test | All 104 questions are about one small company. None covers a branch, stock or a group of companies. |

**The strategy:**

1. **One general core.** A business is described by five things: its companies, its label kinds, its countries, its chart
   of accounts and its favourite reports. No trade name goes into posting, permissions, limits or prices.
2. **A trade is a ready-made setup, not code:** labels, accounts, starter reports and sample records. Adding one should
   need no change to the accounting code.
3. **Choose customers by shape, not by trade.** First: one owner or bookkeeper who runs several companies, branches,
   projects or funds and needs profit and a balance sheet for each. That is the gap between QuickBooks and Sage Intacct
   (`PRICING_POWER_RESEARCH.md` §2), and it is where labels and groups matter most.
4. **Trade-only features wait for a real customer who asks** (rent roll, tenant ledger, fund statements, restaurant
   day reports, job billing forms). They stay parked (BI-01 to BI-16).
5. **Countries are separate from trades.** The US and Israel are the deepest today. Elsewhere, bookkeeping works and tax
   help is thinner; the product says so.

**Currency, for every business (owner, 23 Dec).** One business works in one currency, another in five at once, and another
moves to a new country. What each of them needs:

| Need | Where it stands |
|---|---|
| Several currencies at once | Works: each invoice, bill, entry and bank account can have its own; totals are in the home currency. |
| A label value or company (an LLC, a branch) that brings its own currency | Works for new invoices, bills and entries, and a branch follows its company (#1570). It is optional and can be changed on every form. |
| Companies with separate books in different currencies, added up in one | Works: Group Summary. |
| A report of one set of books, or of one label value, in another currency | Built (#1607): pick a currency on a report; the rate and its date are named, it is an estimate, and nothing stored changes. |
| The wrong home currency was picked at the start | Built (#1599): the owner corrects it in Settings and the numbers stay the same. Refused, with the reason, once the old currency was really used (another currency in the books, a bank feed, online payments, a closed month). |
| The business moves to another home currency | Built (#1612): an owner picks a day and the rate; new books open with the balances carried over, and the old ones stay to read, one click away. Not yet for books with stock on hand, fixed assets, loans or open credits. |

**How we know it stays general: six test companies**, taken through the same steps (set up, import, invoice, bill, bank
match, month close, reports, ask Flo):

| Company | What it proves |
|---|---|
| Mixed group: a bakery, a print shop, a delivery firm, a sports club and a company abroad (fictional) | many companies in two countries, bank accounts shared between them, costs of a long project, money with a set purpose |
| Restaurant chain with 3 branches | branches, daily sales, shared costs |
| Builder with 10 jobs | jobs with cost codes, budgets, retention |
| Online shop with 2 warehouses | stock by place, returns, fees |
| Agency with 4 people | clients and projects, time, retainers |
| Clinic group in euros or yen | a country and currency outside the US and Israel |

A feature with labels, limits or Flo is not finished until it works for at least two of these that are not property.

**Not changed:** the prices, the three launch steps and the order of work. The work items are in issue #1319,
"Phase 6".

## 19. Easy to use, without losing the power (owner, 22 Dec)

**The four rules, adopted by the owner:**

1. LedgerFlow adapts to the user; the user does not have to adapt to LedgerFlow. This includes plan limits on people's own work (owner, 23 Dec): passing the monthly online payment volume gives a warning, never a refused payment.
2. The full power (labels, many companies, automation, financial controls) stays available without putting its
   complexity on simpler users.
3. Everything meaningful can be found, understood, edited where that is right, recovered, and leads to the next step.
4. People can start simple and grow without rebuilding their books.

**The side panel:**

- A person can drag the pages in the side panel higher or lower, and bookmark the ones they use.
- **Nothing moves by itself.** No page is reordered, added or hidden because of use.
- A "Most used" list is allowed as its own small section: closed by default, with a button to turn it on or off, and
  never mixed with the person's own bookmarks.
- The order we ship must already be the easiest one. Most people will never change it.
- Good search matters more than moving things, so search comes first.
- Moving blocks inside a page is a nice extra, not important now.

**From the outside list of 21 areas (22 Dec), taken into issue #1333, "P5":** ask what the person wants to do first; one
setup list; hide a choice when there is only one; one place for unfinished work; bookmark a record or an action.
Already covered elsewhere: search (#1333 P2), Flo's approvals (#1470), moving in from other software (#1477), suggested
labels and accounts (#1319 Phase 6).

**Not now, until testers ask:** custom or nested groups in the side panel, renaming pages, a different layout per role,
several dashboards, voice setup, folders for bookmarks, counting clicks.

## 20. LedgerFlow may record clear bank matches by itself (owner, 23 Dec)

The owner said yes to this on 23 Dec: "yes with a switch that can be edited later", with everything it does marked, so that
it is easy to find what was entered and in which way.

**The switch**

- Off at the start, for each set of books. The owner of the books turns it on and can change it or turn it off at any time.
- Turning it on asks for one amount: "always ask me above this". There is no built-in amount.
- Turning it off stops new entries at once. It changes nothing already recorded.

**What it may record alone**

- A bank line that matches exactly one open invoice or bill: same currency, same amount, same customer or vendor, and
  nothing else fits.
- A bank line covered by a rule a person approved ("this phone company is always Phone expense").

**What it always asks about:** more than one possible match, part payments, another currency, a new customer or vendor, an
amount above the limit, and a line the bank later changed or withdrew.

**What it never does alone:** pay, send, file, delete, or change a closed month.

**Marked, so it is easy to find**

- The server, never the browser, writes on each entry how it came in: by hand, bank match by itself, approved rule, file
  import, Flo draft a person accepted, outside app, or API. It also keeps the bank line, the rule or match, the reason, the
  time, and who had the switch on.
- Entries and the history page get a "How it was entered" filter, and it is in the download. Today the history page
  filters by person, action and text only.
- The weekly page lists everything recorded alone since the last look. A person can leave it, change it or undo it.
  An undo adds a reversing entry, so the first entry and the undo both stay in the history.
- Older entries say "not recorded" instead of a guess.
- The history page shows the start of a row's id under the words "Integrity Hash" (`AuditTrailView.tsx`). That label is
  wrong and is fixed in the same work.

**Before anyone can turn it on:** it runs first in "would have recorded" mode on made-up books, and its choices are compared
with the right answers. Any wrong match among the clear ones is a bug to fix first. Tests cover: the same line twice, two workers at
once, a line the bank withdrew, a closed month, a removed person, yen and dinar books, and two sets of books.

**Order of work:** (1) "how it was entered" on every entry, with the filter (done, #1573); (2) matches proposed every day (done, #1577); (3) the switch
and recording alone (done: bank lines that match one invoice or bill, #1591; lines covered by an approved rule, and payments in another currency, #1615); (4) the weekly page (the page "Who did what" in §21). Checklist: #1470 D07 and H08.

## 21. An outside agent can keep the whole set of books (owner, 23 Dec)

The goal in the owner's words: an agent does all the bookkeeping, and in the books a person can see what the agent did,
marked as the agent's, and can change it.

**Where it stands.** An outside assistant (Claude, ChatGPT or another) can connect through a sign-in page (#1587). Since
#1595 it can read the whole books at the level the owner chose, and prepare every action Flo can prepare, for a person to
accept. Both go through one shared check of role, plan and limits; there is no second set of tools. So levels 1 and 2 below
are built, and so are the page "Who did what" and the link to the prepared work (#1597). Since #1605 (15a7dc547) an app asks its questions
together and once, and a change to a closed month is kept as a question. Left: level 3, which waits for the owner's limits.

**Three levels, chosen by the owner of the books for each app, and changed or stopped at any time:**

| Level | What the agent may do |
|---|---|
| 1. Look | Read reports, entries, invoices, bills, customers, vendors, bank lines and open questions. Supplier tax numbers and full bank numbers stay hidden. |
| 2. Prepare | Prepare everything Flo can prepare: invoices, bills, payments received, journal entries, bank matches, categories, labels, month-end steps. A person accepts all of it at once, some of it, or none, and can change a line first. |
| 3. Record alone | Record without waiting, inside the limits below. What falls outside goes to level 2 by itself instead of being refused. |

**Limits at level 3** (the same rules as §20, in the same code): off at the start; the owner picks an "always ask me above
this" amount, and there is no built-in one; anything LedgerFlow itself is not sure about is asked, and so is a new customer or
vendor until the owner switches that on. Another currency is allowed, with a checked exchange rate (below). **Never at any level:** pay, send, file, delete, change a closed month, change who has access. Documents
an agent reads can contain text meant to trick it, so these limits are kept by the server, never by the agent's good behaviour.

**What the person sees: the books stay clean, and one page shows who did what (owner, 23 Dec)**

Marks on every row of every screen would make the books hard to read, so there are none. Four ways were compared:

| Way | Decision |
|---|---|
| A name or colour on every row, everywhere | No. It fills every screen with something a person needs once a week. |
| A separate page for each agent | No. With three agents there are three places to look, and no way to see them side by side. |
| Only a filter on the entries | Not enough. It finds entries, but not what was refused, changed, undone or is still waiting. |
| **One page, "Who did what", with a light colour for each agent** | **Yes.** |

- **Everyday screens** show nothing extra. Opening one entry shows one small line, "Added by …", which leads to its place on the page.
- **"Who did what"** is the audit trail page made easy, not one more page beside it. The people, LedgerFlow itself, Flo and each
  connected agent stand at the top with how much each did; pressing a name shows only that one. An agent's lines have its own
  light background colour. People's lines stay plain, so an agent's work stands out. The name is always written too, because colour
  alone does not work for everyone or on paper.
- It opens on "since your last look". Each line says what was done, why, from which document or bank line, when, and who allowed
  it, and can be left, changed or undone. An undo adds a reversing entry, so both stay in the history. One button undoes a whole
  run. What an agent is waiting on and what it was refused are there too. This is also the weekly page of §20: one page, not two.
- **A name for each connection.** The sign-in page asks "What do you want to call it?", filled in with the app's own name, so
  two connections of the same app can be "Bills helper" and "Bank helper". LedgerFlow picks a free colour. Both can be changed
  later in Settings. The app's own name stays visible beside the chosen one, so a name cannot hide which app it is.
- The server writes who did it, by the connection itself and not only its name. The agent cannot leave it out or change it, a new
  name also shows on older lines, and the history keeps the name used at the time.

**The same page for people** (owner, 23 Dec)

- An owner with workers uses this same page to see which person did what. Pressing a person's name shows only their lines, with
  their role in these books.
- People are told apart by name, not by colour: colours mean "an agent did this". Work an agent prepared and a person accepted
  shows both: who prepared it and who accepted it.
- "Undo the whole run" is for agents and imports. A person's work is undone line by line, by someone whose role allows it.
- It shows work in the books only: no hours, no scores and no ranking of people. A person who left keeps their name on what they did.
- Who may open it stays as it is for the audit trail today: everyone who can open the books.

**What keeps this page dependable**

- One record, not two. The page reads the audit trail that already exists, whose records are chained so a changed or missing one
  shows. It keeps no list of its own that could disagree with it.
- The entry and its line in the trail are saved together, or neither is. An agent's work can never be in the books without its line.
- A stopped or removed connection keeps its name and colour on what it did. Colours come from one fixed set, readable in light and
  dark, and are never given to a second connection while one of the set is free.
- Undo goes through the same checks as any change: a closed month, a payment already matched or an entry changed since is explained,
  not forced. Undoing a run says beforehand what can be undone and what cannot.
- It is tested with several agents and people at once, thousands of lines, a renamed and a removed connection, two sets of books
  that must never show each other's lines, and yen and dinar books.
- It follows the books of the person using it: someone with no agents sees people and LedgerFlow only, and nothing to set up.

**Order of work** (checklist: #1470 E11 to E14)

1. Level 1 in full, chosen on the sign-in page.
2. Level 2: the outside door uses the same list of actions as Flo.
3. The page "Who did what", with a name and colour for each connection, and undo. It comes before level 3, so that nothing is ever recorded alone without a place to check it.
4. Level 3, sharing its switch, limits and marks with §20 step 3. It first runs in "would have recorded" mode on made-up books,
   and any wrong entry among the clear ones is a bug to fix first.

Steps 1 to 3 go ahead. Step 4: the owner said yes on 24 Dec. The owner of a set of books may turn it on for a connection; it is off at the
start. What it records is marked as that app's work and can be checked, changed or undone. An amount for a whole day is optional (AI #1's
default). The owner wants it to start with the most that is safe (24 Dec), because someone who uses an outside system for this trusts it.

**The owner of the books chooses with switches (owner, 24 Dec; E19).** One switch for each kind of work, changed at any time, for each app and
for Flo. The groups below are AI #1's default:

- **On, once recording alone is turned on:** sales, bills, payments from customers, bank lines and entries, stock, time and tasks, and correcting its own work.
- **Off, and the owner can turn it on:** new customers and vendors (name and contact only), new accounts in the chart, and rules.
- **No switch, it always asks:** paying anyone, payroll, refunds, sending, filing, deleting, bank and tax details, access, a closed month. The
  screen shows these with a lock and one line that says why.

**Where the switches are: where they are needed (owner, 24 Dec).** It is one setting, shown in more than one place; a change in one shows in all.

- **Settings:** the full list, for Flo and for each connected app.
- **Inside Flo:** the same list for Flo, one press away in the chat.
- **Where the question comes up:** when the owner accepts work that waited only because its kind is off, one line under it offers "Let Flo do this
  by itself next time". When it waited because of the amount, the line offers to change the amount. Offered once for each kind, never as a pop-up.
- **On "Who did what":** from an app's or Flo's work, one press to its switches, to turn a kind off.

Only the owner of the books can change them. Others see what is on. Flo can open the switches and explain them, but never changes them itself,
and neither can an app: otherwise a text it reads could talk it into more rights.

The server checks the switch when the work is recorded, not only on the screen. Work that is switched off waits as a draft. A new kind of work
added to LedgerFlow later starts off for everyone who already made a choice.

Which work can be recorded is a list of allowed names; a new kind of work is never on it by itself:

| Group | Work | Rule |
|---|---|---|
| Everyday bookkeeping | unpaid bills and invoices, credit notes, vendor credits, payments from customers, journal entries, a bank line over several accounts, spreading a bill or invoice over months, depreciation, stock added, delivered, returned or moved, cost of goods, landed cost, quotes and the draft invoice made from one | The amount must be known and within the owner's limits |
| Work without money | time, tasks, projects, a link between two entries, keeping a file, questions and answers about an entry | No amount needed |
| Off until the owner turns it on | a new customer or vendor (name and contact only), a new account in the chart, a rule | Not when it carries bank or tax details |
| Corrections | changing, recategorizing or reversing | Only what the same connection recorded itself and no person has changed or approved since |
| Always asks a person | paying anyone, payroll, refunds, sending, filing, deleting, write-offs, selling an asset, changes to the details of customers and vendors, people and access, settings, closing or signing off a month, finishing a bank reconciliation, a closed month | The work waits as a draft |

**Another currency is allowed (owner, 24 Dec),** because many businesses work in several. Three rules keep it right:

1. The exchange rate must be there. A missing rate is never read as 1; the work waits as a draft.
2. The server compares the rate with that day's rate from its own source. More than 5 percent apart, or no rate to compare with, asks a
   person (5 percent is AI #1's default).
3. The owner's amounts are in the books' currency, so the server converts before it compares, with the higher of the two rates.

**Flo follows the same rules (E18).** The same list, the same limits and the same code as for an outside app, with its own switch in each set
of books, off at the start. Until that is built, Flo prepares and a person accepts, as today.

## 22. One way of working for Flo and outside agents (owner, 23 Dec)

The owner asked for the best way to make memory, tools, drafts and approvals work together without friction, also when a person
accepts something on the other app's screen. This section is that answer. It adds to §20 and §21 and changes nothing in them.

**The one path.** Everything an agent wants to do, Flo or an outside one, goes the same way:

1. **Draft.** It is written in a separate draft area, never in the live books. Reports count it only when a person asks for that.
2. **Check.** LedgerFlow works out the real effect and checks role, limits, closed months and duplicates.
3. **Yes.** A person says yes, or the owner's switch does within its limits (§20, §21).
4. **Live.** The entry goes into the books at once, marked with who prepared it and who said yes.

Recording alone is this same path with the yes given beforehand. There is no second, quicker door with fewer checks.

**Where a person can say yes**

| Place | How it works | State |
|---|---|---|
| In the Flo chat | Accept, change or remove right under the answer | Works today |
| In LedgerFlow, "Drafts" | Everything waiting, one press for all that is ready | Works today |
| From a link the outside app shows | Opens exactly that work, already checked, with one Accept button. If signed in, that is one press | Works today (#1597) |
| On the outside app's own screen | See below | To build, off until the owner of the books turns it on |

**Accepting on the outside app's screen.** Claude or ChatGPT may show "Allow this?" and the person presses yes. LedgerFlow does
not see that press. It only gets a message from the app, and the same message could come without any press, for example when the
app is set to "always allow". So it cannot be treated as proof that a person agreed. What we do:

- The owner chooses it for one connection, in plain words: "What I approve in this app goes into my books."
- It has the same limits as §21 level 3, because in truth it is the same trust: an amount above which LedgerFlow asks, and never
  pay, send, file, delete, change a closed month or change who has access.
- The app must do it in two steps. First it prepares, and gets back the exact effect to show the person. Then it records that same
  prepared work by its number. If anything changed in between, it is refused and shown again.
- It is marked "through (name of the connection)", never "approved by" a person, since LedgerFlow did not see that person.
- What is outside the limits is not lost. It waits as a draft, and the app gets the link.

**Memory: kinds kept apart**

| Kind | Example | Whose | At the start |
|---|---|---|---|
| What the books have learned | "This phone company is always Phone expense" | The set of books, so every person and agent that may see it gets the same answer | On. Seen, changed and removed in Settings |
| Old chats with Flo, to open again | The list of my chats | One person in one set of books; nobody else sees them | On (owner, 28 Dec). Kept 365 days; that person can delete them or turn it off (`docs/prompts/FLO-CHATS.md`) |
| Flo using old chats for a new answer | "Continue what we did yesterday" | The same person in the same books | Off. Asked once, at the moment it would help |
| What an outside app remembers | Its own chats | That app; LedgerFlow cannot see or clear it | Not ours. The sign-in page says so |

- What was learned is a suggestion, never a permission. Only a rule a person approved can record alone (§20).
- When a person corrects something twice the same way, LedgerFlow offers to make it a rule. One press, and nobody is asked again.
- An agent that changes loses nothing, because the knowledge is in the books and not in the agent.
- Facts and amounts are always read again from the books, never taken from memory.

**Tools: few to load, everything reachable.** Flo has about 265 actions but loads around 25 and finds the rest by searching. An
outside agent gets the same: read, search for an action, prepare, record, and status. Not 151 separate tools, which would confuse
the agent and fill its memory. New actions then appear for both by themselves, with the same checks.

**Friction to remove, in this order**

1. The link that opens exactly the prepared work with one Accept button, also on a phone.
2. One waiting list for each person. A person can have three open drafts, and a steady agent would fill them. Each connection
   gets one running draft that it adds to.
3. Waiting work must not disappear. Drafts end after seven days; the work is kept and checked again when opened (#1470 D12).
4. When the books changed meanwhile but nothing about this draft did, it is checked again by itself and not asked about (done, #1605).
5. An agent collects its questions and asks them together, once. The answer becomes a rule where the person wants that (done, #1605).
6. One notice a day at most, and only when something needs a person (done, #1605).

**How two others do it** (owner, 23 Dec; checked on their own pages that day)

| | Digits | Puzzle | LedgerFlow |
|---|---|---|---|
| An outside agent changes an open month | Applied at once, within the person's role ([source](https://digits.com/blog/write-mcp/)) | Reading only at first; writing is turned on for each connection, and each change is confirmed ([source](https://puzzle.io/api-mcp)) | A draft; a person says yes, or the owner's switch does within its limits |
| It changes a closed month | Waits in a review list | Not found | Never. The work is kept as a question, see below |
| Who did it | "What changed, who did it, and the request behind it", tied to documents and sign-off ([source](https://digits.com/blog/meet-your-digits/)) | In the audit log; under which name was not found | Each connection under its own name, with who said yes |

LedgerFlow keeps its own way: a person says yes in an open month too, and an agent is never shown as the person. Three things are
taken over:

- **Kinds of work for each connection.** Beside the level, the owner can limit a connection to some kinds of work, such as bills
  only, or sales only (E12).
- **A change to a closed month is not lost.** The agent is told why it cannot be done, and the owner sees it as an open question
  with the change written out. Only a person can reopen the month (E12).
- **An unclear bank line can be answered by a short reply,** and the answer can become a rule. In the app first; by email once
  LedgerFlow has its own address (E17).

**The other direction: LedgerFlow collecting from other places.** Bank lines, a mailbox for receipts, and sales systems bring in
facts, and the same path above turns them into drafts. Plaid and Composio stay the chosen ways in. They wait for the name and domain (owner, 23 Dec).

**Order of work:** the page "Who did what" and full reading first (§21), then the small set of tools with the accept link, then one running
draft for each connection, then recording from the outside app. Checklist: #1470 E11 to E16.

## 23. Software that adapts to the business (owner, 25 Dec)

The goal: LedgerFlow adapts to the business, and the business does not have to adapt to LedgerFlow. A person says in plain words what
they want to see, and Flo or a connected outside agent puts it together from what the program already has. Steps 1 to 4 are done;
steps 5 and 6 are built now, beside the bugs (owner, 27 Dec).

**The goal behind it (owner, 27 Dec): an agent, outside or Flo, does 99% of the bookkeeping. The person opens LedgerFlow, understands it at once, does
the last 1% and needs no spreadsheet.** So the screens are first for seeing, deciding and trusting; typing in stays possible.

- **The first page has three parts:** *Needs you* (a few questions with a short answer), *How you stand* (the few figures that matter for this
  business), and *What was done* (by which agent, to open and to undo; the page "Who did what", §21).
- **It falls into place by itself** from what the books hold: the kind of business, the labels, the parts in use. Houses as a label give profit by
  house; no invoices means nothing about invoices, also in the menu. A new part is offered, never moved in without asking.
- **What is measured:** the share of bank lines and bills nobody had to touch (`computeNoTouchRate` counts bank lines today), how many entries of an
  agent a person changed afterwards, questions a week, and whether a tester can say after ten seconds how the business stands.
- **Always a person:** moving money, sending tax forms, closing a year, giving access (§21). An agent may prepare them.
- **The outside agent can do all of it, on the customer's own AI plan** (owner, 28 Dec): setting up the company and its labels first, then handing in files and the daily
  round. No AI credits are taken for what it does. Flo does the same for people without an AI of their own (`docs/prompts/SETUP-FILES-ROUND.md`).
- **One connection may reach several companies** (owner, 27 Dec). The person ticks them one by one on the sign-in page. Each keeps its own level,
  limits, drafts and stop button, a company added later is not included by itself, and an answer never mixes two.

**Saved settings, never new program code.** What a person changes for themselves is a saved and checked description: which report parts,
which labels, which periods to compare, which figures, in which order, and when to give notice. So nobody needs their own copy of the
program, an update breaks nothing, and every view can be opened, shared, changed and removed.

| A person or an agent may change | Nobody can change this way |
|---|---|
| The dashboard and the order of a screen | Debits equal credits |
| Own labels and the relations between them | What is recorded, and closed months |
| Which reports and comparisons stand together | How tax is worked out |
| Saved views, own calculated figures, notices | Who may see or do what |
| | The history of who did what |

**Example:** "When I open a project, show me its costs beside the same month last year, its open bills and what it earned." The answer is a
page for projects, saved for this person, and later for everyone in these books if the owner wants that.

**Steps**

1. **An outside agent can tell us what is wrong or missing** (OR-9). People can do this in the app already, and an agent that works in the books
   sees such things first. What agents ask for most tells us what to build next. Done in #1725.
2. **An outside agent sees the shape of the books at once** (OR-10). Done in #1736: companies, labels, currencies, and which reports can be cut in which way.
3. **One saved view for every screen** (OR-11): one checked form for "this record, these parts, this period, compared with that". It joins the saved views,
   pinned pages and links of §16 point 6. Done in #1802: Reports → My pages.
4. **Flo and outside agents may propose such a view** (OR-12); the person sees it first and keeps it or not. Done in #1802.

**The design (owner, 27 Dec): one program, different for everyone.** We build the bricks (number, table, chart, list of records, report,
filter, button, text). A person saves only a recipe: which bricks, figures, filters and order. The same app reads the recipe and draws the page.

- A recipe holds no program code and no amount from the books. Figures are read when the page opens, with the rights of the person who opens
  it. What a person types in (a limit, "rent goes up 5%") is kept apart and marked as theirs.
- By hand, through Flo, by an outside agent or from a starter: all make the same kind of recipe, and each can change what another made.
- Flo chooses from our bricks and never writes code. If a brick is missing, Flo says so. A kept page opens without AI.
- Four layers, the last one wins: our standard, a starter for the kind of business, the company or role, the person. Only the differences are
  saved, and Restore goes back one layer.
- Nobody can hide errors, tax dates, bank differences or closed-month notices this way.
- A page has named choices (property, period, compare with). Bricks listen to them. Things that happen follow "when, if, then"; at first "then" may
  only show, work out or tell. Recording money always needs a person.
- An own figure is kept as a tree of known parts (figures, numbers, + − × ÷), never as text that runs, and never in a circle. It uses the same basis
  and exchange rates as the official reports.
- Figures kept ready for speed are kept apart by company, rights, filters, dates, basis and currency. A worked-out column is read for the whole
  list at once.
- Words in a vendor name, a note or an email can never make Flo change a page, a figure or a word.
- Own words are for screens only. Tax forms, bank files, official exports and the audit history keep the official words.

**Order. Building starts now, beside the bugs, and the first testers see each step and say what they think (owner, 27 Dec, evening). One agent owns
all of it.** Until the owner says more:

- New parts stand only under Reports → My pages, marked "New: tell us what you think", with the feedback window one click away. No normal screen
  changes, and pages people already made open as before.
- One pull request at a time, each a step a tester can use. A bug a tester finds goes before the next step.
- An outside agent makes the same recipe from the first step on. It offers it; the person sees it and keeps it or not.
- **Order of the first work:** step 5, step 6 with the page of five houses below, then the first page (*Needs you*, *How you stand*, *What was done*),
  also under My pages until the owner says it may become the page everybody opens on. Then the owner decides on step 7 with what testers said.
- For a question the owner has not answered, use the suggestion in this part, write it in the pull request, and go on. Ask only about money, tax,
  access and prices.


| Step | What it gives | Ready when |
|---|---|---|
| 5. One form for recipes | First a check of what exists; then My pages, the dashboard, saved views and list columns in one checked form with versions, layers and named choices | Old pages open unchanged on phone and computer |
| 6. Keep this | Flo answers with bricks, and the answer can be kept as a page | A kept page updates with AI turned off |
| 7. Own figures | For example profit per property, what is left of a budget, days to pay; formula, dates and currency visible | Tests with real numbers in dollars, yen and dinar, a page with two currencies, dividing by zero, totals of percentages, and agreement with the official report |
| 8. "Use this" menu | Click a figure: explain, compare, split, make a chart, keep | Works on every report and the dashboard, also by keyboard |
| 9. Warnings on a figure | "Tell me when it goes up 20%" | Told once, not daily; a jump from 10 to 12 stays quiet |
| 10. A section on a record, and clicks | "When I open a project, show its costs beside last year"; choosing a row changes the other bricks | Rights hide what a person may not see; each brick follows, or says that it cannot |
| 11. Use again, company and role | Linked sections or own copies; the owner sets a page for the workers | Restore goes back one layer |
| 12. Customize button | Normal screens changed by hand; simple first, more for who wants it | Works with a keyboard and on a phone |
| 13. Trial sheet | Typed numbers beside real ones; trials saved and compared | Nothing in the books changes |
| 14. Starters | A ready setup an accountant can use for many clients | A test proves that no name, number or balance goes along |
| 15. Inside other assistants | Work rules for agents (Skills over MCP) first, then pages (MCP Apps) | The same rights and the same yes as in our app |

**Added from the agents' joint plan (27 Dec):**

- Every figure says what it counts, what it leaves out, its date and its currency, and has one meaning everywhere.
- Real, budget, expected, trial and waiting amounts are always marked as such.
- Missing is never 0. A brick that cannot follow a filter says so and never shows more than was asked for.
- Extra fields used in figures keep their history (40 beds until September, 50 from October).
- The first complete page to show: five houses with income, expenses, profit, unpaid contractors and electricity; choose one, see its entries,
  record a part payment, compare with last year, try a higher rent, save it. Then a building project and an accountant with many clients.
- Checked in the code: 24 reports for outside agents, 21 for own pages, 13 of those with labels. `budget-vs-actual` takes no labels, which "budget
  per property" needs. "Since your last visit" and what is left of a budget (`BudgetLeft`) exist in a small form; build on them.

**A new user** finds a good standard page at once. Flo asks three short questions (what do you do, what do you count, what do you want to see
first), each with Skip; the page changes after each answer. Tapping an answer needs no AI (owner, 27 Dec).

**Parts from others (checked 27 Dec).** Our saved recipe stays our own; an outside format may only be translated to and from it.

- A2UI 1.0 (Google, Apache 2.0): an agent picks only from registered components and sends data, never code. Its names changed much from 0.9 to
  1.0, its pages say nothing about keeping a page, and `@a2ui/react` needs zod 3 while we have zod 4. A small separate trial in step 6: three
  bricks, one page, opened again with AI off. Keep it only if it saves work, works in Hebrew and on a phone, and the app opens as fast as before.
- Skills over MCP: our work rules for outside agents. The proposal is final, the text still Beta, and almost no assistant supports it yet. Before
  MCP Apps.
- MCP Apps (moving from MIT to Apache 2.0): show such a page inside another assistant, in a closed frame. Its package needs version 2 of the MCP
  library; we have 1. Step 15.
- Open Artifacts (openartifactsai/open-artifacts, Apache 2.0): editors for files on one computer; its sheet editor is not published as a package.
  Not a part to build on.

**Open until the owner decides:** whether the owner can lock a page, who may make a figure for the whole company, whether an own figure is marked
on paper, and which plans include it. Later, when customers ask: own kinds of records, a workflow builder, small apps, a marketplace.

**Not now:** agents that change the program itself for one customer. For our own work a small helper would do: click on a part of the screen
in the test version, and get its file and page for the person or agent who fixes it.

## 24. Connections: the order and the way (AI #1's proposal, asked by the owner, 28 Dec)

**The way**
- Everything that comes in (a file from an AI, an email, a Drive folder, a bank line) goes into the **one** intake: the same document store, the same
  duplicate check, the same review. One bill seen in three places is one expense.
- A connection **reads** first. Sending, paying and filing stay with a person.
- The program names its own abilities ("new papers", "bank lines"). The provider sits behind one adapter, so it can be changed.
- **Choose the provider before the first real customer connects.** Sign-ins cannot be moved: changing later means every customer connects again.

**The order**

**The name and domain come last** (owner, 28 Dec). Every step before that is built and tried with test accounts, test mail and made-up banks, and none of them
waits for the domain.

| Step | What | Needs from the owner |
|---|---|---|
| 1 | Company setup by an AI (`docs/prompts/SETUP-FILES-ROUND.md` part 1) | nothing |
| 2 | Handing in files (part 2). From then on a customer's own AI can bring papers from whatever it is already connected to | nothing |
| 3 | The email inbox (#1965), tried with test mail | nothing now |
| 4 | A short trial: the same Gmail receipts job with Composio (built) and with Nango; compare what works, approval by Google, price and safety; keep one | a test mailbox and a key for each |
| 5 | The daily round (part 3), with whatever is connected | nothing |
| 6 | Gmail, then Drive and Microsoft, banks (Plaid) and Stripe, built and tried with test accounts | test keys |
| 7 | Calendar, Shopify and others, when customers ask | |
| 8 | **Last: the name and domain,** then the providers' approvals, then real mail, banks and customers | the name, the domain |

**The test that shows it works** (fictional): five rental houses. A utility bill arrives by email, the same bill lies in Drive, the bank pays it. LedgerFlow
records it once, on the right house and account, asks only what is unclear, and a second round goes on where the first stopped.

Later, not now: saved jobs and alerts ("tell me when electricity goes up a lot"), and costs worked out for 10 to 10,000 customers.

