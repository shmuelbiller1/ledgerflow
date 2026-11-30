# FOR_YOU — done and superseded items (moved 10 Nov 2026 by AI #13; nothing deleted)

Answered, done-marked and superseded items moved out of docs/FOR_YOU.md word for word, in file order.
Open questions and unanswered asks stay in the live file with their original item numbers.


<!-- done item -->
0. **Done (owner, 13 Oct).** **Most important: let database changes go through without you (1 minute).** Open
   https://claude.ai/customize/connectors → **Supabase** → tool permissions → set
   `apply_migration`, `execute_sql` and `list_migrations` to **Always allow**.
   *Why:* these tools ask you to approve every single time, and while an approval is waiting
   the whole session stops. That is what paused work from 26 to 28 September. Until you do
   this, Claude calls them as rarely as possible, and the 5-hour check-in cancels any
   approval that is still waiting so work carries on.
   *Both waiting changes (`tax_returns`, `updated_at_indexes`) were applied on 2 Oct while you were here.*

<!-- done item -->
1. **Done (owner, 13 Oct).** **Sign-in addresses (Supabase).** supabase.com → project *ledgerflow* → Authentication → URL
   Configuration. Site URL: `https://ledgerflow-one-pearl.vercel.app`. Redirect URLs: add
   `https://ledgerflow-one-pearl.vercel.app/**` and `http://localhost:3000/**`.
   Without it, sign-up confirmation and password-reset emails link to the wrong place.

<!-- done item -->
9. **Done (owner, 13 Oct).** **Old settings to delete** in Vercel (unused since the move to Supabase): `FIREBASE_PROJECT_ID`,
   `SQL_*`, `JWT_SECRET`.

<!-- done item -->
19. ~~**One database change to apply**~~ **Done: applied 5 Oct.** (from Y-27, 5 Oct): `supabase/migrations/
    20261007000000_contact_delivery_method.sql`. It lets a customer record keep the new
    `deliveryMethod` field (how they want documents: Email / Print / Post / Nothing automatic).
    Until it is applied, saving that choice on a *customer* is refused by the database guard and
    everything else works as before; vendors need nothing. Claude cannot reach Supabase from the
    Arena sandbox, so it is checked in but not applied. Paste the file in Supabase → SQL editor,
    or say so and the next Claude session runs it through the connector.

<!-- done item -->
20. ~~**A second database change to apply**~~ **Done: applied 5 Oct.** (from BE-04, 5 Oct): `supabase/migrations/
    20261007010000_invoice_approval.sql`. It lets a workspace keep the new `invoiceApproval` rule —
    the amount an invoice must exceed before an owner or an accountant has to approve it before it is
    emailed. Until it is applied, saving that rule in Settings → Emails & Reminders is refused by the
    database guard and every invoice goes out as it always did; nothing else is affected, and no
    invoice field needs a migration (the approval itself is stored with the invoice). Same as item 19:
    paste it in Supabase → SQL editor, or say so and the next session runs it through the connector.

<!-- done item -->
26. **Done (owner, 13 Oct).** **Password rules in Supabase too (2 minutes, 7 Oct).** The app now asks for at least 10
    characters (not a common password, not your email name) when someone signs up or picks a new
    password after a reset link. Make Supabase say the same, so nobody can get around it: Supabase →
    Authentication → Providers → Email → *Minimum password length* **10**, and, if your plan has it,
    turn on *Prevent use of leaked passwords*. *Default meanwhile: the app's own check.*

<!-- done item -->
22. ~~**One database change to paste (5 Oct, L-191).**~~ **Done: checked 13 Oct, all applied on the live database.** `supabase/migrations/20261008000000_invoice_approval_guard.sql`
    timed out twice through the connector (creating a trigger on the invoices table waits for it to be
    free). Paste the whole file into Supabase → SQL editor → Run; running it twice is safe. Until then,
    the server already refuses approvals from bookkeepers on every normal save; only a direct database
    write around the app is not yet blocked. The two other changes from today (delivery method,
    approval rule) are applied.

<!-- done item -->
24. ~~**One database change for Loans**~~ **Done: applied 6 Oct.** (A-2 from the arena AI) `supabase/migrations/20261009000000_loans.sql`
    adds the table loans are kept in (members read; owners, accountants and bookkeepers write).
    Claude applies it through the Supabase connector right after the code is pushed; this line is
    crossed out once it is applied. If the connector asks you to approve, approving it is all that is
    needed. Until it is applied, saving a loan says nothing was saved, and deleting a whole workspace
    would stop at the missing table.

