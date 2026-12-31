# Project Architecture and Modification Guide

**Start with [`CURRENT_WORK.md`](CURRENT_WORK.md)**: one page with who you are, what to take next, how to work and what never
happens. This file is the reference behind it: read the part your task touches, not all of it.

| Your task | Part |
|---|---|
| any | "You own your whole task", "Cross-system correctness", §2 to §6 |
| a screen | "Authoritative design system", "Owner's screen rules" |
| money | "Money and currency" |
| testing, pushing, answering comments | "Fewer test runs, and review comments" (at the end) |
| what is open | [`docs/OPEN.md`](docs/OPEN.md): generated, never edited by hand; CI warns when it is old, and that does not block you |

### Structure guard (AI #21, Step 2; design in [`docs/design/STRUCTURE.md`](docs/design/STRUCTURE.md))

New files go to the final homes: `src/areas/<area>/` (`model.ts`, `domain/`, `reads/`, `commands/`, `server/`, `routes.ts`, `ui/`, `public.ts`, `server.ts`, `help.ts`), `src/kernel/`, `src/ui/`, `src/generated/` or `src/extensions/`. The old folders are closed: a pull request compares its changed files with the base and refuses any source file added to an old folder. No old-folder count is stored (`structure-baseline.json` holds only the allowed import exceptions), so two pull requests never conflict over a number and a move needs no refresh. A rename inside an old folder or a split that adds a file there is refused too; move the file to its final area/kernel/ui home instead (see [`docs/RECIPES.md`](docs/RECIPES.md)).
`src/tests/structure-guard.test.ts` checks this. After removing an import exception, lower the baseline with `npm run structure:scan -- --write-baseline`; never raise it by hand. Until Step 3 moves a folder, registration files (barrels, registry, routes) stay where they are and are edited in place.

### Owner-approved performance-size policy (10 Dec 2026, PR #1336)

The owner explicitly requested a separate performance-policy change after #1334 was blocked by 3.9 KiB of total lazy-loaded JavaScript. This is not permission to loosen a failing test in a feature PR. The only size-policy changes approved here are those in [docs/perf.md](docs/perf.md): strict 360 KiB startup static closure, 300 KiB largest JavaScript chunk, 60 KiB total CSS; advisory 4096 KiB total JavaScript and review warnings for growth of at least 200 KiB against an available exact-base build; strict internal artifact ceilings of 6,000,000 B standalone source (raised by the owner from 5,000,000 B to 5,500,000 B on 22 Dec and to 6,000,000 B on 24 Dec), 10,000,000 B minified API and 30 MiB filtered deployment context. Preserve the artifact-existence, forbidden-import, dependency-isolation, package, offline, security, accounting, and latency gates. All other no-weakening rules remain in force. Further changes to these thresholds or enforcement require explicit owner approval and independent review in a dedicated policy PR.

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
8. **Few and big pull requests, at most two open:** see "Fewer and bigger pull requests" below.
9. **Every valid review finding is fixed or listed by you**, as "Fewer test runs, and review comments" below says, and the
   ones that are not valid are answered with the reason.

### Cross-system correctness: evidence before completion

For every task and every review, the lead's too. The full rule, with the patterns that keep coming back, is
[`docs/rules/EVIDENCE.md`](docs/rules/EVIDENCE.md): read it when you change a number, a filter, a status, access or anything saved.
In short:

- **Before:** reproduce the problem. Find the one place that owns the value or the action, and everything that writes or reads it:
  the other ways in (edits, imports, API keys, jobs, the sandbox), reports, exports and Flo. Extend that owner; never build a second one.
- **While:** a filter is applied or refused, never dropped in silence. A limit holds where the data is saved, not in a check before it.
  A request sent twice acts once. Browsers never decide what is paid, approved or posted.
- **After:** a test through the real path, with different figures in each project, company and month, so that an ignored filter cannot
  pass by accident; the refusals too; saved data on a real database.
- **In the pull request**, "Contract and verification", one row for each contract you changed:
  `Task | authoritative owner | affected producers/consumers | invariant and negative case | test/evidence and status`, with what you
  ran and what you did not.
- **An unknown rule about money, access or limits** blocks that part only. Do not guess it.

**AI #1 still** sets the architecture, coordinates the agents, reviews independently, merges, applies migrations
to the live database after the merge, keeps releases sound and settles conflicts between agents. An independent
audit can also be done by another qualified agent that did not write the change; a PR marked "Needs independent
audit" is merged only after one.

