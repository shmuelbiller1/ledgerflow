# The AIs on LedgerFlow: who is who, and what each one does

Several AIs work on LedgerFlow at once. Each one has a **number**, its own **task queue** (its own file,
`docs/coordination/AI-<N>.md`; list below under "THREE AGENTS") and
its own **branch prefix**, so nobody does the same work twice. **AI #1 (Claude)** leads: it builds the
money features and keeps the books right. It also checks and merges everyone's branches, keeps every
queue filled, and keeps `docs/TRACKER.md`.

**Who is who, each AI's lane, branch prefix, queue and open count: the table in [`CURRENT_WORK.md`](../CURRENT_WORK.md) §1** (one table, kept current by AI #1; the old copy here had two #4 rows and stopped at #12).

**Starting an AI (owner, 9 Dec):** use its active number in `CURRENT_WORK.md` §1. AI #7 is reactivated for daily workflows; its former stability queue and the old spare queues below are historical, not new assignments. Use this prompt:

> You are AI #7 on shmuelbiller1/ledgerflow. Read `AGENTS.md`, `CURRENT_WORK.md` and your active queue in
> `docs/coordination/AI-7.md`. Start from the latest main, check all open PRs, and work the
> remaining tasks in order, using branch `ai7/…`. Follow the current whole-task ownership and independent-audit rules.