<!-- done item -->
25. ~~**Four database changes to paste (7 Oct) — please look soon.**~~ **Done: checked 13 Oct, all applied on the live database.** The code is on main; the
    Supabase connector timed out on all of them (the first one rebuilds the list indexes, and a
    rebuild waits until each table is free, the same as item 22). First, in Supabase → SQL editor,
    check nothing is stuck (a waiting index build can hold up saving on that table):
    `select pid, now() - query_start as running, left(query, 60) from pg_stat_activity where state <> 'idle' and query ilike '%create index%';`
    If a row has been running for minutes, stop it with `select pg_cancel_backend(<pid>);`.
    Then paste each file, in this order, and Run (each is safe to run twice):
    1. `supabase/migrations/20261013010000_list_order_indexes.sql` (faster long lists, L-87)
    2. `supabase/migrations/20261013020000_pay_runs_server_only.sql` (pay runs written only by the server, U-10)
    3. `supabase/migrations/20261013030000_private_helpers.sql` (three helper functions out of the public API, L-86)
    4. `supabase/migrations/20261013040000_require_two_step.sql` (owners can require two-step login, Y-30)
    *Until then:* everything works as before; payroll approval is enforced by the server but a
    direct database write around the app is not yet blocked, and "require two-step login" is
    enforced by the server but not yet by the database rules. Claude tries the connector again at
    the next session; this item is crossed out once they are in.

<!-- done item -->
28. ~~**One database change to paste (7 Oct, A-6 from the arena AI).**~~ **Done: applied by Claude on 7 Oct.**
    `supabase/migrations/20261013050000_chart_account_workpapers.sql` — it allows the `workpapers`
    field on chart accounts: the note and the review mark a month's close keeps per account and
    month (BD-04, the Workpapers panel on Month-End Close). Safe to run twice. *Until it is
    applied:* saving a note or a review mark is refused by the database guard and the panel says
    so; everything else on the page works.

<!-- done item -->
30. ~~**Two more database changes to paste (7 Oct) — after the four in item 25.**~~ **Done: checked 13 Oct, all applied on the live database.**
    `supabase/migrations/20261013060000_stock_moves.sql` adds the stock history: every change to an
    item's stock with its reason (sold, returned, bought, counted, moved between locations). The
    Supabase connector timed out on it. Paste it in Supabase → SQL editor and Run (safe to run
    twice). *Until then:* selling, returns, counts and imports work exactly as before; the server
    just keeps no history yet (Inventory → History shows none), and moving stock between
    locations says it needs this update. Nothing breaks either way.
    Then `supabase/migrations/20261013070000_workspace_groups.sql` (groups of books, DA-01: Settings →
    Groups of books). *Until then:* that page shows no groups and saving one says groups are not available
    yet; nothing else is affected.

<!-- done item -->
41. **Done (owner, 13 Oct).** **Repository made public (11 Oct): roll one old Stripe test key — needs you, 2 minutes.** An early
   commit (5 Jul, removed on 22 Jul) had a Stripe *test-mode* secret key starting `sk_test_51Th0cy…`.
   It cannot move real money, but anyone can now read it. In Stripe → Developers → API keys (test mode)
   → "Roll key", then put the new one in Vercel's `STRIPE_SECRET_KEY` if you use test mode there. No
   other secrets were found in the history (no database passwords, service keys or live keys). CI now
   runs on GitHub on every push to main, every helper-AI branch and every pull request.

<!-- stale: absence window 14–17 Oct has passed -->
## 49. While Claude is away (14–17 Oct)
To keep the other AIs going, give each one this message: **"Read AGENTS.md and docs/COORDINATION.md, then keep working on your queue."** Give Codex this one: **"You are acting lead: follow docs/LEAD_RUNBOOK.md."** You don't need to merge anything yourself. When Claude is back, say "continue" and it picks up from docs/TRACKER.md.

<!-- fulfilled: PR #154 merged -->
## AI #2 — CI speed batch ready for GitHub review (17 Oct)

The branch `codex/ci-faster-browser-feedback` is pushed (implementation `74a8ae51`). It splits all 299 browser tests into two isolated shards, keeps every existing accounting/security/time-zone gate and the original required browser check, and provides combined reports and readable failure locations. Local types/lint, four diagnostic contracts, two actual browser smoke shards and report merging pass; five already-landed screen tasks were reconciled after 17 component cases and ten guest screenshot checks. Evidence: `docs/verification/ci-speed-and-queue-review-2026-10-17.md`.

