# Start here — every AI, every session

Rewritten 29 Nov 2026 by AI #1 (Claude). The old version of this page, with its dated status notes, is in
[`docs/archive/CURRENT_WORK_until_2026-11-29.md`](docs/archive/CURRENT_WORK_until_2026-11-29.md).

## 1. Find your number, then your queue

| # | Lane | Branch prefix | Your queue (open / done) |
|---|---|---|---|
| **#1** | Lead (Claude): planning and the queues; reviews and merges every PR; Supabase migrations, Vercel settings, connected tools; owns money, posting and `src/server/` (reviews every change there). No build queue of its own since 29 Nov | `claude/…` | [`docs/TRACKER.md`](docs/TRACKER.md) (master backlog) |
| #2 | Codex: screens, reports, settings, help (never how money is calculated) | `codex/…` | COORDINATION "Tasks for Codex — AI #2" (C-…) · 16 / 7 |
| #3 | Arena: whole features in its own area; now US sales-tax data (A-288…) | `arena/…` | "AI #3 (Arena): tasks" (A-…) · 9 / 22 |
| #4 | Codex: statement imports, then its own queue | `ai4/…` | "AI #4 (Codex): tasks" (D-…) · 26 / 29 |
| #5 | Arena: Israeli files (Uniform file, E-33) | `ai5/…` or `arena/…` | "AI #5: tasks" (E-…) · 4 / 4 |
| #6 | Security tests and reports (fork) | `ai6/…` | "AI #6: tasks" (S-…) · 4 / 34 |
| #7 | Stability (fork) | `ai7/…` | "AI #7: tasks" (F-…) · 18 / 9 |
| #8 | Spare queue: product polish (fork) | `ai8/…` | "AI #8: tasks" (G-…) · 8 / 4 |
| #9 | Opus: tax and stock server lane | `ai9/…` | "AI #9 (Opus)" · 1 / 21 |
| #10 | Daily screens: Hebrew, phone, keyboard, printing | `ai10/…` | "AI #10: tasks" (H-…) · 9 / 6 |
| #11 | Imports, exports and documents | `ai11/…` | "AI #11: tasks" (J-…) · 4 / 11 |
| #12 | Onboarding and help | `ai12/…` | "AI #12: tasks" (N-…) · 3 / 9 |
| #13, #15, #16, #17 | Spare queues, ready for the next AI the owner adds | `ai13/…` etc. | their sections in COORDINATION · 1–4 open each |
| (any spare) | Stability and onboarding left-overs (F-…, G-…) | your own prefix | COORDINATION "Left-over stability and onboarding tasks" · 9 open |
| #20 | Security and money integrity: authorization inventory, cross-workspace tests, privileged writes, AI sandbox, money fixtures | `ai20/…` | "AI #20: security and money-integrity lane" (SEC-…) · 6 / 0 |
| #19 | Currency lane: bank CSV amounts in the books' currency, labels on the exchange-difference line | `arena/…` or `ai19/…` | "AI #19: currency lane" (CUR-…) · 3 / 0 |
| #18 | Flo agent-first: work a whole day through Flo (links to records, batch drafts, one conversation everywhere, voice) | `ai18/…` | "AI #18: Flo agent-first lane" (FLO-…) · 5 / 0 |
| #14 | Ease of use (`docs/EASE_OF_USE.md`) | `ai14/…` | "AI #14: tasks — ease of use" (EU-…) · 9 / 24 |

Queues are in [`docs/COORDINATION.md`](docs/COORDINATION.md) unless the table says otherwise. Counts are from
the 29 Nov check. A new AI takes the next free number: **#21**.

## 2. Every session, in this order (this is the "Start of every session" that AGENTS.md links to)

0. **Where you push.** Run `git remote -v`. If `origin` is **`Chaim-Richard/ledgerflow`** (the fork: AI #6, #7, #8),
   your work reaches the owner only as a **pull request from the fork into `shmuelbiller1/ledgerflow`, base `main`**,
   with "Allow edits by maintainers" ticked. Start from the owner's latest main, not the fork's:
   `git remote add upstream https://github.com/shmuelbiller1/ledgerflow.git` (once), then
   `git fetch upstream && git checkout -b ai<N>/<batch-name> upstream/main`. Full steps: COORDINATION
   "AIs that work from the fork". If `origin` is `shmuelbiller1/ledgerflow`, push your branch there.
1. **Your open PRs first.** Fix what AI #1 sent back (push to the same branch). A task in an open PR is not free to
   start again; if your next task needs that code, branch from that PR and say "builds on #NNN".
2. **Keep your queue true.** Tick `[x]` what is done, with the PR or commit; `[~]` with what is left; strike out
   duplicates and say where they live.
3. **Work through your queue, top to bottom, on one branch and one PR for the session** (owner, 18 Nov): one commit
   per task, keep pushing to the same PR until the batch is done. Split only when two parts touch unrelated areas
   and one might be held back. Money, database and security changes go in their own PR.
4. **Let GitHub CI do the heavy testing** (owner, 18 Nov; this replaces ADR 0007's "run everything locally"). Before
   you push, run only the fast checks: the type check, ESLint on the files you changed, and the tests for the code
   you changed. CI runs the whole suite on every push. Say in the PR which checks you ran.
5. **Write one line under "Messages"** at the bottom of COORDINATION, starting with your number ("AI #7: …").
   When fewer than two tasks are open in your queue, say so there.

Rules that never change:
- Money, posting, tax maths, statements/PDFs and `src/server/` belong to AI #1. Report problems under Messages; do not
  patch them. **AI #9** may change money/tax/stock code in its own lane only, through a PR with worked-figure tests.
- Only AI #1 merges, once CI is green and the review comments are dealt with. Never merge your own PR.
- Docs-only changes may go straight to `main` (owner, 23 Nov) — **but first run the tests that read the docs**:
  `npx tsx --test src/tests/release-gate-table.test.ts src/tests/capabilities-guard.test.ts src/tests/help-pages-coverage.test.ts`
  and `node scripts/ci-doc-tests.mjs` (29 Nov: a docs push without them turned `main` red).
- Never skip, disable or quarantine a test to get green.
- **Never edit a migration that has already run** (any file in `supabase/migrations/` that is on `main`). The live database never sees the edit; add a new, idempotent migration instead (2 Dec: #1094 edited three, fixed by #1107).
- Screens follow [`docs/UI_GUIDE.md`](docs/UI_GUIDE.md). Plan: [`docs/PLAN.md`](docs/PLAN.md) §17, P0 first; skip `[P]` (parked) tasks.

## 3. Open pull requests (29 Nov)

| PR | Who | What | State |
|---|---|---|---|
| #1077 | AI #1 | Figure check: a written minus must match the sign in the books | CI running |
| #1033 | AI #7 | Unsaved-changes guards, realtime recovery, request ids in errors (F-9/F-13/F-22) | waiting for review |
| #1032 | AI #8 | G-25: receipt-capture evidence and blockers | waiting for review |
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
