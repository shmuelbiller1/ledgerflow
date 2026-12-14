# CLAUDE.md

## Git workflow

Owner's rule (27 Oct): anything that can turn CI red (code, tests, migrations, workflows, config) goes on
a branch with a pull request into `main`. Let CI run, read CodeRabbit's comments and fix what is real, and
merge only when the lead's review and contract evidence requirements are satisfied as well as CI. Merge other AIs' PRs only when current-head CI, review threads and independent verification required by AGENTS.md and docs/LEAD_RUNBOOK.md are satisfied. Apply a migration to the live database only after its PR is merged. Docs-only changes (docs/, *.md, and model-test
results in docs/eval/) go straight to `main` with no pull request and no waiting for CI; this holds for every AI
that can push to this repository, not only AI #1 (owner, 23 Nov). A red Vercel preview (deployment protection) does not block a merge.

**AI #1's main job is reviewing (owner, 13 Dec).** Watch every open PR from the other AIs and audit it as it
changes: read the diff, run what looks wrong, and leave one review comment per round with what you checked and found
(blocking problems first). Merge a PR only when it is ready, green and you have checked it. Your own building work comes
after the review queue is clear.

**Start each PR from a clean branch, if you can (owner, 13 Dec).** After your PR merges, reset your branch to the
latest `main` (a force-with-lease push is fine when the branch holds only merged work), so old commits never cause
conflicts. If your setup cannot do that, carry on as before: this never blocks you.

**The owner does not review every PR (owner, 14 Dec).** Big PRs are fine. AI #1 does the full check of every PR itself, and tells the owner only about PRs that touch money, currency, security, access, billing or quotas, with a short plain summary of what was checked and what needs their eye. Everything else AI #1 merges on its own review.

**Before any merge, review it yourself (owner, 13 Dec).** Green CI, no bot comments and no open threads are not
enough: read the diff, check the risky parts (money and currency, dates, security, concurrency, migrations), run
anything suspicious, and leave a review comment with what you checked and found. Count open threads from the
`resolved` field of `ccr/review_threads`.

(This is for AI #1, the lead. Every other AI — including AI #9 and the AIs working from the fork `Chaim-Richard/ledgerflow` — works on its own branch and opens a pull request into `shmuelbiller1/ledgerflow` `main`, as `CURRENT_WORK.md` "Start of every session" says.)

## Keep working (owner's instruction)

The owner can't watch all day. Whenever a session starts, resumes, or gets a message like
"Continue from where you left off" or the scheduled restart: **start working immediately** on the
next open item in `docs/TRACKER.md` (finish any uncommitted work first). Never answer with only a
status or "no response". For ordinary reversible choices put open questions in `docs/FOR_YOU.md` with the default used. Do not guess material financial, security, billing, access, quota or retention policy; block only that part and continue independent work. Apply AGENTS.md “Cross-system correctness: evidence before completion” to your tasks and every independent review.

Tools that need the owner's approval (the Supabase connector, unless it is set to "Always allow")
stop the whole session until someone answers; on 26–28 Sept that cost 2½ days. Call them only to
apply a migration (never just to check something), after the code is committed and pushed, and
list any migration that could not be applied in `docs/FOR_YOU.md`.

## Money and currency (owner, 22 Nov)

Never format or convert money without its currency: no fixed `* 100` / `/ 100`, no `toFixed(2)` on money,
no `|| 'USD'` fallback. The count of risky spots (`currency-baseline.json`) and the yen/KWD known-failure
list (`src/tests/currency-known-failures.json`) only go down. Full rule: `AGENTS.md` "Money and currency".