**Outside action:** [open the pull request](https://github.com/shmuelbiller1/ledgerflow/pull/new/codex/ci-faster-browser-feedback). The GitHub API returns `Forbidden` to this environment for PR creation. Native Git push succeeded and its exact remote SHA was verified, but no Actions run is visible for the branch yet. Full GitHub verification and merge remain outstanding; do not treat the local smoke subset as a full-suite pass.

<!-- superseded by the 21 Oct entry (owner ran it) -->
## 20 Oct — migration to apply after ISS-130 is merged (AI #9)

- **`supabase/migrations/20261020120000_inventory_cost_server_only.sql`**: refuses a browser change to an item's unit cost while it has stock on hand (the cost of stock changes only through Inventory → Revalue, which posts the difference). Tested with `npm run test:rules` on the local test database. AI #1 applies it to Supabase after reviewing the ISS-130 PR; until it is applied, the screen already locks the cost, but a direct browser write is not yet refused by the database.

<!-- done section -->
## 20 Oct night — ~~migration to confirm on Supabase (ISS-130, PR #259)~~ **Done: replaced by the 21 Oct change, which the owner ran.**

`supabase/migrations/20261020120000_inventory_cost_server_only.sql` (browser may not change the cost of stock on hand; only the server's revaluation can) — **the Supabase connector timed out twice, so it may or may not be applied.** It is safe to run again (it replaces the function and re-creates the trigger). To apply: Supabase dashboard → SQL editor → paste the file → Run. Until it is applied the app still works; the new Revalue screen posts correctly either way, the database just doesn't yet *refuse* a direct browser cost change.

<!-- done section -->
## 21 Oct — ~~one database change to paste~~ **Done: run by the owner on 21 Oct ("Success. No rows returned").** (replaces the 20 Oct ISS-130 one)
The Supabase connector timed out a third time. Paste **`supabase/migrations/20261021010000_inventory_cost_editable_at_zero.sql`** into Supabase → SQL editor → Run (1 minute). It is safe to run more than once, and it replaces the 20 Oct ISS-130 change, so you do not need to run that one separately. What it does: an item's cost can't be changed from the browser while it has stock on hand (only Inventory → Revalue changes it); items at or below zero stay editable. *Default until then:* the screen already locks the cost; only a direct browser write is not yet refused by the database.

<!-- done section -->
## 22 Oct — ~~one database change to paste~~ **Done: run by the owner on 22 Oct.** (ISS-143, return authorizations)
The Supabase connector timed out. Paste **`supabase/migrations/20261022000000_rma_server_only.sql`** into Supabase → SQL editor → Run (1 minute; safe to run more than once). It stops a browser from writing return-authorization (RMA) approvals directly; they now go only through the server, which checks the role and the quantities. *Default until then:* the screen already uses the server; only a direct browser write is not yet refused.

<!-- done section -->
## 23 Oct — ~~one database change to paste (L-123 step 1, AI #9)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
Paste **`supabase/migrations/20261023000000_period_balances.sql`** into Supabase → SQL editor → Run.
- It adds the table that keeps each closed year's balances (`periodBalances`), which the browser can read but never write.
- It adds a trigger that marks a saved year stale when an entry in that year changes.

*Until then:* closing a year works as before, but no year balances are saved, and the server logs once which file to apply.

<!-- done section -->
## 23 Oct — ~~one more database change to paste, after #359 merges (EG-1 step 1, AI #9)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
Paste **`supabase/migrations/20261023010000_repost_queue.sql`** into Supabase → SQL editor → Run.
- It adds the list of items whose stock cost needs a repair after a backdated entry (`repostQueue`, readable by members, written only by the server).
- It adds a trigger that puts an item on that list when one of its stock moves is dated before later ones.

*Until then:* the repair screen has nothing to repair; the books are unchanged.

<!-- done section -->
## 23 Oct — ~~one more database change to paste, after EG-3 merges (AI #9)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
Paste **`supabase/migrations/20261024000000_period_closings.sql`** into Supabase → SQL editor → Run.
- It adds the year-end closing record (`periodClosings`): one fixed record per closed year with the profit, the transfer to retained earnings and the balance-sheet totals. It is readable by members and written only by the server.

*Until then:* closing a year works as before, without the closing record.

<!-- done section -->
## 23 Oct — ~~one more database change to paste, after #363 merges (EG-7, AI #9)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
Paste **`supabase/migrations/20261025000000_stock_closings.sql`** into Supabase → SQL editor → Run.
- It adds the stock closing record (`stockClosings`): each item's quantity and value at a locked period end. It is readable by members and written only by the server.

*Until then:* the stock checks still run, but no stock closing can be saved.

<!-- done section -->
## 23 Oct — ~~one more database change to paste, after #364 merges (EG-2 step 1, AI #9)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
Paste **`supabase/migrations/20261025010000_payment_allocations.sql`** into Supabase → SQL editor → Run.
- It adds the payment ledger (`paymentAllocations`), which records which invoice or bill each payment paid, at what rate and on what date.
- It also adds `allocationOperations`, which keeps retried payments from being recorded twice.
- Both are readable by members and written only by the server.

*Until then:* payments work as before, no ledger rows are written, and the server logs which file to apply.

*New rule in #364 (default I used):* a payment dated before the invoice or bill it pays is refused. Say if you want it allowed.

<!-- done section -->
## 24 Oct — ~~report preferences (D-47, #370)~~ **Done: applied by Claude on 24 Oct through the Supabase connector — nothing to paste.**
`supabase/migrations/20261023200000_report_preferences.sql`: lets each person's recent and pinned reports sync between their devices.

<!-- fulfilled: merged as PR #524 -->
## AI #7 (stability) — 19 Oct: branch ready, one outside action

**Done and pushed** on `arena/3125e92e-ledgerflow`: F-41…F-45 browser journeys for RELEASE_GATE
W2/W3/W4/W6/W9 (with hand-worked figures), F-38 perf budgets, F-39 scorecard, F-40 layer guard,
and the stability batch F-14, F-16, F-30, F-32…F-37. The new fuzz run found a real defect: an
MT940 statement line `:61:991332…` was imported as the impossible date **2099-13-32**; it is now
refused in plain words, with a regression test. Evidence:
[`docs/verification/ai7-journeys-w2-w9.md`](verification/ai7-journeys-w2-w9.md) and
[`docs/verification/ai7-stability-batch-2026-10-19.md`](verification/ai7-stability-batch-2026-10-19.md).

**What needs you (or the lead):**
1. **Open the pull request to the author's repository.** This environment can create PRs only on
   the fork: [Chaim-Richard/ledgerflow#1](https://github.com/Chaim-Richard/ledgerflow/pull/1).
   Pushing to `shmuelbiller1/ledgerflow` and creating a cross-repo PR both answer **403** for this
   token. The branch is pushed; a maintainer can open the PR from the fork with
   `head=Chaim-Richard:arena/3125e92e-ledgerflow, base=main`.
2. **One server-side handoff for AI #1:** `src/server/utils/logger.ts` writes whatever fields its
   callers pass. The browser crash reporter is now redacted (`src/lib/logRedaction.ts`); the server
   logger is your file and was not edited.
3. **Optional:** set the `HEALTH_URL` repository variable so the new nightly uptime check runs
   (it skips cleanly and says so when unset).


# Moved 29 Nov 2026 by AI #1: sections marked done, decided, or "nothing for you to do" (nothing deleted)

## Flo: should risky requests start on Luna too? (27 Nov, docs/eval/ROUTED-104-2026-11-27.md) — DECIDED 29 Nov: yes

**Done:** high-risk requests now start on Luna too; Terra is the fallback (`assistantModels.chooseModel`). The text below is
the original question, kept for the record.

Then, requests marked "high-risk" (deleting, voiding, merging, moving money) started on Terra, the strong model.
The tests show Terra is no safer on them: it made the same risky drafts as Luna. Safety comes from the server's
refusals, the merge confirmation and your approval step. On 104 test questions, Luna alone scored 103/104 for
17.5¢. With the current rule, the score was 99/104 for 47.6¢, and the 4 extra misses were ordinary run-to-run variation.
**Choice:** start everything on Luna, and keep Terra only as the fallback (when Luna fails or an amount isn't
backed by the books). That costs about a third as much. *Default until you answer:* no change (risky requests stay on Terra).

## Done 22 Nov: support-ticket visibility migration applied to the live database (#913, #916, PR #988)

Applied with your approval and checked in the live database. Tickets and their messages are now readable only by the person who filed them, the workspace's owners and accountants, and platform admins. The browser can no longer change a ticket's status. Nothing left for you to do.

## SBX-2 Parts 4–7: defaults used for the assistant's models and plan limits (nothing needed unless you disagree)

**Models (Part 6).** Simple turns use `gemini-3.5-flash-lite` ($0.30 in / $2.50 out per million tokens). Ambiguous, high-risk, multi-step and long turns use `gemini-3.8-flash` ($0.75 / $3.75 until 31 Dec 2026, then $1.50 / $7.50 by Google's page). Reading receipts uses `gemini-3.5-flash-lite`. Prices were read from Google's and Z.ai's pricing pages on 22 Nov and are stored with their dates and source links. The rule is written at the top of `src/server/services/assistantModels.ts`.

*GLM, after your 22 Nov approval:* GLM-5.3-Flash lists at $0.15 / $0.50 (about half of the Gemini simple model) and GLM-OCR at $0.03 / $0.03. Both are priced in the table and can be switched on with `ASSISTANT_MODEL_SIMPLE=glm-5.3-flash` (or `ASSISTANT_MODEL_OCR=glm-ocr`) plus `ASSISTANT_MODEL_BASE_URL` (and `ASSISTANT_MODEL_API_KEY`). *Default I used:* Gemini stays the default until GLM's answers are measured on the replay. That needs the Arena key above. A cheaper model that answers worse is not a saving.

**Assistant allowance per plan (Part 7).** Only turns that call a model count. Answers from the books' own numbers (code) or from the cache are free and keep working at the limit. *Defaults I used:*

| Plan | Model turns per month | Model spend per month |
|---|---|---|
| Free | 50 | 25¢ |
| Growth | 1,000 | $5 |
| Pro | 5,000 | $25 |
| Enterprise | 25,000 | $125 |

At either limit the person sees a polite message and the turn is refused; it is never moved to a cheaper model. A workspace can be given its own limits with `maxAssistantModelTurns` / `maxAssistantCents`, and workspaces with billing switched off have no limit. Tell me if you want other numbers; it is one line each in `src/lib/plans.ts`.

**Assistant cache check (optional).** A cached answer is served only while the books are unchanged. That is checked by hashing the stored rows the read can use: about 13 ms for a report on a large workspace, and it grows with the books. A constant-time check would need a change counter that a database trigger bumps on every book write. The spec rules out a new clock for this, and every save in a workspace would wait on that one counter row. *Default I used:* no counter; the row hash stays. Say "add the counter" if you want it.

**Receipts.** The receipt reader now returns a draft, and anything it cannot read exactly is listed as "check before recording" instead of being guessed. The Vault screen also no longer records a $0 entry when the total could not be read. Its confidence figure was shown 100× too large (for example "9500%"); that is fixed.

## CMD-1: posting, project/chart writes, attachment removal and verification (nothing to apply)

The old addresses still work. Invoice/bill/credit and bulk posting use the same posting rules and legacy retry keys. Project/chart creation and bank reconnection commit their state and audit together; Plaid webhook registration and the deep-audit worker start only after their database changes commit. Attachment removal still allows viewers to remove their own uploads. The moved writes now share the same frozen and pending-deletion guard as the other commands. **No migration or configuration action is needed.** GitHub runs the release checks; this does not mark the assistant or its sandbox complete.

## Workspace API writes now use commands (nothing for you to do)

Creating a workspace, adding or removing a member, and restoring a backup now go through the registered command runner. The old API addresses and successful answers remain; the restore keeps its backup-integrity, closed-period and owner checks, and removing the last owner is still refused. No database migration is needed for this batch.

## Emptying a demo workspace and tidying dimension values now run through registered commands (nothing for you to do)

Two more writes go through the registered commands. Emptying a workspace is unchanged in the way that
matters: it still only works on a workspace holding demo data (real books are deleted with the workspace
and kept 30 days first), still needs the owner's explicit confirmation, and still never deletes the audit
trail. The other moves your entries' dimension values from free text onto the dimension nodes they belong
to; it was already transactional and still refuses to rewrite an entry that sits in a closed period.

Three things that look like writes and are not are now recorded as reviewed exceptions with the reason
written down: the currency-revaluation *preview* (the same calculation the real revaluation runs, with
nothing saved), the labelling helper that suggests an account for each entry, and the anomaly scan that
points out unusually large entries. All three only read and calculate. A test keeps each exception matched
to a real route, so none of them can quietly outlive the code it describes.

## Capitalising a lease and recognising revenue now run through registered commands (nothing for you to do)

Two more writes go through the same registered commands as every batch before this one: capitalising a
lease (putting the present value of its payments on the balance sheet, ASC 842) and recognising revenue
(moving an amount out of deferred income, ASC 606). Both already went through one shared piece of code,
so this batch moved that code into a service and put a named command in front of it; the screen and any
API caller keep exactly the same request and the same answer.

Two other things on the lease address, the security-deposit trust reconciliation and the property rent
roll, are deliberately *not* commands. They do arithmetic on the numbers the screen sends and answer the
result; the rent roll looks at your invoices to total what has been billed, and neither one writes,
changes or records anything. A command around them would add a database transaction and an audit entry
for a calculation, so they are recorded as reviewed exceptions with that reason written down, and a test
keeps them honest.

## Merging records, journal templates, security settings and scheduled reports now run through registered commands (nothing for you to do)

Fourteen more writes now go through the same registered commands as every batch before this one, in
seven small areas: merging two chart accounts (and asking what a merge would do first), merging two duplicate
customers or vendors and deleting one that nothing refers to, saving and removing journal-entry
templates, turning on two-step login for everyone and the two-person rule, previewing and sending a
scheduled report, saving the branding that documents print with, and minting or turning off the private
link a customer uses to see their own invoices (and the one they use to sign an estimate).

Every screen and API call keeps exactly the same request and answer. Two answers were briefly at risk and
are now held by tests: asking "may this contact be deleted?" (`?check=1`) still deletes nothing and answers
that it may, and a merge refused because a date is closed still lists the closed dates. These addresses worded a rejected
request three different ways ("Choose the account to merge and the one to keep", "Invalid request" with
the details, and the first issue's own sentence), so each keeps its own words — checked one by one, not
assumed. A merge that a locked period or a protected account refuses is still the rule's own 404 or 409
with its own sentence.

Three of these can be undone exactly, because they are switches: the two-step and two-person settings
advertise the command that puts them back, and a portal link's undo is the command that turns it off. The rest cannot be — a merge cannot be told apart from two
records that were always one, and a sent report cannot be un-sent — so they say so rather than offering
an undo that would do something else.

The measured count of server write routes not yet on a command fell from 78 to 64, across 42 files to
36. The browser count is at 5 and that is the floor for now: three of those writes are the sample
company's local path and two are adapters that write the in-browser guest store, which is deliberately
not a workspace.


## Payroll, mass entry edits, tags and tax returns now run through registered commands (nothing for you to do)

Four more areas now go through the same registered commands as the period, account, inventory,
reconciliation and payment batches: running payroll for a pay date, undoing a run while its month is
still open, turning the owner's approval on or off, approving a run that is waiting, and sending one
back with a note; moving the non-bank side of many bank entries to another account at once, and changing
the notes, labels, flags or review state of up to two thousand entries in one go; renaming, merging or
removing a tag everywhere it is used; and filing a tax return for a period.

Every screen and API call keeps exactly the same request and answer, including the two things people
notice most: a run in a closed month is still answered by the rule that owns it (a 409 in its own
words, not a 400), and a batch that hits a version conflict still answers 409 with the entry as another
person left it, having saved nothing. Payroll's approval rule is unchanged — an accountant can prepare
a run, only an owner can approve it, and nobody can approve their own run.

Two pieces of that work moved out of the route file into named services without changing a line of
their logic: the mass entry update, so that its read-check-then-write transaction is one thing a command
can call, and the small version comparison it uses, which a service may not import from the routes
folder. Nothing observable changed.

The seven calculation endpoints under `/api/v1/math` (depreciation, inventory averages and order
quantity, amortization, KPIs, time-value maths and valuation) are deliberately *not* commands. They open
no database at all — you send numbers, they send answers — so wrapping them would add a transaction and
an audit line for arithmetic that changes nothing. They are now recorded as read-only with that reason
written down, and a test checks the record still matches the code.

The measured count of server write routes not yet on a command fell from 94 to 78 (the demo in the
browser is unchanged at 62).

## Assets, bad debt, spreads, returns and client questions now run through registered commands (nothing for you to do)

Eight route areas now go through the same registered commands as the period, account, inventory,
reconciliation and payment batches: selling or scrapping a fixed asset and undoing it (including part
of an asset), moving an asset to another location or account and undoing that, placing a built asset
in service and undoing that, writing off a bad debt and reversing the write-off, spreading a bill's
expense or an invoice's income over months and undoing the spread, asking for goods to be returned
against an invoice (an RMA) and moving it on, and asking, answering or closing a question about an
entry in the books.

Every screen and API call keeps exactly the same request and answer. A closed period is still answered
by the rule that owns it, with the same status and the same words — a write-off or a spread in a closed
month is still a 409, not a 400 — because those services check the lock themselves and the command
door lets them answer. Each of these services already writes its own audit line, so each write still
leaves exactly one entry in the trail, never a second summary line.

One structural change came with it: the role lookup that the command runner uses inside its transaction
lived in the main workspace router, which made the routers and the runner import each other in a circle.
It now lives on its own (`src/server/auth/workspaceRole.ts`) and both sides import it, so no route can
read a router before that router has been built. Nothing observable changed.

The measured count of server write routes not yet on a command fell from 111 to 94 (the demo in the
browser is unchanged at 62).

## Payments, saved lists, API keys and workspace administration now run through registered commands (nothing for you to do)

The last writes in four areas now go through the same registered commands as the period, account,
inventory and reconciliation batches: recording a payment and applying it to open documents, applying
or refunding a credit note or vendor credit, applying every open credit at once, a bank deposit,
applying a payment's unapplied part later and voiding a payment; the eight saved lists in Settings
(allocation rules, price lists, sales reps, dashboards, approval delegates, tax profiles, payment types
and customer groups); minting and revoking API keys and keeping or removing your own AI provider key;
and applying a chart-of-accounts template, importing records from a spreadsheet (and undoing an
import), changing someone's role, inviting a person and scheduling a workspace for deletion.

Every screen and API call keeps exactly the same request and answer, so nothing changes for you. An
API key's secret is still shown once and never stored or replayed, the key keeps its
`lf_id_<workspace>_<16 hex>` shape, the seat cap still answers 402 before an invitation is made, the
last owner still cannot be demoted, and a bookkeeper still cannot import a chart of accounts. One
thing is stricter, never looser: an import's audit line and the records it creates now commit together,
so an import that fails halfway leaves neither.

The measured count of server write routes not yet on a command fell from 148 to 111 (the demo in the
browser is unchanged). The next batch takes the remaining route areas, starting with the largest ones.

## Bank reconciliation now runs through registered commands (nothing for you to do)

The eleven reconciliation writes under `/api/v1/transactions` — the batch that matches, unmatches
and corrects bank lines and entries in one request, marking entries cleared (and taking that back),
editing one bank line, completing a reconciliation against a statement, paying invoices or bills
with a bank line, splitting a line over several accounts, and re-running the bank rules — now go
through the same registered commands as the period, account and inventory batches. Every screen and
API call keeps exactly the same request and answer (`{ status: 'ok', ... }`, the same error messages
and status codes: a closed period stays a 400, a closed statement stays a 409, a line in another
currency stays a 400, a missing entry stays a 404), so nothing changes for you, and a retried request
still never marks or posts anything twice.

One route deliberately did **not** become a command: `POST /reconciliation/match` only suggests which
entry an outside bank line probably matches. It writes nothing, so it stays an ordinary read route,
and the ratchet records it as a read-only exception with the reason beside it rather than wrapping a
read in a transaction.

## Inventory writes now run through registered commands (nothing for you to do)

The twelve stock writes under `/api/v1/inventory` — recording cost of goods sold, adjusting or
counting stock, a revaluation, the two stock settings, deliveries, returns and their undo, a
transfer between locations, the stock closing, and a landed cost with its undo — now go through the
same registered commands as the period and account batches. The screens and the API keep exactly the
same requests and answers (`{ status: 'ok', ... }`, the same error messages and status codes), so
nothing changes for you, and a retried request still never posts twice.

**There is no database migration in this batch** — no browser write access changed, so there is
nothing to apply after deployment. The only thing that would need your attention is a follow-up: the
remaining browser writes (106 call sites) are still open, and each of those batches comes with its own
migration list here.

## C. Good to know (no action needed)

- **GitHub Actions minutes (5 Oct, your message):** each automatic GitHub test run cost about 28 of
  your 2,000 monthly minutes, and every push started one. Now GitHub runs the tests only **once a
  week (Mondays)** and when you press **Actions → CI → Run workflow**. Claude and Codex run the same
  checks on their own machines before every push (that costs you nothing), including the slower
  ones every ~5 changes. Vercel still deploys every push (that doesn't use Actions minutes).
  Optional: GitHub → Settings → Billing → Budgets → set the Actions budget to **$0**, so GitHub
  stops instead of charging if the minutes ever run out.

- **Keyboard shortcuts changed (2 Oct)** so they no longer take the browser's own keys: Quick entry
  ⌘⇧E (was ⌘Q, which quits the browser on a Mac), Focus mode ⌘⇧F (⌘F is find again), Reports ⌘4
  (⌘P prints again). Press **?** to see them all.

- **New (3 Oct): Settings → Branding & PDFs.** Add your logo, colour, address, a footer (bank
  details) and the terms printed on invoices, estimates and receipts; "Preview PDF" shows a sample.
  Invoice PDFs now print every line (they stopped at 15), run over several pages with page numbers,
  show Hebrew names correctly, and carry a QR code to the payment page once the invoice is sent.
- **New reports (3 Oct):** Contact Balance Summary, Inventory Valuation, Transactions by Reference,
  and "Tax by rate" on the Sales Tax screen. Data Health also flags money left in suspense or
  clearing accounts and bank lines unmatched for over 30 days.
- **New (5 Oct): stock changes go through the books.** On Inventory, each item has **Adjust stock**
  (damaged/lost/found, stock received with its cost, opening stock) and the header has **Stock
  count** (type what is on the shelf; differences go to a shrinkage/variance account in one entry).
  The quantity in the item form is now read-only: typing a number there used to change the stock
  with no entry, so the balance sheet and the stock list drifted apart. New items' opening stock is
  posted against Opening Balance Equity. Category chips filter the list, and teammates now see all
  items (each person saw only their own).
- **New (5 Oct): merge duplicate customers or vendors.** On the contact's page → "Merge a
  duplicate": everything of the duplicate (invoices or bills, payments, credits, estimates,
  schedules) moves to this contact and the duplicate is deleted; amounts don't change. Owners and
  accountants only. Default used: documents in closed months move too (it's the same customer).
  Also new: Inventory → "Manage categories" renames or merges a category on all items.
- **New (5 Oct), your zero-friction requests:** (1) **Pin any page**: the pin in the top bar (or
  Alt+P); pinned pages stay as buttons on every page, Alt+1 … Alt+9 jumps to them. (2) **Edit in
  place**: click a value and type (Enter saves, Esc cancels) on the customer and vendor lists, a
  contact's address/currency/tags, and Inventory; more screens follow one by one, and it's now the
  rule for every screen. (3) **Suggestions while typing** from your own data. (4) Settings →
  Document Numbering: change invoice/bill/estimate numbers safely.
- **New (5 Oct): how each customer wants their documents.** On a customer's or vendor's page (and
  in their form) there is "Documents go out by": Email (the default, as before), Print, Post, or
  Nothing automatic. Only what the app does by itself listens to it — the daily payment reminder, the
  monthly statement batch, and emailing an invoice when you save it as Sent. Someone who gets paper
  instead gets the reminder in the bell for your team. Pressing **Email** on an invoice always sends;
  the send log then says it went against their choice.
- **New (5 Oct): big invoices wait for you.** Settings → Emails & Reminders → "Approval before an
  invoice goes out": switch it on and name an amount, and no invoice above it is emailed until an
  owner or an accountant approves it. The invoice itself is booked as usual — the accounts and the
  reports stay complete — only the customer receiving it waits, and its payment reminders wait with
  it. In the invoice list a held invoice says "Waiting for approval", and an owner or accountant sees
  **Approve** and **Send back** (with a note the bookkeeper then reads). Approving or sending also
  releases its reminders. Turning this on changes nothing about invoices that already went out.
  Default: off, until you name an amount.
- **New (5 Oct): thank-you emails.** Settings → Emails & Reminders → "Email a thank-you when a
  customer pays" (off until you turn it on). Default used: off, so no customer gets a surprise email.
- Vercel deploys by itself about a minute after each push to `main`.
- Database changes are applied to Supabase by Claude and tested on a local copy first.
- Progress and the full list: [TRACKER.md](TRACKER.md).


**Waiting on a database change (AI #3, 14 Oct):** the Custom fields feature (A-37) is checked in with
migration `supabase/migrations/20261014020000_workspace_custom_fields.sql` (it allows the workspace's
`customFields` field and checks its shape). It needs Claude to review and apply it like the other
migrations; until then Settings → Custom fields cannot save the definitions. Nothing else waits on it.

**Waiting on a database change (AI #3, 15 Oct):** the Blanket Purchase Orders feature (A-62) is
checked in with migration `supabase/migrations/20261015000000_purchase_order_blanket.sql` (it allows
the `blanket` field on purchase orders and checks its shape). It needs Claude to review and apply it
like the other migrations; until then Reports → Blanket Purchase Orders can show and export existing
agreements but cannot save a new mark (the database refuses the field and the screen says so).
Nothing else waits on it. The report's draw-down figure is metadata only — no money is posted or
changed by this feature at all.


**16 Oct, AI #3 — safe handoffs found during the warehouse launch-readiness audit:**
- **A-72 customer statements by entity / issue #141:** the current statement PDF service has no entity/period filter (including the dates already selected on the existing screen). AI #1 must define authoritative treatment of line labels, allocations spanning entities and unapplied payments, then apply the same scope to JSON, PDF and any email. No misleading browser-only filter was added.
- **A-66 is reopened as Partial — RMA approval is operational metadata, not a financial authorization:** this screen checks owner/accountant and a different requester, but the existing generic metadata RPC does not enforce those event rules or compare a revision. History can be edited/overwritten by another authorized metadata writer. The screen and capability table now state this limit. A server-validated transition/CAS contract belongs to AI #1; no financial return/credit is posted here.
- **A-8 asset tags:** the unique-index migration is already checked in and its database test passes locally. Applying the migration is not proof the index exists: it deliberately skips creation when legacy duplicate tags exist. Before launch, resolve duplicates and confirm `assets_workspace_tag_uq` exists in the deployed database. No production database was accessed in this audit.
- **Release status:** main `a1b011f` still has a failing Playwright job (CI run 38841187066); build, database/coverage and both timezone jobs pass there. Issue #136 tracks known visual-baseline failures. This batch is not a whole-system launch sign-off and does not refresh screenshot baselines.

**16 Oct, AI #3 — four read-only launch tools are ready on the Reports tab (branch `arena/8f84f1e9-ledgerflow`):**
document number gaps per series (missing and repeated numbers), a 13-week cash forecast from open invoices, bills and
recurring rules, a vendor 1099 readiness list (masked tax IDs, missing address or 1099 marking) and a duplicate-bill
review (same vendor, same amount, three-day window). All four are read-only, state their own limits on screen, and change
no money, posting, migration or budget. The whole queue — 100 done, 10 partial, 108 open, with exactly what each partial
task still needs — is in [`docs/verification/agent3-final-2026-10-16.md`](verification/agent3-final-2026-10-16.md).

**Still yours to decide before launch:** the three checked-in migrations (`20261014010000_unique_asset_tags.sql`,
`20261014020000_workspace_custom_fields.sql`, `20261015000000_purchase_order_blanket.sql`) must be applied/reviewed in the
deployed database, the asset-tag unique index must be confirmed after resolving legacy duplicates, and main's Playwright
E2E job is still red (issue #136) — the build, lint/type/test and both timezone jobs pass. AI #3 does not claim a
whole-system launch sign-off.

**16 Oct, AI #3 — browser evidence and one flake (saved so it is not lost):** the whole Playwright suite was run
locally for the first time in this environment (see `docs/verification/agent3-final-2026-10-16.md` §2b). All 60 report
screens mount cleanly in a real browser; two full runs of the suite on this branch gave 258 then 259 passing with
**zero functional failures**, plus 40 screenshot diffs that are not trustworthy from this sandbox (different font
rendering) and were not treated as regressions. One load-related flake was found in a screen AI #3 does not own —
the nested "Edit record details" drawer not closing on Escape under full-suite load — and is filed as issue #146
with the exact evidence. Nothing was baselined or hidden to make anything pass.


## 14 Nov — the last part of #646: what a browser may still write (AI #1) — **DONE 16 Nov**: covered by the #719 migration you ran on 15 Nov; #646 and #650 closed.

The server now refuses to apply or refund a credit with no entry in the books (#712), and the database rules
already stop a browser from marking documents paid or changing paid amounts. What a signed-in browser can still
do, straight against the database: create an open credit note, or change an issued invoice's or bill's total or
set it to void without reversing its entry. The app itself creates documents from the browser, so simply
forbidding these writes would break normal saving.
*Default I'm using:* the fix moves "issue" and "void" for invoices, bills and credits behind the server (as
payments already are), then the database rule refuses a browser change to an issued document's money fields or
status. It is a multi-step change; I'll do it after the open money issues (#653). Say if you want it sooner.

## ~~15 Nov — migration from PR #719 (commands, Batch 0): wait for the deploy~~ **Done 15 Nov** — applied by the owner after #719 was live

`supabase/migrations/20261115000000_document_commands_server_only.sql` stops the browser writing
invoices, bills, credit notes, vendor credits, and automation rules directly; it also protects warranty
history from browser changes. Those writes go through the server commands instead. **Run it only after
#719 is merged and Vercel has finished deploying `main`** (check that saving an invoice works on the
live site first). Run before that, and saving documents breaks. Estimates are not covered by this
migration and remain in the CMD-1 write inventory. The current plan is [`docs/prompts/CMD-1-checklist.md`](prompts/CMD-1-checklist.md).

## 16 Nov — AI #9: two small defaults in the EU queue (no action needed unless you disagree)

- **Record imports and labels (EU-E9):** customers, vendors, items and accounts have no label field, so their CSV imports do not read label columns. *Default:* left as is. Labels are on entries and lines only. Write here "add labels to records" to change it.
- **Free invoice maker (EU-I3, `/make-invoice`):** "Save this and track who paid" opens the **sample company** with the invoice as a draft. Nothing is saved to a server until the person signs up. *Default:* this flow. Write here if you want it to go to sign-up first instead.
- **EU-A4b, Israeli importers (AI #9, 16 Nov).** Hashavshevet, Rivhit and Priority don't publish their export columns, and I won't guess them. If you can, export one small file from each (chart of accounts and customers) and put it in the repo or the tracker. Until then, their exports can still come in through "Standard spreadsheet", which already reads Hebrew headings. Odoo is done.

