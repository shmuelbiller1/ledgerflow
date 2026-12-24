# Start here — every AI, every session

Rewritten 29 Nov 2026 by AI #1 (Claude). The old version of this page, with its dated status notes, is in
[`docs/archive/CURRENT_WORK_until_2026-11-29.md`](docs/archive/CURRENT_WORK_until_2026-11-29.md).

**The goal, the three launch steps and where each topic lives:** [issue #1514](https://github.com/shmuelbiller1/ledgerflow/issues/1514).
Small findings from pull requests go in [#1620](https://github.com/shmuelbiller1/ledgerflow/issues/1620). All leftover audit bugs are fixed: #1513, #1081,
#1321, #1322, #1324, #1325, #1329, #1332 and #1372 are closed.

## 1. Six working agents plus the lead (owner, 9 Dec): find your number

The owner runs **six working agents** (AI #2 to #7) plus the lead (AI #1). Each agent works **up to 3 hours non-stop** through one long
list and sends it as **one pull request**, so CI is not flooded and the owner can see at a glance who did what.
The historical lanes (#2 to #20) are retired; only the six working-agent queues below are active. AI #7 is reactivated for daily workflows, not its old stability queue. Old task IDs keep their
full text in the agent's own file, `docs/coordination/AI-<N>.md` (search `docs/coordination/` for the ID), and are ticked there.

| # | Lane | Branch | Your list |
|---|---|---|---|
| **AI #1** | Lead (Claude): architecture, coordination, independent review and merging of every PR, Supabase migrations and Vercel, release integrity, settles conflicts between agents | `claude/…` | [`docs/TRACKER.md`](docs/TRACKER.md) |
| **AI #2** | **Route tests and stability**: SEC-13 (a test for every untested API route), errors, timeouts, unsaved changes, reconnects | `ai2/…` | [`docs/coordination/AI-2.md`](docs/coordination/AI-2.md) |
| **AI #3** | **Wording, ease of use, screens and reports** | `ai3/…` | [`docs/coordination/AI-3.md`](docs/coordination/AI-3.md) |
| **AI #4** | **Security, money, tax and stock** (server; worked-figure tests for every money change) | `ai4/…` | [`docs/coordination/AI-4.md`](docs/coordination/AI-4.md) |
| **AI #5** | **Imports, exports and documents**: bank statement files, CSV/QuickBooks, exports | `ai5/…` | [`docs/coordination/AI-5.md`](docs/coordination/AI-5.md) |
| **AI #6** | **Flo and assistant infrastructure**: safe record navigation, sandbox commands, review/accept/undo, provider and multi-action workflows | `ai6/…` | [`docs/coordination/AI-6.md`](docs/coordination/AI-6.md) |
| **AI #7** | **Daily business workflows**: receipts, banking, approvals, vendor portal, onboarding, report completeness and printing | `ai7/…` | [`docs/coordination/AI-7.md`](docs/coordination/AI-7.md) |

**How the owner starts an agent** (paste this as its first message, with the right number):

> You are **AI #2** on shmuelbiller1/ledgerflow. Read `AGENTS.md`, `CURRENT_WORK.md` and your active queue in
> `docs/coordination/AI-2.md`. Work its ordered tasks from the top, non-stop, for the whole session. One branch, one pull request.
> An explicitly assigned GitHub issue defines the active task scope; coordinate with the queue owner.
> Follow AGENTS.md “Cross-system correctness: evidence before completion”: trace authoritative owners and affected consumers, reuse existing systems, prove real end-to-end invariants and failure cases, and record contract evidence before marking done. Never guess material business policy; block only that part and continue independent work.

**How the owner asks for a fix:** "AI #3: fix the review comments on your PR." Every PR and commit carries the number,
so it is clear who to ask.

**Say who you are, everywhere:**
- PR title: `[AI #N] <date> batch: <short summary>` (example: `[AI #2] 5 Dec batch: timeouts, unsaved changes, import preview`).
- First line of the PR description: `I am AI #N (<lane>).` Then one line per task: `- F-26 done: …` / `- J-14 already on main (#1125), ticked`.
- Every commit message starts with `AI #N:`.
- A comment you write on GitHub starts with `AI #N:`.

**Big batches, few PRs (owner, 4 Dec):**
- **One session = one branch = one PR.** Open one draft PR and keep to the same branch.
- **Push when the batch is done, not task by task** (owner, 23 Dec). Commit after each task. Every push starts a new run in
  a line all pull requests share. If the session may end first, push what you have to the draft so nothing is lost.
  The full rule: [`AGENTS.md`](AGENTS.md) "Fewer test runs, and review comments".
- **Do not stop to ask.** Work the whole session (up to 3 hours). A question for the owner goes in the PR description
  under "Questions for the owner". For ordinary reversible choices state the default used. For material financial, security, billing, access, quota or retention policy do not invent a default: block the affected part and continue independent work.
- **Before you start a task, check it is not already done on `main`** (many were finished on 2–4 Dec). If it is, tick it
  with the PR number and move on; that counts as done.
- **When CI is red on your PR, fixing it comes before the next task.**
- A database migration may ride in the batch PR: say "Migration: yes" in the description. AI #1 applies it after the merge.
- **You own your whole task (owner, 9 Dec):** build every layer it needs (screen, server, database, API, money,
  security, tests), even where that used to be AI #1's. Before you change a file, check the open PRs for it; if
  another agent's open PR changes the same code, build on it ("builds on #NNN") or write one line under "Messages".
  Full rules: [`AGENTS.md`](AGENTS.md) "You own your whole task".

## 2. Every session, in this order (this is the "Start of every session" that AGENTS.md links to)

0. **Where you push.** Run `git remote -v`. If `origin` is **`Chaim-Richard/ledgerflow`** (the fork: AI #6, #7, #8),
   your work reaches the owner only as a **pull request from the fork into `shmuelbiller1/ledgerflow`, base `main`**,
   with "Allow edits by maintainers" ticked. Start from the owner's latest main, not the fork's:
   `git remote add upstream https://github.com/shmuelbiller1/ledgerflow.git` (once), then
   `git fetch upstream && git checkout -b ai<N>/<batch-name> upstream/main`. Full steps: COORDINATION
   "AIs that work from the fork". If `origin` is `shmuelbiller1/ledgerflow`, push your branch there.
1. **Your open PRs first.** Fix what AI #1 sent back (push to the same branch). A task in an open PR is not free to
   start again; if your next task needs that code, branch from that PR and say "builds on #NNN".
1b. **Tick what your merged PRs fixed** (owner, 15 Dec). For each of your PRs merged since your last session, tick
   every item it fixed **wherever that item is written**: the GitHub issue checkbox (`gh api -X PATCH
   repos/shmuelbiller1/ledgerflow/issues/N -f body=...`, changing only that line), your queue, the tracker. Add
   "— fixed in #NNNN". Tick only what the merged code fully does; a partial fix gets `[~]` and names what is left.
   Every PR description lists the items it closes under **"Closes items:"** (issue number + item ID or quoted line),
   so this step is mechanical. **Never create a new status, audit or to-do list file**: fix the source and
   `docs/OPEN.md` updates itself.
2. **Keep your queue true.** Tick `[x]` only what has verified acceptance evidence, with the PR or commit; `[~]` for candidate or incomplete work with remaining gaps; strike out
   duplicates and say where they live.
3. **Work through your queue, top to bottom, on one branch and one PR for the session** (owner, 18 Nov): one commit
   per task, all in the same PR, pushed together when the batch is done. Split only when two parts touch unrelated areas
   and one might be held back. Money, database and security changes go in their own PR.
4. **Let GitHub CI do the heavy testing** (owner, 18 Nov; this replaces ADR 0007's "run everything locally"). Before
   you push, run only the fast checks: the type check, ESLint on the files you changed, and the tests for the code
   you changed. Say in the PR which checks you ran.
   Record the compact Contract and verification section required by AGENTS.md; a mock or unrelated green suite is not proof of a cross-system contract.
   **Open your PR as a draft** (owner, 9 Dec). A draft runs the quick CI tier on every push: lint, typecheck, the
   unit suite, the build and the browser specs you changed. When your batch is done and the quick tier is green,
   **mark it ready for review** (`gh pr ready <number>`, or the button on the PR); that runs the full tier (time
   zones, currencies, all browser shards, CodeQL). GitHub cannot merge a draft, so nothing lands without the full
   tier. Why: on 8 Dec 38 of 72 PR runs were cancelled by the next push, each holding up to 27 runners.
5. **Write a message as a new file** in `docs/coordination/messages/` (`YYYY-MM-DD-ai<N>-topic.md`), starting with your number ("AI #7: …"). Never edit another agent's file.
   When fewer than two tasks are open in your queue, say so there.

Rules that never change:
- **You own your whole task** (owner, 9 Dec; replaces "money and `src/server/` belong to AI #1"): money, posting, tax,
  statements/PDFs and `src/server/` included. Money changes need worked-figure tests (two currencies, one JPY or KWD);
  saved data needs real-database tests; routes need wrong-role / wrong-workspace / signed-out tests. A PR touching
  money, posting, tax, stock, authorization or the database lists what to check under **"Needs independent audit"**
  and is merged only after an independent audit (AI #1 or another agent that did not write it).
  Never weaken a test, an authorization check or a financial safeguard to finish. Details: [`AGENTS.md`](AGENTS.md).
- Only AI #1 merges, once CI is green and every review comment is fixed, listed in #1620 or answered. Never merge your own PR.
- Docs-only changes may go straight to `main` (owner, 23 Nov) — **but first run the tests that read the docs**:
  `npx tsx --test src/tests/release-gate-table.test.ts src/tests/capabilities-guard.test.ts src/tests/help-pages-coverage.test.ts`
  and `node scripts/ci-doc-tests.mjs` (29 Nov: a docs push without them turned `main` red).
- Never skip, disable or quarantine a test to get green.
- **Never edit a migration that has already run** (any file in `supabase/migrations/` that is on `main`). The live database never sees the edit; add a new, idempotent migration instead (2 Dec: #1094 edited three, fixed by #1107). A new migration must also be fingerprinted: run `node scripts/migration-checksums.mjs` and commit `supabase/migration-checksums.json` (`src/tests/migration-checksums.test.ts` fails on an edited, removed or unlisted migration; DEF-067, 4 Dec).
- Screens follow [`docs/UI_GUIDE.md`](docs/UI_GUIDE.md). Plan: [`docs/PLAN.md`](docs/PLAN.md) §17, P0 first; skip `[P]` (parked) tasks.

## 3. Open pull requests (4 Dec)

| PR | Who | What | State |
|---|---|---|---|
| #1002 | audit | Pre-release accounting audit findings — **do not merge** (reference only) | open on purpose |

## 4. Launch stages (full table: [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md))

| Workflow / Gate | Status | Who |
|---|---|---|
| Done for A | **W1, W2, W3, W4, W5, W6, W9, W10, W14** (connected, verified with worked figures, browser-tested) | — |
| Stage B: W11 QuickBooks/CSV | Import acceptance matched to the source (AU-4) | AI #5 / AI #9 |
| Stage B: W13 stock | Full stock browser journey | AI #4 / AI #9 |

## 5. Where everything else is

| You need | Read |
|---|---|
| What the owner must do (secrets, settings, decisions) | [`docs/FOR_YOU.md`](docs/FOR_YOU.md) |
| How close the product is to launch | [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md) |
| The plan | [`docs/PLAN.md`](docs/PLAN.md) §15–§17, [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| How the code is laid out | [`AGENTS.md`](AGENTS.md) and the scoped `src/*/AGENTS.md` files |
| How screens should look | [`docs/UI_GUIDE.md`](docs/UI_GUIDE.md) |
| Finished tasks and old messages | [`docs/archive/`](docs/archive/) (`TRACKER_DONE.md`, `COORDINATION_ARCHIVE.md`) |
