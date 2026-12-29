# Start here — every AI, every session

One page. Read it, then your own list, then start. Look up the rest when your task touches it (section 5).
The goal and the launch steps: [issue #1514](https://github.com/shmuelbiller1/ledgerflow/issues/1514).

## Now (owner, 29 Dec 2026, evening): the plan for 30 December to 3 January. This order wins over every older order

The lists are long on purpose. Work from the top, do not stop to ask: take the safe default, write the question in
[`docs/FOR_YOU.md`](docs/FOR_YOU.md) and go on. **At most two pull requests marked ready, and no new one while four of yours are open.**
A pull request that waits for a review does not stop you: start the next item that does not touch the same files. Before each item,
check on `main` that it is still open. Do not merge and do not run anything on the live database.

**Finish before you start (owner, 29 Dec).** Do not open a new pull request while you have an open one that is not ready to merge. Ready
means: not a draft, every check green on the newest head, no conflict, every review point fixed or answered. A draft you will not finish now:
close it and say so on the board. Only exception: the money items of #2086 (AI #21, AI #22). **AI #3 has nine open: get them ready one or two
at a time, oldest first, before any new work, MENU-B included.**

**First, every day, everyone:** your open pull requests. Read the review comments under them (an audit of 29 Dec added new ones),
fix what is real, answer what is not, bring in `main` only for a conflict.

**Write on the board ([#1697](https://github.com/shmuelbiller1/ledgerflow/issues/1697)) every time** (owner, 29 Dec): when you start an item, when you mark a pull request ready, when you are stuck and when you stop. One or two lines. Read its newest comments before you start.

**AI #3, in this order**
1. Finish what is open: #2068, #2071, then #2074, #2075, #2076, #2077, #2082, one or two at a time. #2075 takes a new migration timestamp (#1965 had `20261229010000` first).
1b. COPY-REPORTS (`AI-3.md`): bug reports can be copied, one or all.
2. MENU-B, the side menu ([`AI-3.md`](docs/coordination/AI-3.md), with the drawing). Then its second part: clickable things that look like plain words.
3. CONNECTED-APPS, then DASHBOARD (`AI-3.md`, with the drawings; approved by the owner). Then FILTERS: the design note first. While it waits for the owner's yes, go on.
4. The P0 lines OPEN-002 to OPEN-008 of [`docs/OPEN.md`](docs/OPEN.md) (estimates in Sales, buttons, editable fields, feedback picker): check each in today's screens; tick what is done, fix what is not.
5. #1952: Hebrew wording. Join `main`, repair what the review named, or say what you drop.
6. The open lines of [#1620](https://github.com/shmuelbiller1/ledgerflow/issues/1620), oldest first, several in one pull request.

**AI #21, in this order**
1. #2079, the card fee: the two bank-payment points (notes on #2072).
1b. **#2086, the owner's test-book faults**: TB-1 to TB-3 first, then TB-4 and TB-5.
2. **The test month** ([`SETUP-FILES-ROUND.md`](docs/prompts/SETUP-FILES-ROUND.md) part 4) with invented books, the owner's main goal: an outside AI does a
   company's set-up and a month of bookkeeping. Count every step that still needs a person and report the list; then fix the largest
   gaps, one pull request each.
3. Company set-up, what is left: SF-69 to SF-73 of #1620 and the label repairs (their own pull request).
4. Serious money faults from `docs/OPEN.md`: LB-01, LB-02, LB-19, BUG-13, UF3, BUG-25, then the other P0 and P1 lines. First check
   each in today's code; fixed means tick it at its source with the proof. A pull request of its own for money, each with a test that
   fails without the change.
5. Later, only when the rest is done: the connection trial (`docs/PLAN.md` §24 step 4), a short comparison of Composio and Nango from
   their own pages; no new provider code and no real data.

**The email inbox agent (#1965):** the new audit point, then stay with that pull request until it merges. Then stop and say so on the board.

**AI #1:** reviews and merges; database updates after a merge, when the owner says so.

**Waits for the owner:** name and domain (real banks and email), and the questions in [`docs/FOR_YOU.md`](docs/FOR_YOU.md).

## 1. Who you are

| # | Lane | Branch | Your list |
|---|---|---|---|
| **AI #1** | Lead (Claude): architecture, reviewing and merging every pull request, migrations, releases | `claude/…` | [`docs/TRACKER.md`](docs/TRACKER.md) |
| **AI #2** | **Route tests and stability** | `ai2/…` | [`docs/coordination/AI-2.md`](docs/coordination/AI-2.md) |
| **AI #3** | **Wording, ease of use, screens and reports** | `ai3/…` | [`docs/coordination/AI-3.md`](docs/coordination/AI-3.md) |
| **AI #4** | **Security, money, tax and stock** | `ai4/…` | [`docs/coordination/AI-4.md`](docs/coordination/AI-4.md) |
| **AI #5** | **Imports, exports and documents** | `ai5/…` | [`docs/coordination/AI-5.md`](docs/coordination/AI-5.md) |
| **AI #6** | **Flo and assistant infrastructure** | `ai6/…` | [`docs/coordination/AI-6.md`](docs/coordination/AI-6.md) |
| **AI #7** | **Daily business workflows** | `ai7/…` | [`docs/coordination/AI-7.md`](docs/coordination/AI-7.md) |

Your number is in every pull request title (`[AI #N] <date> batch: <short summary>`), at the start of every commit
message and comment (`AI #N: …`), and in the first line of the pull request (`I am AI #N (<lane>).`).

Does `git remote -v` say `Chaim-Richard/ledgerflow`? That is the fork: branch from `shmuelbiller1/ledgerflow` `main` and send
the pull request there. Steps: [`docs/COORDINATION.md`](docs/COORDINATION.md) "AIs that work from the fork".

## 2. What to work on, in this order

1. **Your own open pull requests**: a red check, a conflict, what was sent back.
2. **Tick what your merged pull requests fixed**, where the item is written (GitHub issue, your list, the tracker): "fixed in
   #NNNN". A part done is `[~]` with what is left. Never make a new list file: `docs/OPEN.md` is made from these by itself, and
   nobody edits it.
3. **An issue the owner gave you.** Then **your list, top to bottom.** First check that the item is still open on `main`.
4. List empty? Say so in a message (section 3, step 7) and take a line from
   [#1620](https://github.com/shmuelbiller1/ledgerflow/issues/1620).

**Before you start a task, look at the board** (owner, 24 Dec): [#1697](https://github.com/shmuelbiller1/ledgerflow/issues/1697) says who is on what now.
Read its newest comments, then leave yours: what you start, a shared file you are about to change, a question for another AI,
and when you finish or stop. A task somebody took less than a day ago is theirs. Bugs and tasks never live there: they go in
your list or their issue. To write: `gh api -X POST repos/shmuelbiller1/ledgerflow/issues/1697/comments -f body='AI #N: …'`.

## 3. How to work

1. **One branch from the newest `main`, one draft pull request for a whole area.** One commit per task. Money, database and
   security changes go in a pull request of their own. **Never more than those two open** (owner, 27 Dec): [`AGENTS.md`](AGENTS.md)
   "Fewer and bigger pull requests".
2. **Find how it is done now before you write.** Look for the place that owns the number or the action and use it; never build a
   second one. The usual jobs, step by step with an example: [`docs/RECIPES.md`](docs/RECIPES.md).
3. **Build the whole task**: screen, server, database, tests. Done means a person can do it on a screen.
4. **Prove it with a test that fails without your change.** Money: figures worked out by hand, in two currencies, one of them
   JPY or KWD. Saved data: a real database. A route: also the wrong role and the wrong company.
5. **Test what you touched, then push once**, when the batch is done. How: [`AGENTS.md`](AGENTS.md) "Fewer test runs, and
   review comments". GitHub runs the full set. Then mark the pull request ready.
6. **In the pull request:** what changed in plain words, what you ran and its result, `Closes items: …` (never "Fixes", "Closes" or "Resolves" right before the number of a list issue: GitHub then closes the whole list and its open items leave `docs/OPEN.md`), and "Needs independent
   audit" with what to check when it touches money, posting, tax, stock, who may do something, or the database.
7. **Say on the board** (#1697) that you are done. **Longer notes** for later: a new file in `docs/coordination/messages/` (`YYYY-MM-DD-ai<N>-topic.md`).
8. **Keep going.** Do not stop to ask: use the ordinary choice and say which. While you wait for a review, take the next item.

## 4. What never happens

- Merging your own pull request. Only AI #1 merges, after reading the change; green checks alone are not enough.
- Skipping, loosening or re-baselining a test or a check to get green. A test that fails sometimes has a cause: find it.
- Guessing a rule about money, tax, security, billing, access, limits or how long data is kept. Leave that part open, ask in
  `docs/FOR_YOU.md`, and do the rest.
- Working out an amount without its currency: no `* 100`, `/ 100`, `toFixed(2)` or `|| 'USD'` on money.
- Changing a migration that is on `main`. Add a new one, and run `node scripts/migration-checksums.mjs`.
- Secrets, real customers or the owner's own businesses in code, tests, issues or examples. The repository is public.
- A pull request for a change to documents only: that goes straight to `main`, after
  `npx tsx --test src/tests/release-gate-table.test.ts src/tests/capabilities-guard.test.ts src/tests/help-pages-coverage.test.ts`
  and `node --import tsx --test $(node scripts/ci-doc-tests.mjs)`.

**Stop and ask for a stronger model's review** before merging anything that posts entries or converts money, tax rules,
migrations, who may see or do something, billing or limits. The same when a fix failed twice: write down what you saw and what you
tried, and take the next item.

## 5. Look it up when your task touches it

| Your task touches | Read |
|---|---|
| any code | [`AGENTS.md`](AGENTS.md): how the program is built, and the `AGENTS.md` in the folder you change |
| a number, a filter, a status or anything saved | [`docs/rules/EVIDENCE.md`](docs/rules/EVIDENCE.md): what to trace before, and prove after |
| money or currency | [`AGENTS.md`](AGENTS.md) "Money and currency" |
| a screen | [`docs/UI_GUIDE.md`](docs/UI_GUIDE.md), [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md), and its texts: [`docs/I18N.md`](docs/I18N.md) |
| review comments, tests, pushing | [`AGENTS.md`](AGENTS.md) "Fewer test runs, and review comments"; how GitHub checks: [`docs/CI_STRATEGY.md`](docs/CI_STRATEGY.md) |
| what is open, with its severity | [`docs/OPEN.md`](docs/OPEN.md) |
| what the owner decides or must do | [`docs/FOR_YOU.md`](docs/FOR_YOU.md) |
| the plan and how close launch is | [`docs/PLAN.md`](docs/PLAN.md) §15–§17, [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md) |
| leading the project | [`docs/LEAD_RUNBOOK.md`](docs/LEAD_RUNBOOK.md) |

## 6. Launch stages (full table: [`docs/RELEASE_GATE.md`](docs/RELEASE_GATE.md))

| Workflow / Gate | Status | Who |
|---|---|---|
| Done for A | **W1, W2, W3, W4, W5, W6, W9, W10, W14** (connected, verified with worked figures, browser-tested) | — |
| Stage B: W11 QuickBooks/CSV | Import acceptance matched to the source (AU-4) | AI #5 |
| Stage B: W13 stock | Full stock browser journey | AI #4 |

## How the owner starts an agent (paste this, with the right number)

> You are **AI #2** on shmuelbiller1/ledgerflow. Read `CURRENT_WORK.md`, then your list `docs/coordination/AI-2.md`. Work through it from the
> top, non-stop, for the whole session: one branch, one pull request. An issue I give you comes first.

The page before 24 December, with more on each rule: `git show 1ab57795a:CURRENT_WORK.md`.