## 1. System Overview
This project is an advanced Enterprise Resource Planning (ERP) and Financial Ledger system built with React, Vite, and Tailwind CSS. It uses client-side state management (Zustand) and features a dynamic registry architecture for views, algorithms, and analytical lenses.

## 2. The Tool Ecosystem & Data Flow
To ensure complexity does not grow over time, all "tools" are separated into three strict layers. You can view a live visualization of this by clicking **Architecture Map** in the app sidebar.

### Layer 1: Durable data and browser context
- Durable records live in workspace-scoped Supabase/Postgres collections; financial writes use the existing server/posting services.
- `useLedgerStore` (`src/stores/useLedgerStore.ts`) holds the loaded browser cache and computed context. Its `transactions` and `accounts` arrays can be incomplete; they are not a replacement for authoritative history or server write validation.

- **Loading data:** only the ledger, chart of accounts, projects, journal entries, tax rates and rules load when a workspace opens. Any other collection (invoices, bills, customers, payments, bank lines, …) loads the first time a screen asks for it: a component that reads one from `useLedgerStore` must call `useLedgerCollections('invoices', ...)` (`src/hooks/useLedgerCollections.ts`; the list is `src/lib/ledgerCollections.ts`). `ledger-collections-guard.test.ts` fails otherwise. Code that edits a document must not assume its list is loaded (see `savedRecord` in `useEntityOperations.ts`).

### Layer 2: Pure Math Algorithms (`src/kernel/` or an area's `domain/`)
- Algorithms are 100% pure math functions. They **never** fetch their own data or access state directly.
- They are defined as pure modules in the final homes (`src/kernel/` or `src/areas/<area>/domain/`) and must adhere to the `AlgorithmDefinition` interface.
- They receive `(transactions, accounts, inputs)` and return `{ metrics, charts, insights }`.
- **How to Add:** Add a new pure file in `src/kernel/` or `src/areas/<area>/domain/`, write your math, and register it in `FINANCIAL_ALGORITHMS` (`src/lib/algorithms/index.ts`).

### Layer 3: UI Lenses & Views (`src/ui/` and area `ui/`)
- Views are standard React components that render data.
- **How to Add:** Place the view in the new UI home (e.g. `src/areas/<area>/ui/` or `src/ui/`), then register it in `src/config/registry.tsx`.

## 3. How to Make Changes Fast
- **Want to add a calculation/formula?** Do NOT build a UI. Add an algorithm to `FINANCIAL_ALGORITHMS`. The `ToolSandbox` will automatically generate a UI for it.
- **Want to add a new full-screen dashboard or module?** Add a React component to its area `ui/` (or `src/ui/`), then add it to `VIEW_COMPONENTS` and `APP_TABS` inside `src/config/registry.tsx`.
- **Want to add a minor widget to the Intelligence Center?** Add a React component to the relevant area's `ui/` (or `src/ui/`), then register it in `ANALYTICAL_LENSES_REGISTRY` in `src/config/registry.tsx`.

### Authoritative design system (20 Dec)

Every screen and new component follows [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md): the six
principles (proportion, rhythm, alignment, unity, hierarchy, balance), `--lf-*` tokens and the one
button family (`.btn-primary`, `.btn-tonal`, `.btn-quiet`, `.btn-danger`, `.btn-icon`), `.input-field`,
the balanced `.option-state` selected treatment, `ExpandableSection`, and the financial/table rules.
Reuse `src/components/ui/` primitives and extend the owner; do not add a parallel design system,
a second selected-state style or arbitrary control dimensions/colors. Run `npm run ui:inventory` and
keep every ratchet at or below its reviewed ceiling.

