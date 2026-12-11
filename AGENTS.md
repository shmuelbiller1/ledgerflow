# Project Architecture and Modification Guide

## You were told "You are agent #N" — do this

1. **Find your row** in the table in [`CURRENT_WORK.md`](CURRENT_WORK.md) §1. It gives your lane, your branch
   prefix and your active queue file. The authoritative ordered queue is `docs/coordination/AI-<N>.md`
   (index: [`docs/COORDINATION.md`](docs/COORDINATION.md); AI #1's is [`docs/TRACKER.md`](docs/TRACKER.md)).
   An explicit owner-assigned GitHub issue is your active assignment for its stated scope, even if not yet in the queue. Record it and coordinate overlaps. If neither an active row nor an explicit assignment exists, ask AI #1; do not pick from a historical queue.
2. **Check your own open PRs** (any PR titled or branched with your number). Fix what was sent back; never redo work already in a PR.
3. **Keep your queue true:** tick `[x]` only when the item's acceptance criteria have verified evidence, with the PR or commit. Mark candidate or incomplete work `[~]` and name its gaps.
4. **Work through your queue, top to bottom, on one branch and one PR for the session** (one commit per task;
   money, database and security changes in their own PR), from the latest `main`, into `shmuelbiller1/ledgerflow`
   `main`. Before pushing, run the fast checks only (type check, ESLint and tests for what you changed); GitHub CI
   runs the full suite. **Open the PR as a draft** and mark it ready for review only when the batch is done: a draft
   runs the quick CI tier, ready runs the full tier (owner, 9 Dec; [`docs/CI_STRATEGY.md`](docs/CI_STRATEGY.md)
   "Draft tier"). Do not stop after one task; do not take items from another AI's queue.
5. **After each task,** write a message as a new file in `docs/coordination/messages/` (`YYYY-MM-DD-ai<N>-topic.md`), following [`docs/coordination/messages/README.md`](docs/coordination/messages/README.md).
   When fewer than two items are left, say so in that message file; AI #1 refills the queue.

Never: merge your own PR (AI #1 merges); skip, disable or quarantine a test; weaken a test, an authorization
check, a financial safeguard or an architectural boundary to finish a task.


### Owner-approved performance-size policy (10 Dec 2026, PR #1336)

The owner explicitly requested a separate performance-policy change after #1334 was blocked by 3.9 KiB of total lazy-loaded JavaScript. This is not permission to loosen a failing test in a feature PR. The only size-policy changes approved here are those in [docs/perf.md](docs/perf.md): strict 360 KiB startup static closure, 300 KiB largest JavaScript chunk, 60 KiB total CSS; advisory 4096 KiB total JavaScript and review warnings for growth of at least 200 KiB against an available exact-base build; strict internal artifact ceilings of 5,000,000 B standalone source, 10,000,000 B minified API and 30 MiB filtered deployment context. Preserve the artifact-existence, forbidden-import, dependency-isolation, package, offline, security, accounting, and latency gates. All other no-weakening rules remain in force. Further changes to these thresholds or enforcement require explicit owner approval and independent review in a dedicated policy PR.

### You own your whole task (owner, 9 Dec 2026)

This replaces the old rule that money, posting, tax maths, statements and `src/server/` belong to AI #1 and that
other agents only report problems there. Older lines that say so (in COORDINATION queues, audit notes) are history.

Each agent builds **all** of its task: screen, server, database, API, accounting, security and tests. Do not leave a
task half-built because part of it used to be AI #1's. The goal is complete, independently checked workflows, not
features that wait for another agent to finish them.

1. **Understand the whole workflow first:** the screen, the route, the service, the posting or tax code, the tables,
   and what reads the result (reports, exports, Flo).
2. **Build across every layer it needs, using the shared systems** (the posting service, `executeCommand`, the
   collection API, `formatCurrency`/`<Money>`, the report functions). Never a second, parallel version of one.
3. **Check what you affect before you change it.** Run `node scripts/code-atlas.mjs generate --revision HEAD --index /tmp/atlas.jsonl`
   (about a minute), then `node scripts/code-atlas.mjs impact <file> --index /tmp/atlas.jsonl` for each file you
   change: it lists the screens, routes, database operations and tests that depend on it. Check the open PRs for
   the same files, and say in your PR which other agent's work overlaps.
4. **Mark what needs a deeper independent audit.** A PR that changes money, posting, tax, stock, authorization,
   tenant isolation or the database has a section **"Needs independent audit"** in its description listing: the
   files and functions; the financial rules that must still hold (debits equal credits, amounts in minor units of
   a stated currency, `isPostable`, closed periods); the security boundaries (who may call it, which workspace);
   and the database contracts (tables, columns, RLS, migrations).
5. **Test what you build:** worked-figure tests for every money change (figures worked out by hand, in two
   currencies, one of them JPY or KWD); real-database tests (`LF_TEST_DATABASE_URL`) for anything saved or
   isolated by workspace; negative security tests (the wrong role, the wrong workspace, no sign-in) for every
   new or changed route.
6. **Finish the whole task before asking for review.** "Built and my tests pass" is not "independently verified":
   do not write it that way in the PR.
7. **Keep going while you wait for review.** Take the next task in your queue. If it needs code from your
   unmerged PR, branch from that PR and say "builds on #NNN"; if it would conflict with it or be unsafe
   on top of it, take a different task.
8. **Group related changes into one batch** so CI runs fewer times (one branch and one PR per session; money,
   database and security changes still in their own PR).
9. **Fix every valid review finding yourself**, and answer the ones that are not valid with the reason.

### Cross-system correctness: evidence before completion

Applies to every agent, including the lead, and explicitly assigned GitHub issues as well as queue tasks. Do not optimize for completed task counts, green tests or closed review threads instead of correct customer outcomes.

**Before editing — trace the contract, not just the file.**
1. Reproduce the reported problem at a pinned revision, or record what evidence establishes it and what cannot be reproduced. Use the Code Atlas impact results as a starting point, then inspect actual callers, schemas, alternate entry points, jobs, exports, sandbox/live paths, UI and stored data.
2. Identify the authoritative owner of each affected value or operation (file/function/table) and trace producer → transport/validation → calculation or transaction → consumers. Search for existing helpers and policy owners before writing a new one. Extend the existing owner; never introduce a parallel date, money, quota, permission, report, status or write system to fix a test. A necessary architectural replacement needs a coordinated migration and retirement plan, not two permanent authorities.
3. Record invariants, paths that might disagree and how to test the disagreement. Do not invent quota units, billing rules, access scope, tax treatment, retention or currency defaults. An unknown material policy blocks that part pending the owner's decision; continue independent tasks instead of guessing.

**While implementing — one authoritative answer across relevant paths.**
- Every supplied financial filter (labels/dimensions, dates, basis, currency, posting status, workspace, sandbox/live) must be applied correctly or explicitly refused. Never silently drop, broaden or reinterpret a filter. Disclose actual scope, completeness, opening-balance and partial-data limitations. Reports, explanations, exports and Flo must agree for the same supported request.
- Distinguish identity, roles, paid subscriptions, grants and operational restrictions. Use one effective policy for enforcement, billing, display and audit. Stale mirrors cannot override authoritative revocation or expiry. Browser caches must not block permitted actions based on incomplete data.
- A count/check before a transaction is not an atomic guarantee. Enforce metered and financial invariants at the commit boundary across all admitted paths, including batches and sandbox acceptance. Use stable operation identity and durable authoritative usage/lineage, not editable metadata as immutable history.
- Preserve operation identity and relevant payload across ambiguous responses, retries and applicable reload/reopen paths. Distinguish committed, refused, partial and unknown outcomes. Retries must not repeat committed actions or overwrite newer operator decisions. Disclose failed secondary operations and provide a recovery path.
- Examine pre-deployment records, expiry/revocation, month/year rollover, leap dates, legacy currency fields, migrations and cache invalidation where affected. Reuse central calendar/currency helpers; test independently derived expected values.

**Recurring audit patterns — mandatory checks when the contract is affected.**
- Protect derived state and lifecycle transitions at every write door, not just the intended command. Trace generic record saves, partial/bulk edits, imports, API keys, background jobs, sandbox acceptance and database triggers. Clients must not manufacture paid/approved/reconciled/posted state, alter protected source metadata, or change the policy that constrains their own actions. Check database JSON types against application semantics.
- Treat external effects (payments, email, webhooks, provider requests) and database commits as separate failure domains. Use durable intent/identity, explicit recovery and truthful status; test external success with lost acknowledgement, local commit with external refusal, and replay after cancellation/reversal.
- Preserve data through lifecycle changes (void/reversal, deletion, archive, import/export, ownership transfer and migrations); check downstream references, balances and historical reports. When changing shared function signatures or defaults, inspect every caller, including optional positional arguments.
- Test unavailable, expired and future reference data, decimal separators and currency precision at input/output boundaries. Refusing an unsupported rate or tax threshold must not crash unrelated screens; do not turn missing data into a guessed number or false verification.
- When a bug recurs, trace the original audit ID and claimed fix, inspect the actual merged diff and alternate paths, add a regression that fails on the broken version, and search for the same invariant violation in sibling paths. Do not mark a finding fixed by a commit that does not change the failing path or by an unrelated green suite.

**Before marking done — demonstrate the contract.**
- Add targeted regression evidence through the real affected boundary. Use deliberately different figures in separate properties/projects/workspaces/periods so ignored filters cannot pass accidentally. Assert exact independent expected results and refusals, not just HTTP 200, component visibility, mock query shape or a method call.
- Exercise relevant alternate paths and negative cases: wrong scope/role, concurrent final-slot writes, retries/lost responses, stale or incomplete client state, expired/overlapping grants, legacy rows and failed secondary writes. Test persisted results, usage and audit records with real PostgreSQL for persistence, concurrency and tenant boundaries. Reuse targeted harnesses; skipped or mock-only tests are not real-boundary verification.
- Reproduce the original regression (prefer red-before/green-after where feasible). Record tests actually executed, results, omissions and revision/environment. Keep fast local checks and full GitHub CI; do not run unrelated heavy suites locally.
- Before ready-for-review, inspect the current diff as a skeptical consumer and recheck review findings. If an affected path is unverified or a required policy decision is missing, keep the item partial and identify the blocker. Continue independent work.

**Evidence in every functional PR:** include a compact "Contract and verification" section with one row per changed contract:
`Task | authoritative owner | affected producers/consumers | invariant and negative case | test/evidence and status`.
List actual commands/results and unresolved gaps. Say why a boundary is not applicable where appropriate. Docs-only changes do not require financial tests. This is an evidence requirement, not a request for a new registry or duplicate checklist.

**Independent review:** green CI is necessary, never sufficient. An independent qualified reviewer checks the actual current revision and contract evidence for sensitive changes, including financial reporting, entitlement/billing, quota and retry correctness. A resolved thread or author's reply alone does not establish correctness; recheck material fixes and dependent PR integration. Do not close an original audit item merely because a helper exists or a candidate PR is open.

**AI #1 still** sets the architecture, coordinates the agents, reviews independently, merges, applies migrations
to the live database after the merge, keeps releases sound and settles conflicts between agents. An independent
audit can also be done by another qualified agent that did not write the change; a PR marked "Needs independent
audit" is merged only after one.

> **Working from the fork `Chaim-Richard/ledgerflow` (AI #6, #7, #8)?** Branch from `upstream/main` (shmuelbiller1), push to the fork, and open the PR into `shmuelbiller1/ledgerflow` `main` with maintainer edits allowed — steps in [`CURRENT_WORK.md`](CURRENT_WORK.md) "Start of every session", step 0.
>
> **Every AI, start here:** read [`CURRENT_WORK.md`](CURRENT_WORK.md) — your next tasks, your open PRs, the rules —
> then the rules in "NOW" in [`docs/COORDINATION.md`](docs/COORDINATION.md) and your queue in `docs/coordination/AI-<N>.md`.
> The plan is [`docs/PLAN.md`](docs/PLAN.md) §15–§16; the finish line is [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md)
> (14 workflows, each connected / verified with worked figures / browser-tested). Screens follow
> [`docs/UI_GUIDE.md`](docs/UI_GUIDE.md). The lead's loop: [`docs/LEAD_RUNBOOK.md`](docs/LEAD_RUNBOOK.md).
> **First, every session:** check your own open PRs (same AI number = same work): fix any that were sent back, never redo a task that is in an open PR, and build on it if your next task needs it — rules in COORDINATION "NOW".
> **You own your whole task, every layer of it** (money, posting, tax, `src/server/` and the database included):
> rules in "You own your whole task" above. AI #1 reviews, merges and applies migrations.
> **New independent audit assignment (owner, 18 Oct):** [Function-by-function audit mission](docs/INDEPENDENT_AUDIT_AGENT.md) and [first-tester release gates](docs/FIRST_TESTERS_GATE.md). A dedicated audit agent should review each micro-helper, caller, workflow and strategy, track inspected coverage at a pinned revision, and publish independent evidence. This is review scope only: no financial or server changes without the established lead, and no claim that automated indexing is a correctness audit.

## 1. System Overview
This project is an advanced Enterprise Resource Planning (ERP) and Financial Ledger system built with React, Vite, and Tailwind CSS. It uses client-side state management (Zustand) and features a dynamic registry architecture for views, algorithms, and analytical lenses.

## 2. The Tool Ecosystem & Data Flow
To ensure complexity does not grow over time, all "tools" are separated into three strict layers. You can view a live visualization of this by clicking **Architecture Map** in the app sidebar.

### Layer 1: Durable data and browser context
- Durable records live in workspace-scoped Supabase/Postgres collections; financial writes use the existing server/posting services.
- `useLedgerStore` (`src/stores/useLedgerStore.ts`) holds the loaded browser cache and computed context. Its `transactions` and `accounts` arrays can be incomplete; they are not a replacement for authoritative history or server write validation.

- **Loading data:** only the ledger, chart of accounts, projects, journal entries, tax rates and rules load when a workspace opens. Any other collection (invoices, bills, customers, payments, bank lines, …) loads the first time a screen asks for it: a component that reads one from `useLedgerStore` must call `useLedgerCollections('invoices', ...)` (`src/hooks/useLedgerCollections.ts`; the list is `src/lib/ledgerCollections.ts`). `ledger-collections-guard.test.ts` fails otherwise. Code that edits a document must not assume its list is loaded (see `savedRecord` in `useEntityOperations.ts`).

### Layer 2: Pure Math Algorithms (`src/lib/algorithms/`)
- Algorithms are 100% pure math functions. They **never** fetch their own data or access state directly.
- They are defined in `src/lib/algorithms/` and must adhere to the `AlgorithmDefinition` interface.
- They receive `(transactions, accounts, inputs)` and return `{ metrics, charts, insights }`.
- **How to Add:** Add a new file in `src/lib/algorithms/`, write your math, and register it in `FINANCIAL_ALGORITHMS` (`src/lib/algorithms/index.ts`).

### Layer 3: UI Lenses & Views (`src/components/`)
- Views are standard React components that render data.
- **How to Add:** Place the view in the appropriate folder (e.g., `src/components/finance/`), then register it in `src/config/registry.tsx`.

## 3. How to Make Changes Fast
- **Want to add a calculation/formula?** Do NOT build a UI. Add an algorithm to `FINANCIAL_ALGORITHMS`. The `ToolSandbox` will automatically generate a UI for it.
- **Want to add a new full-screen dashboard or module?** Add a React component to `src/components/`, then add it to `VIEW_COMPONENTS` and `APP_TABS` inside `src/config/registry.tsx`.
- **Want to add a minor widget to the Intelligence Center?** Add a React component to `src/components/finance/`, then register it in `ANALYTICAL_LENSES_REGISTRY` in `src/config/registry.tsx`.

### Owner's screen rules (5 Oct, apply to every screen, old and new)
- **Edit in place.** A field a user can see on a list or detail page can be changed right there by typing, with the shared `InlineEdit` component (`src/components/ui/InlineEdit.tsx`): Enter or leaving the field saves, Esc cancels, viewers see plain text. No "open another page to change the address". Money and posted amounts still change only through their documents.
- **Related records.** Use the side drawer and typed `RelatedRecordEditButton` beside selectors. Keep the current form mounted and retain its draft; save shared metadata for future use with confirmed, allowlisted writes. Existing native labeled selectors can use Ctrl/Command+Alt+E. Financial fields still use their financial editor/service. See [`docs/DEVELOPER_WORKFLOWS.md`](docs/DEVELOPER_WORKFLOWS.md).
- **Help while typing.** Text fields offer suggestions from the workspace's own data (`suggestions` on `InlineEdit`, or a `datalist`).
- **Pinned pages.** Every page can be pinned; pinned pages show as buttons on every page with keyboard shortcuts (global Header pin control and `PinnedPagesBar`, Alt+P and Alt+1–9). Reuse those controls and registered navigation.

### Money and currency (owner, 22 Nov)
- **Never format or convert money without its currency.** Every amount is minor units of a known currency: pass the books' currency (or the document's own) to `formatCurrency` / `<Money>`, `lineAmount`, the report functions (`computeProfitAndLoss`, `computeBalanceSheet`, … take `homeCurrency`) and CSV (`csvMoneyIn(currency)` / `csvMoneyForBook`, not bare `csvMoney`). Yen has no decimals and KWD has three, so no fixed `* 100` / `/ 100`, no `toFixed(2)` on money, no `|| 'USD'` fallback and no conversion that does not say which currency it converts to.
- **The count only goes down.** `npm run currency:scan` counts the risky spots by folder and kind (`currency-baseline.json`, test `currency-patterns.test.ts`); CI fails if the count rises. After a fix, run `npx tsx scripts/currency-patterns.ts --write-baseline` and commit the lower count. A figure that is fixed to one currency by law (an IRS form in USD, an Israeli form in ILS) gets a `// currency-fixed: USD (IRS form)` comment on that line instead.
- **The whole unit suite also runs on yen and KWD books** (`LF_TEST_CURRENCY=JPY npm run test:currency`, CI job "Unit tests on … books"). The former allowance list, `src/tests/currency-known-failures.json`, is **empty** (30 Nov 2026); `currency-run-check.test.ts` keeps it empty. Any failure blocks the merge: fix it, never restore an allowance. For display assertions and money inputs, use the independent minor-unit expectations in `src/tests/helpers/currencyExpectations.ts` (including KWD's normalized whitespace), not dollar literals or the production formatter itself. A test that is about USD on purpose says so itself: `currency: 'USD'` on its workspace and entries, `baseCurrency: 'USD'` in `useLedgerStore.setState`, or `'USD'` as the books argument of the report function (see `magic-entry-lines.test.tsx`).
- **Who fixes them:** the agent whose task touches the code fixes it, server posting and money maths included, with worked-figure tests and a "Needs independent audit" section in the PR (see "You own your whole task"). Screens (`src/components`, hooks) are fixed in folder-sized PRs that lower the count and shorten the list.

## 4. Modifying Types & Schemas
- Import public domain types from `src/types.ts`; it re-exports the definitions in `src/model/` (ledger, documents, workspace and operations). Extend the owning model module rather than duplicating interfaces in a screen.

## 5. Collection Architecture & Conventions (Supabase Postgres)
- Data lives in Supabase Postgres: one table per collection (`id`, `data` jsonb, `workspace_id`), defined in `supabase/migrations/`. Code keeps a Firestore-style API: `src/lib/db/` (browser, row level security applies) and `src/server/db/pgFirestore.ts` (server, via `getDb()`).
- All core ledger collections (`transactions`, `recurring`, `chartAccounts`, `projects`, `bankLines`, `auditLogs`) are **top-level collections** scoped by a `workspaceId` field.
- Do NOT write transactions or recurring rules to nested subcollections like `workspaces/{id}/transactions` — nested paths are not supported and security rules expect top-level paths.
- A new collection needs a table, an `lf_rules` row and policies in a new migration, following the existing migrations, plus tests in `supabase/tests/rls.test.sql`.
- Base ledger currency is the workspace currency (USD only for an old workspace with none set; read it once, never default deeper down). Always preserve multi-currency properties (`currency`, `exchangeRate`) when generating entries. See "Money and currency" above.

## 6. Core Data Model Invariants & Rules
- **Top-Level Collections Only**: All Firestore collections (`transactions`, `invoices`, `bills`, `chartAccounts`, `projects`, etc.) are TOP-LEVEL collections scoped by a `workspaceId` field. There are NO nested subcollections (e.g. do not use `workspaces/{id}/invoices/{id}`).
- **Absolute Transaction Totals**: `totalAmountCents` is ALWAYS absolute. Transaction direction comes strictly from line items (`lines[]`), never from the sign of `totalAmountCents`.
- **Plural Fixed Categories**: Account categories use a fixed plural vocabulary: `Cash`, `Receivables`, `Payables`, `Fixed Assets`, `COGS`, `Revenue`... Singular variants (e.g. `'Receivable'` or `'Fixed Asset'`) match nothing.
- **Dynamic Role Resolution**: Never hardcode literal account IDs. Resolve roles via `resolveAccountRole(account)` or refuse to post.
- **Postable Filtering**: Every financial report or computation MUST filter transactions with `isPostable()` from `src/lib/txFilters.ts`.

By following this exact pattern, we avoid piling complex logic into React components, and maintain a highly modular, plug-and-play toolkit.

## 7. Detailed instructions and implementation evidence

Read [Developer workflows](docs/DEVELOPER_WORKFLOWS.md) for persistence, inline editing, related-record drawers, page pins, algorithms, mixed Hebrew data and verification recipes. [Tool review](docs/TOOL_REVIEW.md) traces 70 implemented capabilities and concrete limitations to code/tests. Scoped `src/**/AGENTS.md` files provide the applicable implementation contracts. Read the current coordination reservations before changing shared or financial files.

## Bot review comments

**A red check is fixed at once (owner, 7 Dec):** when any check on your PR turns red (tests, browser shards, SonarCloud, CodeQL, ratchets), read its log and start fixing it right away; do not wait for the rest of CI to finish, since your fix will rerun it anyway. Reproduce and pass it locally before you push. Never skip or loosen a check.

**Resolve every comment yourself:** after every push, read every bot and human comment on your PR (Gitar, Codex, CodeRabbit, SonarCloud, CodeQL, people): fix real findings, reply on each thread, and resolve it yourself. Ask for a merge only when CI is green, required contract evidence is complete, material fixes have independent verification where required, and nothing is open. See `docs/COORDINATION.md` "Rules for every helper AI".
