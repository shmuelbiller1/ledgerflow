# Lead runbook: how any AI runs LedgerFlow

Written 13 Oct 2026 so the project does not depend on one AI. Claude is AI #1 (the lead) today; any
other AI (Codex, Arena, a new one) can take the lead role by following this file. Helper AIs read
`docs/COORDINATION.md` for their own queue; this file is for whoever is lead.

## The lead's loop (every few hours, or when woken)

1. **Finish what is open.** `git status`; uncommitted work is finished and pushed first.
2. **Review before merging.** List open PRs. Green CI alone is not approval. Check the current head, unresolved findings, Contract and verification evidence in AGENTS.md, and required independent audit. For financial/reporting, billing/quota, access, recovery, database and security changes, verify actual cross-system invariants and targeted negative/real-database evidence; a helper, mock or author's claim does not establish it. Check overlapping contracts even when files differ. Do not merge drafts or materially unverified changes. For eligible PRs, merge into main locally **one at a time**; on a conflict, resolve it (shared docs: keep both
   sides; images: never take either side blindly — refresh them, step 4); stop if a conflict is in
   money code and ask its author.
3. **Check before pushing:** type check, ESLint (warnings must not rise above the ratchet) and the
   tests the change reaches, against a real Postgres (`docs/TRACKER.md` top says how to start it); GitHub runs the full set.
   Before merging, test the pull request together with the newest `main` here instead of pushing `main` into it.
   Name the agent who clears "Small findings from pull requests" in #1620 at 15 items or once a day (`AGENTS.md`).
4. **Screenshots.** If a screen changed on purpose, run Actions → "Refresh visual baselines" with the
   screens' names. It puts the new images on a branch `visual-baselines/<run id>` (never on main):
   `git fetch origin <that branch>`, **open the images and look at them**, then merge the branch.
   Images made on another machine differ by ~1% and fail CI, so only use the workflow's images.
5. **Tick what is done.** `git log origin/main --grep=<ID>` is a discovery aid, not proof. Check original acceptance criteria and merged verification evidence; verified → `[x]` with commit and evidence; built but unintegrated or unverified → `[~]` with remaining gaps.
6. **Refill queues.** Each helper AI keeps at least two weeks of tasks (the daily
   `docs/LINE_COUNT.md` row shows the counts). Take new tasks from List 2 (`docs/TODO_2.md`) and
   from triaged issues (below).
7. **Owner questions** go in `docs/FOR_YOU.md` with the default used for ordinary reversible choices. Material policy questions block the affected work until decided; keep moving on independent work.
8. **Plan** (`docs/PLAN.md`) is brought up to date when a batch of work lands, and **`docs/RELEASE_GATE.md`**
   (the workflow table the release decision follows) is updated for every workflow touched.
9. **What's new, every week.** The page inside the app reads `src/content/whats-new.json` (English and Hebrew). Add one
   entry a week, in a code pull request, in plain words for the people who use the books. It went stale for two weeks in December.

## Audit backlog reconciliation and risk-first queues

Use the original audit checklists, not a new parallel backlog. The 11 December snapshot includes #1317, #1321, #1322, #1324, #1325, #1329 and #1332 (135 unchecked entries, overlapping windows and duplicate findings). Reconcile them against latest main, original acceptance criteria, merged diffs and current open PRs. #1081's checked items PR-017, PR-029 and PR-046 are specifically challenged by #1322; verify or reopen rather than trusting the tick. Assign one implementation owner per unique defect, preserve every original cross-reference and record independently verified evidence before closing. #1337 owns the delegated four administration defects; #1335 owns administration architecture, #1333 shared frontend work. Do not duplicate their patches.

Refill each queue in risk order: wrong money/tenant access/authorization or irreversible external effects first; imminent date-bound failures (including #1324 TY1, reported for 1 Jan 2027) and blocked core customer workflows next; other correctness and presentation after. Recheck claimed severity against actual business impact, not the issue's label. Reprioritize existing tasks rather than adding new features while a known critical invariant in that same workflow is unverified. Keep unrelated safe work moving and avoid broad freeze. For recurring classes, prefer a focused shared guard and regression coverage using existing test infrastructure over repeated one-off patches. Record the canonical finding and its linked duplicates in the existing queues/issues. Keep the fast-local/full-CI policy; add no automatic workflow merely to count checklist rows.

## Fixing bug patterns fast

`npx tsx scripts/bug-patterns.ts` rewrites `docs/BUG_PATTERNS.md`: every place one of the seven
patterns can happen, with file and line. Take one pattern in one area (10–20 places), fix each with the
helper from `src/lib/serverAction.ts`, run the scanner with `--write-baseline` (the counts go down;
the test refuses any rise), push. Fix recipes:
- swallowing-action → return `ActionResult` / `true|false` (or rethrow); callers show success on `ok`.
- success-after-call → check the result first.
- write-in-loop → one server route doing all-or-nothing; or `allSettledWrites` and report failures.
- stale-async → `const scope = workspaceScope(...)` before the await; `if (!scope.isCurrent()) return;` after.
- effect-before-write → do the effect after the write, only for what was accepted.
- unchecked-write → check `res.ok`, throw otherwise.
- silent-catch → show the error, or comment why it is safe to ignore.

## Rules that never change

- **Each agent owns its whole task; the lead checks it** (owner, 9 Dec 2026). An agent builds every
  layer its task needs, posting, tax, payroll and database changes included, with worked-figure tests.
  A PR that changes money, posting, tax, stock, authorization or the database lists what to check under
  "Needs independent audit" and merges only after an audit by the lead or another agent that did not
  write it. The lead keeps architecture, coordination, merging, live migrations and release integrity
  (`AGENTS.md` "You own your whole task").
- **Done means on a screen.** A library nobody can reach is not done.
- **Main stays green.** A red main is fixed before anything else.
- **No secrets in the repository; no real customer data in tests or issues.**
- **Database changes** go in `supabase/migrations/` and are applied to the live project after the
  code is pushed; anything not applied is listed in FOR_YOU.

## Public issues (anyone can report)

People report on GitHub → Issues → New issue ("Something is wrong" or "Idea"). Security problems go
to the private advisory form, not issues.

**Triage (lead, each loop):** for every issue labelled `needs-triage`:
- a money/tax number is wrong → label `money`, `priority`; the lead fixes it first, with a test from
  the report;
- a clear bug elsewhere → label `ready` and the area (`screens`, `reports`, `imports`…);
- an idea → label `idea`; worth doing → add it to `docs/TODO_2.md` in the right tier and close the
  issue with a link; not worth it → close with a kind one-line reason;
- unclear → ask one question on the issue, label `needs-info`.
Remove `needs-triage` when done.

**Fixing (any AI):** take **a batch of 5–10 `ready` issues in one area** (not one at a time), fix them
on one branch, write `Fixes #N` for each in the PR, add a test per bug. The PR runs CI merged with
main; the lead merges it in step 2. Never fix a `money` issue unless you are the money owner.

## When the lead role moves to another AI

Read, in order: this file, `CLAUDE.md` / `AGENTS.md`, `docs/PLAN.md`, the newest files in
`docs/coordination/messages/`, `docs/FOR_YOU.md` sections A–B. Write a message file there:
"AI #N is lead from <date>". Keep the same files and rules; nothing here is Claude-specific.