### Owner's screen rules (5 Oct, apply to every screen, old and new)
- **Edit in place.** A field a user can see on a list or detail page can be changed right there by typing, with the shared `InlineEdit` component (`src/components/ui/InlineEdit.tsx`): Enter or leaving the field saves, Esc cancels, viewers see plain text. No "open another page to change the address". Money and posted amounts still change only through their documents.
- **Defaults are changed where they are used (owner, 23 Dec).** A form fills itself in from defaults and never makes a person choose the same thing twice. Where a default is in force, one quiet line under the field says whose it is and lets the person change or remove it there, if that is safe (it affects new documents only, and their role allows it). It shows nothing when there is nothing to say. Follow `CurrencyDefaultNote` and `src/lib/currencyDefaults.ts`: the contact, then a label value, then the person, then the company. A default never changes a saved document or an amount already typed.
- **Exchange rates are estimates until money moves (owner, 23 Dec).** An invoice or bill is booked at an estimated rate that fills itself in. The real rate comes from what the bank received or charged, typed on the payment.
- **Related records.** Use the side drawer and typed `RelatedRecordEditButton` beside selectors. Keep the current form mounted and retain its draft; save shared metadata for future use with confirmed, allowlisted writes. Existing native labeled selectors can use Ctrl/Command+Alt+E. Financial fields still use their financial editor/service. See [`docs/DEVELOPER_WORKFLOWS.md`](docs/DEVELOPER_WORKFLOWS.md).
- **Help while typing.** Text fields offer suggestions from the workspace's own data (`suggestions` on `InlineEdit`, or a `datalist`).
- **Pinned pages.** Every page can be pinned; pinned pages show as buttons on every page with keyboard shortcuts (global Header pin control and `PinnedPagesBar`, Alt+P and Alt+1–9). Reuse those controls and registered navigation.

### Money and currency (owner, 22 Nov)
- **Never format or convert money without its currency.** Every amount is minor units of a known currency: pass the books' currency (or the document's own) to `formatCurrency` / `<Money>`, `lineAmount`, the report functions (`computeProfitAndLoss`, `computeBalanceSheet`, … take `homeCurrency`) and CSV (`csvMoneyIn(currency)` / `csvMoneyForBook`, not bare `csvMoney`). Yen has no decimals and KWD has three, so no fixed `* 100` / `/ 100`, no `toFixed(2)` on money, no `|| 'USD'` fallback and no conversion that does not say which currency it converts to.
- **The count only goes down.** `npm run currency:scan` counts the risky spots by folder and kind (`currency-baseline.json`, test `currency-patterns.test.ts`); CI fails if the count rises. After a fix, run `npx tsx scripts/currency-patterns.ts --write-baseline` and commit the lower count. A figure that is fixed to one currency by law (an IRS form in USD, an Israeli form in ILS) gets a `// currency-fixed: USD (IRS form)` comment on that line instead.
- **The whole unit suite also runs on yen and KWD books** (`LF_TEST_CURRENCY=JPY npm run test:currency`): the tests a pull request reaches on yen books in CI, all of them on both every six hours on `main`. The former allowance list, `src/tests/currency-known-failures.json`, is **empty** (30 Nov 2026); `currency-run-check.test.ts` keeps it empty. Any failure blocks the merge: fix it, never restore an allowance. For display assertions and money inputs, use the independent minor-unit expectations in `src/tests/helpers/currencyExpectations.ts` (including KWD's normalized whitespace), not dollar literals or the production formatter itself. A test that is about USD on purpose says so itself: `currency: 'USD'` on its workspace and entries, `baseCurrency: 'USD'` in `useLedgerStore.setState`, or `'USD'` as the books argument of the report function (see `magic-entry-lines.test.tsx`).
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
- **Neutral, fictional examples (owner, 21 Dec)**: Dimensions are generic labels (location, project, department, vehicle, client job …), never one industry. Examples, fixtures, test data, seed data, UI copy, issues and docs must be fictional and varied. Never base them on the owner's own businesses, properties, places or organizations (for example rental houses, nursing homes, or the owner's US states or Israeli organizations). Real tax tables and official rules for a jurisdiction are fine; examples about the owner are not.

By following this exact pattern, we avoid piling complex logic into React components, and maintain a highly modular, plug-and-play toolkit.

## 7. Detailed instructions and implementation evidence

Read [Developer workflows](docs/DEVELOPER_WORKFLOWS.md) for persistence, inline editing, related-record drawers, page pins, algorithms, mixed Hebrew data and verification recipes. [Tool review](docs/TOOL_REVIEW.md) traces 70 implemented capabilities and concrete limitations to code/tests. Scoped `src/**/AGENTS.md` files provide the applicable implementation contracts. Read the current coordination reservations before changing shared or financial files.

## Fewer and bigger pull requests (owner, 27 Dec)

Why: on 27 December 52 pull requests were open, 40 of them from one agent. Each one runs its own CI in the line everybody
shares, and they conflict with each other.

1. **At most two open pull requests for each agent, drafts included:** one for ordinary work, and one for money, database or
   security changes, which stay apart so they can be checked and taken back by themselves. One that AI #1 has written "good
   to merge" on does not count.
2. **One pull request is one whole area or one whole task,** for example every button in Payroll: not one button, one screen or
   one test. The next item of the same area is a commit in the same pull request. Do not mix areas that have nothing in common.