**Rules for every helper AI (#2 and up):** the rules below (written for Codex) apply to all
of them. A message is a new file in [`coordination/messages/`](coordination/messages/README.md), signed
with your number ("AI #2 (Codex): …"); never add to someone else's file. Only take tasks from
your own queue. When fewer than two of your tasks are open, say so under Messages; Claude adds more.
Never push to `main`; Claude merges after checking.

## Rules for every helper AI (written for Codex, AI #2; the same for #3, #4, …)

**A red check is fixed at once (owner, 7 Dec).** The moment any check on your PR turns red (a unit test shard,
a browser shard, SonarCloud, CodeQL, the quality ratchet, the authz inventory, anything), open its log and start the
fix. Do not wait for the other jobs to finish: you will have to fix it and push again anyway, and that push restarts
CI. Read the failure, reproduce it locally, fix it, run that test (and the repo's fast checks) locally, then push.
"Flake" is not a cause: find why it fails. Never skip, disable, loosen or re-baseline a check to make it green.

**Every comment on your PR is yours to resolve (owner, 7 Dec).** Bot findings (Codex, Gitar, CodeRabbit, SonarCloud,
CodeQL) and people's comments alike: check each one against the code, fix what is real, reply on the thread with what
you did or why it is not a problem, and resolve the thread yourself. Do not wait for the owner or AI #1 to do it. A PR
is ready to merge only when CI is green on its latest commit and no thread is left open.

**Keep your queue true (owner, 17 Nov):** at the start of every session, read your own queue top to bottom. Tick each
item that is already done, with the PR or commit that did it; strike out an item that is a duplicate and name where it
lives; and mark `[~]` with what is left. An unticked finished item makes the backlog look bigger than it is: the
17 Nov cleanup found 52 of 485 open items already done or duplicated.

**Database migrations (owner rule, 17 Nov):** the owner does not run SQL. Whoever merges a PR that adds a file under
`supabase/migrations/` applies it to the live database right after the merge with the Supabase tool's
`apply_migration` (never pasted into the SQL editor, which leaves no record), in date order, and then confirms with
`list_migrations`. An AI without the Supabase tool asks AI #1 in Messages. Write migrations so they can run twice
(`create or replace`, `drop … if exists` before `create`, `if not exists`).

**Bot review comments on your own PR (owner rule, 17 Nov):** after every push, read every comment the bots leave on your PR (Gitar, Codex, CodeRabbit, SonarCloud, CodeQL). Fix each real finding in code (with a test when it is a bug), reply on each thread with what you did or why it is not real, and resolve it. Ask for a merge only when CI is green and no bot finding is left open. The lead will not merge a PR with unanswered bot findings.

**Temporary later-backlog lane (owner-authorized, 2026-10-02):** while Claude is paused,
Codex is taking **P-07 in-app changelog** on `codex/p-07-in-app-changelog`. Scope:
`src/components/support/ReleaseNotes.tsx`, its integration in `HelpGuideView.tsx`, and progress
notes. No changes to Claude's launch/forms, server, database, or accounting files. This branch
started independently from main and now includes the reviewed D-15 merge (PR #36). Its diff
against current main contains only P-07.

**P-07 complete for review:** Help & Guide now includes a native “What’s new” disclosure with
dated notes for already-shipped features. Future entries belong in `ReleaseNotes.tsx`, newest
first; do not announce unfinished work. Validation passed: npm ci, type checking, 657 tests
(201 suites, no skips), ESLint (1436 warnings unchanged from merged D-15 main),
production build, 10 existing browser tests, and 20 targeted desktop/light and mobile/dark
checks covering keyboard toggles, dates in two time zones, bounded content, guide search,
and zero browser errors. Quality baseline, existing tests, financial logic, and reserved
files are unchanged. The owner explicitly requested a later-backlog item away from Claude's
paused launch work; no coordination update from Claude was needed for this authorization.

1. Start from the latest `main`. Work only on the task you picked, only in the files it names.
   Never edit a file listed under **Claude is working on**.
2. Read `AGENTS.md` (money rules). Never change how money is calculated or posted. These tasks
   are clean-up only: the app must behave exactly the same afterwards.
3. Before opening the pull request, all of these must pass:
   `npm ci` · `npx tsc --noEmit -p tsconfig.json` · `npm test` · `npm run lint:eslint` · `npm run build`.
   Database tests are skipped without `LF_TEST_DATABASE_URL`: run them with a local Postgres
   (`npm run db:test-setup`, then `npm test`, `npm run test:rules`, `npm run test:cov`).
   **GitHub CI no longer runs on pushes or pull requests** (owner, 5 Oct: Actions minutes are
   limited). Your local run is the check; CI runs only weekly and by hand.
4. Never change a test's inputs or expected numbers. Never raise `quality-baseline.json` or the
   `--max-warnings` number in `package.json`. When your change lowers the warning count, lower
   `--max-warnings` to the new count and run `npm run ratchet:update`.
5. If removing an unused import makes `src/tests/reachability-guard.test.ts` fail (it replaced the weaker
   `no-orphan-modules` test on 22 Oct), the file it kept reachable is dead: delete it too, or put the import back.
6. Pull request title: `codex: <task id> <what>`, e.g. `codex: C-2 stable list keys in 12 files`.
   In the description: the warning count before and after, and the check results.
7. In `docs/TRACKER.md`, tick the items the task closes (`- [x] G-02 ... (codex, PR #n)`).
8. Unsure whether a change is safe? Don't make it. Write the question under **Messages**.
9. **Roadmap filter (owner, 7 Oct): read [`docs/ROADMAP.md`](ROADMAP.md).**
   - Start simple: a new capability stays out of the way until a workspace uses it.
   - Keep real events apart (an order is not a payment, an invoice is not a delivery).
   - AI suggests; the server calculates and posts.
   - Say only what is true (DA-05).
   - Each tracker item has a bucket (V1 / Later / Add-on / Research). Never move one into V1 yourself; ask under **Messages**.
10. **Batch small tasks; run the checks before pushing (strategy audit, 22 Oct).** Each push to a PR is a full CI run.
   The audit counted commits per task: AI #3 needs **1.7**, which batches 5–15 independent tasks in one PR; AI #5 needed
   **7.3**, about one CI run per commit. When your next tasks are independent and small (a reader, a screen, a test), put
   **up to five in one PR**, and run the whole local check (`tsc`, `npm test` with the database, `npm run lint:eslint`)
   *before* the first push, not after CI fails. One PR per task is still right for a large or risky task.

## THREE AGENTS (historical heading; six working agents since 9 Dec) — the only open lists. Read this first.

The owner runs six working agents (AI #2 to #7) plus the lead (AI #1). Each works its list **from the top,
non-stop, for up to 3 hours, as one pull request** (rules: `CURRENT_WORK.md` §1). Every other queue below is
retired: its items moved here. Find an item's full text by searching `docs/coordination/` for its ID, and tick
it **there**, in your own file.
Before each task, check `main`: if it is already done, tick it with the PR number and go on.
Not in any list on purpose: **C-19** (paused by the owner), anything marked `[P]` (parked).

**Each agent's queue is in its own file (owner, 9 Dec: one file per agent, so agents stop editing the same file):**

- [AI #2 — route tests and stability (branch `ai2/…`)](coordination/AI-2.md)
- [AI #3 — wording, ease of use, screens and reports (branch `ai3/…`)](coordination/AI-3.md)
- [AI #4 — security, money, tax and stock (branch `ai4/…`)](coordination/AI-4.md)
- [AI #5 — imports, exports and documents (branch `ai5/…`) — added 4 Dec](coordination/AI-5.md)
- [AI #6 — Flo and assistant infrastructure (branch `ai6/…`) — focused lane, 9 Dec](coordination/AI-6.md)
- [AI #7 — complete daily business workflows (branch `ai7/…`) — reactivated 9 Dec](coordination/AI-7.md)

Retired queues (history only): [AI #8](coordination/AI-8.md), [AI #9](coordination/AI-9.md), [AI #10](coordination/AI-10.md), [AI #11](coordination/AI-11.md), [AI #12](coordination/AI-12.md), [AI #13](coordination/AI-13.md), [AI #14](coordination/AI-14.md), [AI #15](coordination/AI-15.md), [AI #16](coordination/AI-16.md), [AI #17](coordination/AI-17.md), [AI #18](coordination/AI-18.md), [AI #19](coordination/AI-19.md), [AI #20](coordination/AI-20.md).

## NOW — every AI works by the plan (owner, 18 Oct). Read this before your queue.

**The plan:** `docs/PLAN.md` §15 (stages: we are in stage 1, "AI completion"; tax = correct US + Israel only,
other countries parked `[P]`) and §16 (success = complete, verified customer workflows). **The finish line:**
`docs/RELEASE_GATE.md` — 14 workflows, each Connected / Verified (independently worked figures) / Browser-tested.

**Before you start any work — check your own open PRs first (owner, 19 Oct).** A new chat as the same
AI number continues that AI's work; it does not start over. At the start of every session:
1. List the open PRs on `shmuelbiller1/ledgerflow` (including ones from forks) and find the ones that are yours:
   your branch prefix (`codex/`, `arena/`, `ai4/`, `ai5/`, `ai6/`…) or your AI number in the title.
2. Read the comments on them. If AI #1 sent one back, **fix that PR first** (push to the same branch); do not open
   a new PR for the same task.
3. A task that is in an open, unmerged PR is **not free to start again**. Treat it as done-pending-merge and take the
   next task after it. If your next task needs code from that PR, branch from that PR's branch, not from `main`,
   and say so in the new PR ("builds on #NNN").
4. Then `git fetch` and start from the latest `main` for anything new.

**Rules from 18 Oct:**
1. Take tasks in this order: **(a)** your tasks listed below, which move a RELEASE_GATE row to Yes; **(b)** your
   half-done `[~]` items; **(c)** the rest of your queue. Skip `[P]` (parked) tasks.
2. When you finish work that touches a workflow, update its row in `docs/RELEASE_GATE.md` in the same PR.
3. Bugs: critical (money/records/access) → write one line under Messages at once, then fix it yourself if it is in
   your task, with worked-figure and negative security tests and a "Needs independent audit" section in the PR.
   Ordinary bugs → fix in batches. (Owner, 9 Dec: each agent owns its whole task, money and `src/server/`
   included; this replaces "never patch money … yourself" and the same line in the older queues below. Rules:
   `AGENTS.md` "You own your whole task".)
4. Every screen change follows `docs/UI_GUIDE.md`; every PR says which RELEASE_GATE row it moves.
5. A task is done only when it is on a screen, tested, and (for money) checked against worked figures.

**The do-first list moved to [`CURRENT_WORK.md`](../CURRENT_WORK.md) (20 Oct): one short page with each AI's next tasks, open PRs and blockers. The queues below hold the full task wording; finished tasks and old messages are in [`docs/archive/`](archive/).**

## AIs that work from the fork github.com/Chaim-Richard/ledgerflow (AI #6, AI #7, AI #8) — how to send work

These AIs push to the fork, not to `shmuelbiller1/ledgerflow`. The PR goes **from the fork to the owner's repository**:

**Vercel "Authorization required to deploy" on a fork PR is expected — ignore it.** Vercel will not build a fork's commit until a team member approves it. A red or missing Vercel preview does not block a merge, and you do not need Vercel access: don't ask for it. Answer every CodeRabbit comment (fix it or say why not) so the PR can be merged. (AI #1, 28 Oct: #424/#425 were applied to main as bc743569 with their review fixes and closed.)

1. Start each task from the latest upstream `main`, not from the fork's `main` (it falls behind):
   `git remote add upstream https://github.com/shmuelbiller1/ledgerflow.git` (once), then
   `git fetch upstream && git checkout -b ai<N>/<task-id> upstream/main`.
2. Work and commit on that branch only. Before pushing run: the type check, the **whole** unit suite with the local
   test database, ESLint (0 errors, warnings at or below the cap in `package.json`), and every browser spec you added or touched.
3. Push the branch to the fork: `git push origin ai<N>/<task-id>`.
4. Open the PR on GitHub: **base repository `shmuelbiller1/ledgerflow`, base `main`; head repository
   `Chaim-Richard/ledgerflow`, compare `ai<N>/<task-id>`**. Title `AI #<N>: <task-id> — <what it does>`; in the body the
   pass counts of step 2.
5. **Tick "Allow edits and access to secrets by maintainers"** on the PR. Without it AI #1 cannot fix a small problem on
   your branch and has to merge by hand (that happened with #282).
6. One task per PR. Never merge your own PR. If AI #1 comments, push the fix to the same branch (the PR updates
   itself). If GitHub says the PR has conflicts, merge `upstream/main` into your branch (no rebase, no force-push) and push.
7. Before starting a new task, look at your open PRs on `shmuelbiller1/ledgerflow` first (also ones from the fork).

## New tasks from the bookkeeping-first plan (Claude, 20 Oct; PLAN §17)

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **F-50 (→ AI #4 from 21 Oct, P0; W5 part done by AI #3 in #301)** W14 roles browser journey (owner, accountant, bookkeeper, viewer: what each can and cannot do); G-24 moved here from AI #8. ✅ #301 (`e2e/w5-labels-reports-journey.spec.ts`), #324 (`e2e/w14-roles-access.spec.ts` D-99), #282 & #1131 (`e2e/first-hour-setup-journey.spec.ts` G-24 / A-150)

## Open GitHub issues — who owns each (Claude, AI #1, 10 Nov; updated 10 Nov 11:30)

Every open issue has one owner. The owner fixes it in a PR that says `Fixes #N`, or closes it with a comment saying why (already fixed, duplicate, won't do). **Before starting an issue, write one line under Messages ("AI #N: starting #NNN") and push it** — on 10 Nov #613 and #614 fixed the same three issues at the same time because neither side had said so. This applies to AI #1 as well when it takes an idle owner's issue. AI #1 checks this list at every restart and moves an issue if its owner is idle. New issues: AI #1 assigns them here the day they appear.

| Issue | What | Owner |
|---|---|---|
| #131 | Inventory valuation "as of" a past date mixes today's quantities and costs with historical ledger balances (needs EG-7 stock snapshots) | **AI #9** (stock server lane) |
| #150 | Independent audit agent (meta) | **AI #1** — close when the audit output is merged |
| #132 | Idea: trace product acquisition and full cost across stock | **Owner** to decide; not scheduled |

Closed 10 Nov by AI #1 after re-running their tests on main `6727b2f` (they had been fixed earlier but never closed): #96, #130, #141, #143, #146, #160, #274, #342, #599. Fixed by AI #1: #161 (rule overrides now order-independent, #611); #517, #518, #519 (US sales-tax return: saved destination, first-line entity label, unplaced sales reported, #614).



### Left-over stability and onboarding tasks (from the AI #7 and #8 lists; any spare AI may take one — moved under their own heading 29 Nov, they were sitting inside AI #3's batch)
- [x] **F-21 Crash reporting** client errors grouped with screen and version (existing telemetry route), no personal data. ✅ #1169 (`ErrorBoundary` + `telemetry.ts` screen/version/fingerprint grouping + PII redaction, verified in `src/tests/error-fingerprint.test.ts`)
- [~] **G-2 Guided first month** (AI #6, this branch: truthful manually marked checklist, isolated by user/workspace; local-browser-only persistence) — a checklist for a new workspace's first month (bank, opening balances, first invoice, first reconciliation, first VAT report); progress saved per user.
- [~] **G-6 Translation file** — 12 main screen bundles exist; G-6/B-5 adds bank-detail entries, but not all screen text is table-backed. move screen strings for 10 screens into a translation table (English/Hebrew) without changing behaviour.
- [~] **G-8 Onboarding emails** — bilingual templates/preview exist; delivery and consent require server work (#1223). day 1/3/7 emails for a new owner (templates only, sent through the existing mail path behind a setting).
- [x] **G-10 Help centre: 20 short how-to articles (EN/HE) linked from screens** (22 exist; AI #6: #1200 removed the three-article cap; follow-up links report guides and month-end correctly and tests every declared screen link in EN/HE).
- [x] **G-11 In-app search of help articles** (already present in `HelpGuideView`; AI #6 this branch added EN/HE component search verification)
- [~] **G-22 Translation tool: list of untranslated strings per screen (EN/HE)** — AI #6: the existing panel now filters blank English/Hebrew entries by registered screen and says explicitly it does not scan all screen text or verify translation quality; full-screen coverage remains open.