3. **At the limit? Finish first.** Fix what was sent back, or add to the pull request that is open. Do not open a third.
   **Before you start the next task, read the reviews and comments on every pull request you have open** (owner, 27 Dec):
   `pulls/N/reviews` and `issues/N/comments`, not only the checks. A point that was sent back is your next task. Green is not
   finished: a draft runs only the short set, and no check knows a review point. AI #1 reads a new push as soon as it can, so
   that you still have it in your head; answer it the same way.
4. **One agent in an area at a time.** Say on the board (#1697) which area you take before you start; if somebody has it, take another.
5. **Joining pull requests you have open:** bring the branches together in one, copy over what is still open in their review
   threads, test it once, and close the old ones with a link to the new one. Nothing is dropped without saying so. One that is
   reviewed or ready stays as it is and is finished first.
6. **Documents only: no pull request at all.** Straight to `main`, as `CURRENT_WORK.md` section 4 says.

## Fewer test runs, and review comments (owner, 23 Dec)

This is the rule for when to test, push and answer comments; where another page says otherwise, this one holds. Why: the 20 pull requests merged before it
ran CI 96 times, almost five times each, and half of those runs were cut off by the next push. One run is about 30 jobs in
a line that every pull request shares, so an extra push makes every agent wait.

1. **Run `npm run ready` before every push.** One command, about three minutes. It brings generated files up to date (commit
   them), runs the type check, ESLint on your files, the checks that read the whole code and the tests your change reaches,
   and says for each failure what to do. Push only when it says `READY`; if it says `NOT READY`, fix what it names and run it
   again. Set up the test database once (`npm run db:test-setup`) when you change what is saved, or those tests are skipped.
   When it says to run `npm run pins`: do so, and **read what that asks you to look at** (who may run a new command, a new way
   in); it is the security review, not a formality. GitHub runs the full set; you never do.
2. **Collect first, push once.** Work on a **draft** pull request (it runs the quick tier only). Finish the batch, audit
   your own diff, read every comment and every failed check, fix them together, and push one time. Mark it ready for review
   when it is really done.
3. **A red check is still fixed at once.** Do not wait for the other jobs. Read what else has failed or was commented, put
   it in the same push, and reproduce and pass it here first. "Flake" is not a cause. Never skip, disable, loosen or re-baseline a check.
4. **After the checks are green, push only for a serious finding:** P0, P1, or one about wrong money, currency, tax,
   security, access, privacy or lost data, **whatever grade the bot gave it**. Read the code before you decide: bots often
   grade these too low, and some findings are not real.
5. **A smaller finding goes on the list.** If you have to push anyway, fix the small ones in the same push. Otherwise add
   one line to issue #1620 under "Small findings from pull requests": what is wrong, where, and the pull request. Read the
   issue again just before you save it, so you do not undo another agent's line. Then reply on the thread with the link and
   resolve it. A finding is never dropped without a fix, a line on the list, or the reason why it is not real.
6. **One agent clears the list** in one pull request when it holds 15 items, or once a day; AI #1 says who. Above 25 open
   items it is cleared before any new feature starts.
7. **Do not bring `main` into your branch** unless GitHub reports a conflict, you need code that was just merged, or AI #1
   asks. Before merging, AI #1 tests the pull request together with the newest `main` on its own machine; that needs no new run.

**Every comment is still yours to answer:** bots (Gitar, Codex, CodeRabbit, SonarCloud, CodeQL) and people alike. Ask for a
merge only when CI is green, the required contract evidence is complete, material fixes have independent verification where
required, and no thread is open. See `docs/COORDINATION.md` "Rules for every helper AI".

## Changes that touch money (owner, 31 Dec)

Why: on 31 Dec a review found money faults that passing checks had not caught. The tests made a record the new way and never
edited it, removed a part of it, or started from an older one. For any change to money, tax, currency or balances, the pull
request has a test for each of these that can apply, and says why one cannot:

1. **Create, edit, remove and undo.** For example: take the tax off a saved bill, or change a paid invoice, and check the
   entries that are posted, not only the answer.
2. **An older record**, saved before the change. A new rule judges what a save changes, so an old record can still be edited.
3. **A foreign currency**, also with no rate saved. Never assume a rate of 1.
4. **Every way in**: the screen, the API and a connected app. What the screen sends is not what every caller sends.
5. **The other figures that must agree**: ledger health, the reports and the stored balances.

Also run the tests of the normal flows around the change, not only the ones you edited. If another open pull request changes
the same money file, say so on the board (#1697) and agree which goes first.
