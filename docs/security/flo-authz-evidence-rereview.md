# Flo command authorization evidence re-check

At code revision `bb0547ffed5c5ad5726a1e410d667d608e8b2c39`, AI #6 (the author of this
change) re-checked the 18 stale assertion associations in `clientQueries.ts` and
`workspaceHousekeeping.ts`. This is **not independent approval**: AI #1 still must review the
PR's server, authorization and notification behavior, and AI #4 the financial effects.

- The inventory fingerprints command metadata against its **whole source file**. The changes
  affect query ask/reply, journal-template save/remove and two branding handlers. The other
  12 housekeeping commands and `query.close` did not change; no associated role, scope, risk,
  API-key or other recorded metadata changed for any of the 18 entries.
- `security-sec13j-all-commands-and-boundaries.test.ts` was run against the code and local
  PostgreSQL: its separately pinned 247-command policy matched; signed-out, cross-workspace,
  disallowed-role and wrong-scope API-key refusals for run and preview passed; high-risk AAL2
  refusals and live API-key/sandbox/RLS checks passed. This matrix tests authorization gates,
  not every successful command side effect.
- `security-sec2-cross-workspace.test.ts` passed against PostgreSQL: a workspace A owner cannot
  list or delete workspace B's template; B's record remains; deleting A's own template succeeds.
  The remove handler still compares both workspace ID and template kind in the supplied transaction.
- The Flo query messaging and template/branding/rates suites passed on PostgreSQL, including
  draft isolation, role/cross-workspace refusals, confirmation, stale/rejected drafts, notification
  delivery, replay and template dependency cases. These are bounded tests, not certification of all
  notification recipients, emails, retries, races or financial outcomes.
- `client-queries-ui.test.tsx` and `housekeeping-commands.test.ts` also passed. The six test files
  above passed **46 tests, no skips**. Existing assertion descriptions were retained; additional
  Flo-specific claims were added only to the six changed commands and point to the tests run.

The recorded fingerprints and revision are the author's re-check of the existing assertions, not
an independent security review or a claim that the entire PR is safe to merge.

## 24 December 2026 — a bank rule may record alone (author re-check, not an independent review)

The records of four source files went stale. What changed in each, read line by line:

- `src/server/services/agentOperations.ts`: one more refused step, `autorule.recordalone`. Flo and a connected app cannot approve a
  rule; nothing else was added to or taken from what they may draft.
- `src/areas/banking/commands/reconciliations.ts`: a part of a split bank line may carry labels. Roles, scope and risk are the same.
- `src/server/commands/journalReverse.ts`: reversing an entry made from a bank line, on its own day, puts that line of the same
  workspace back to waiting. Roles, scope and risk are the same.
- the command barrel: `autorule.recordalone` is new. Owners only, never by an API key (`peopleOnly`).

## Outside-assistant C01/C02 re-check (#1470)

At code revision `17829e83055b2df0471b5012f1aa50b6d2c49bdb`, the author re-checked the
fingerprints of the 271 `assistant-proposal-tool` and `assistant-read-tool` associations whose
source file is `src/server/services/agentOperations.ts`. The file changed to add the C02
operation/plan derivation (report, explain and ask reads still run through the bound report router); no associated command roles, scope, risk, API-key metadata or policy changed.

Focused verification run against local PostgreSQL: `agent-operations-boundary.test.ts`,
`assistant-live-privacy.test.ts`, `report-contract-coverage.test.ts`, `c05-record-egress.test.ts`,
`assistant-viewer-readonly.test.ts`, `security-sec13m-scheduled-jobs-and-read-tools.test.ts`, and
the new `outside-assistant-c-e-postgres.test.ts` passed. Existing assertion descriptions were
kept and their recorded fingerprints updated to the new source fingerprint. This is the author's
re-check, not an independent security review; AI #1 review of server authorization and #4 of
financial effects is still requested.

CI follow-up: `run_report` now converts tool parameters to text before the report/balance route
contract check, so an unsupported label parameter still gets the contract's 400 refusal instead of
being dropped. Only that read-path line changed in `agentOperations.ts`; the same 271 reviewed
associations were re-pinned with unchanged policy, roles, scope, risk and API-key metadata.

Later on 23 December (`agentHandoff.ts`, `agentWorkRequests.ts`): the named accountant's accept or reject now takes the item's
claim itself; who may decide is unchanged (only the named accountant, only while the hand-over is active and the app's
connection is live). A draft made by a schedule is charged to the app's daily allowance. Handed-over evidence is kept at least 14
days. Covered in `outside-assistant-c-e-postgres.test.ts`. This is the author's re-check, not an independent security review.

## Several kinds of business at setup (#1589)

The author re-checked the eight reviewed associations of `workspaceAdmin.ts` (seven) and
`workspaceSettingsPanel.ts` (one). `workspace.applytemplate` now also takes a list of template ids and
`workspace.settings` a list of business kinds; the other commands in those files did not change. No role,
scope, risk, API-key or policy metadata changed, so only the recorded source fingerprints were updated.
This is the author's re-check, not an independent security review.

## Outside assistants read the books and prepare work (#1470 E11, E12)

The author re-checked the 271 reviewed associations of `agentOperations.ts`. The only change there is the order of
equally good answers when an action is looked up by words: creating comes first. No role, scope, risk, API-key or policy
metadata changed. The new doors for a connected app (`/books/:read`, `/actions/find`, `/drafts`) sit behind the same
grant check as the others; an action has to be on their own list of areas, and the live grant is checked again inside the
review service. Covered in `outside-assistant-books-postgres.test.ts`. This is the author's re-check, not an independent
security review.

## 23 December 2026: recording certain bank matches (PLAN §20 step 3)

- `workspace.scheduledwork` takes one more kind of work, `recordMatches`, with an amount. Role (owner), API key scope and
  "people only" are unchanged. `scheduled-work.test.ts` covers the refusals with and without an amount, and the stored switch.
- The new daily job `recordMatches` runs `reconciliations.banklinepay` as the owner who turned the switch on, limited to owners, and reads
  the switch, the bank line and the document again inside the transaction. `match-recording-postgres.test.ts` covers a removed
  or demoted owner, the switch turned off or lowered during the run, two workers, a closed month and two sets of books.
- This is the author's re-check, not an independent security review.

## Restoring a backup is tried more often (#1591)

The author re-checked the four reviewed associations of `workspaceApi.ts`. `workspace.restorebackup` is tried up to 16
times after a clash with another write (it was 8): it rewrites every table of a set of books in one transaction. Who may
run it, its scope, risk and policy did not change. This is the author's re-check, not an independent security review.

## Correcting a home currency picked wrong (#1319 ANY-8 a)

The author re-checked the reviewed association of `workspaceSettingsPanel.ts`: only the words of its refusal changed.
The new command `workspace.correctcurrency` is for the workspace owner, for people only (no API key), and never for Flo or
an outside assistant. `correct-currency-postgres.test.ts` covers a member who is not the owner, a page left open, two
corrections at once, a neighbour's books and every kind of books it refuses. This is the author's re-check, not an
independent security review.

## 23 December 2026 — PR #1592 (author re-check, not an independent review)

284 records went stale because three source files changed. What changed in each, read line by line:

- `src/server/services/agentOperations.ts`: `calculate` is given the workspace's currency, read from the row that was already
  loaded and authorised. It only decides how many digits the result keeps. No check, scope or allowed tool changed.
- `src/server/commands/documents.ts`: the example bill shows where a branch goes (`dimensions`). Text for the model only.
- `src/server/commands/ledger.ts`: the sentence describing `journal.create`. Text for the model only.

Policy and metadata are identical for all 284. The 18 test files these records cite were run at `7aa0a2834` against a local
PostgreSQL 16: 193 passed, none failed or skipped. An independent reviewer should still confirm.

PR #1592, later that day: main was merged in (#1585, #1590, #1595, then #1586, #1596, #1599, then #1597, #1598) and the same 284 records were re-checked. The three changes listed under
"PR #1592" above are still the only difference from main in those files, and the 18 cited test files passed again each time.

## 23 December 2026: Flo may read the main reports (author re-check, not an independent review)

272 records went stale because two source files changed. What changed in each:

- `src/server/services/agentOperations.ts`: `LIVE_REPORTS`, the reports the chat may open, grew from one to seven (the owner's decision of
  that day). The checks around it did not change: each report runs through its own route as the person asking, membership is read
  again after the read, and a company that keeps Flo to one world still gets none of them.
- `src/server/routes/operationalReportRoutes.ts`: `/party-aging` can also list the open documents behind its totals (`detail=documents`),
  under the same `authorize` call and from the rows it already read.

What reaches the model is a field-by-field allowlist (`LIVE_REPORT_SHAPES`). `assistant-live-reports.test.ts` puts secrets in every report and
covers a viewer, another company's id, a member removed during the turn and the world limit. Policy, roles and scopes are identical for all
272. The 12 test files these records cite passed at `d8a75f4ec` against a local PostgreSQL 16. An independent reviewer should still confirm.

Re-checked once more at `37c54b99c`, after main was merged in: 272 records, the same two files. Outside assistants (#1595) use their own list of
reports and their own record view, so opening these reports to the chat gives them nothing new; their tests passed too.

24 December, on main after #1592: `/party-aging` also takes `dueFrom` and `dueTo`, which only leave documents out of the list above, after the same
`authorize` call. 272 records, the same two files, policies identical; the 12 cited test files passed again (`39fd94888`).

## Cost of goods typed as an expense (HARD-5)

The author re-checked the reviewed association of `metricsAuditRoutes.ts`: `GET /api/v1/metrics` decides which accounts are a
cost of goods with the shared rule (`src/lib/costOfGoods.ts`). Who may read it and the workspace check did not change. This is
the author's re-check, not an independent security review.

Chat reports again, 24 December, after #1603, #1604, #1607, #1612 and #1614 were merged in: the records of the same two files were re-checked. Compared with main no
surface was added or removed and no policy or role differs.

`GET /inventory-details` (`reportRoutes.ts`), 24 December: each item also says what each place holds at the end of the period, counted from the stock
moves the route had already read for that workspace. `authorizeWorkspace` runs before the read as it did. One record, policy and guards identical; its two
cited test files passed. This is the author's re-check, not an independent security review.

## Paying from a bank line in another currency (#1319 ANY-21)

The author re-checked the seven reviewed associations of `reconciliations.ts`: `reconciliations.banklinepay` now reads the
day's exchange rate before its transaction, from a line, an account and a workspace it reads by the command's own workspace;
a line of another workspace is not used and is refused as before. Roles, scopes and the workspace check did not change. This
is the author's re-check, not an independent security review.
## Setup emails only for an owner who asks (#1223)

The author re-checked the reviewed association of `userPreferences.ts`: `user.preferences` also keeps, per set of books, whether
the person wants the setup emails and in which language. It still writes only the caller's own profile, from a browser session, and
the server sets the day they asked. Who may use it did not change. This is the author's re-check, not an independent security review.

## The question before a closed company's name moves (#1631)

The author re-checked the four reviewed associations of `dimensions.ts`: only the words of one refusal changed (it asks the person,
it no longer names a field of the request). Who may change dimensions, the workspace check and what is refused did not change. This
is the author's re-check, not an independent security review.

## Flo records by itself when an owner allows it (#1470 E18)

The author re-checked the reviewed association of the assistant turn in `sandboxRoutes.ts`: after a turn it may hand the steps it just
drafted to `recordFloSteps`. Who may ask, the workspace and draft checks and the drafting itself did not change. Recording needs the
switch of a current owner and stays inside their amount, day total and kinds of work; each step goes through the same accept and the
same command checks as a person's. `flo-recording-postgres.test.ts` covers it. This is the author's re-check, not an independent
security review.

## The proposal tools after #1615 and #1644 were merged in

The author re-checked the 271 reviewed associations of `agentOperations.ts`: main added one command to the list the assistant may not draft
(`autorule.recordalone`), and this change adds report names to the list it may read. What may be drafted, by whom, and the workspace check
did not change. This is the author's re-check, not an independent security review.

## The search for an action moves to its own file; Settings shows the server's own address

The author re-checked the reviewed associations of `agentOperations.ts`: the search that finds an action by everyday words is now in
`actionSearch.ts` and only orders the list it is given. In `agentRoutes.ts` the owner's list of connected apps also carries the public
address of the assistant endpoint. What may be drafted or read, by whom, and the workspace check did not change. This is the author's
re-check, not an independent security review.

## A connected app may report a problem to support

The author re-checked the reviewed associations of `agentRoutes.ts`: one new route, `POST /support-reports`, behind the same grant check as its
neighbours and a permission of its own (`support.report`), which connections made before do not have. It writes one support ticket and its first
message in the books and name of the person who connected the app, at most ten a day. No other route changed. This is the author's re-check, not
an independent security review.

## A connected app finds a lost answer by its own key, and sees the shape of the books first

The author re-checked the reviewed associations of `agentRoutes.ts` and `sandboxReview.ts`: `GET /status/by-key` looks only among the work of the
same connection (its ids are made from books, connection and key), with the same grant check and permission as `GET /status/:id`. `GET /capabilities`
names companies and labels only with `books.read`, after the shared read has decided that these books may be read, and only the one company the
owner limits assistants to. An accepted step keeps a mark that a person changed it. This is the author's re-check, not an independent security
review.

## Merging and deleting contacts, and portal links, in the command's own transaction

The author re-checked the reviewed associations of `workspaceHousekeeping.ts`: `contact.merge`, `contact.delete`, `portal.linkcreate` and
`portal.linkrevoke` do the same work with the same role and workspace checks, now inside the command's transaction, so a try that is repeated
starts clean. `reportschedule.send` keeps what it sent with the request, so a repeated try sends no second email. No role, scope or refusal
changed. This is the author's re-check, not an independent security review.

## An entry taken back lets go of every bank line

The author re-checked the reviewed association of `journalReverse.ts`: freeing the bank line of an entry taken back is now in
`freedBankLines.ts`, reads and writes only lines and the entry of the same books, and does so for every line matched to the entry. Who may take
an entry back, and the check of the closed month, did not change. This is the author's re-check, not an independent security review.

## Amounts in previews and in the history

The author re-checked the reviewed associations of the commands whose preview or history sentence now writes an amount in its currency
(`assets`, `documentAdjustments`, `documents`, `documentPost`, `ledger`, `payments`, `projects`, `reconciliations`, `workspaceSettings` and the
services they call). Only sentences changed, plus one read of the books' own settings for the currency. No role, scope, amount or refusal
changed. This is the author's re-check, not an independent security review.

- 25 Dec, `POST /:workspaceId/opening-balances` (`workspaceRoutes.ts`): the answer no longer carries the internal `currency` field, so it stays as it was. Who may call it is unchanged (owner, accountant), and so are its command, checks and history line. Read again and tested (`workspace-settings-commands.test.ts`: bookkeeper refused, posted once, second time refused).

- 25 Dec, the owner's stop for everything that works by itself (`workspace.automationstop`): owners only, in person, never by an API key or an assistant draft. `agentGrant.ts`, `partnerPolicy.ts` and `connectionKey.ts` only refuse more than before; reading and revoking stay as they were. Tested on a real database (`automation-stop-postgres.test.ts`).

- 25 Dec, the month-end checklist as a report (`agentOperations.ts`, one name added to the reports Flo may read): it goes through the same report route as the others, so who may open reports is unchanged. Flo and connected apps get steps, counts and record numbers, never a typed text or who signed off. Signing off and closing stay with a person (`month-end-checklist-postgres.test.ts`).

- 25 Dec, syncing a bank (`Banking.tsx`): the button sends the id of the connection instead of the id of an account. The route, who may call it and its check of the books are unchanged; the server only ever looks among the connections of these books.

- 25 Dec, the overview an outside app reads (`agentOverview.ts`): it also names how to offer the person a page of reports as a link. The link holds the id of the books the connection is for and report names, no figures; opening it needs the person's own sign-in, and each report on it is read with that person's rights. `agentOperations.ts`: a report asked for as a file is refused at once instead of waiting for ever. No role, scope or tool changed. This is the author's re-check, not an independent security review.

- 25 Dec, what a customer holds back until the work is done: `GET /:token` (`publicInvoiceRoutes.ts`) also tells the customer how much of their own invoice is held back and the day it is due, two facts of the invoice the link is for. `GET /aging` (`reportRoutes.ts`) puts that part under its own due day; totals are unchanged. Who may read either is unchanged. Read again and tested (`held-back-postgres.test.ts`, `customer-portal.test.ts`, `security-sec13i-reports-analytics-and-devapi-routes.test.ts`). This is the author's re-check, not an independent security review.

- 26 Dec, optional extras on a quote and who opened an invoice: `estimate.save` and `estimate.status` take the extras a quote offers and the ones taken; roles, the check of the books and the rule that an accepted order keeps its terms are unchanged (`convert` and `dropship` share the file). `POST /:token/sign` still needs the private link; it accepts only extras the quote offers, at the total the customer saw, once (`estimate-signature.test.tsx`). `GET /:token` of an invoice also notes which email was opened: the note is written only for an email of the same invoice and books, and nothing about it is answered (`invoice-viewed.test.ts`).

- 26 Dec, the reading tools know who reads: `agentOperations.ts` now passes the person and their role to list, get and search, so papers such as hourly rates and other people's hours are left out. No proposal tool changed. All eleven test files the entries name were run again and pass (174 tests with the guards), and `app-tries-and-reads-postgres.test.ts` proves the new limits on the real database. This is the author's re-check, not an independent one.

## 26 Dec: goods received on a purchase order

`purchaseorder` is a new area Flo may draft in: `purchaseorder.receive` and `purchaseorder.undoreceipt`, for owners, accountants and
bookkeepers, posting nothing. No other tool changed. The test files the entries name were run again and pass (208 tests), and
`goods-received-postgres.test.ts` proves both on the real database.

- 26 Dec, with `main` taken in (#1861): Flo may also read `registry/books-overview` and the two short aging reports, through the same report route and the same check of who may open reports. The tests the entries name ran again with both changes together and pass.

- 26 Dec, how to pay on invoices (EASE P-16): only a person who may change the branding (owner or accountant) can say where customers pay. Flo's branding tools refuse the field, a save that does not name it keeps the stored details, and the audit log keeps the details from before each change. The test files the entries name were run and pass, and `how-to-pay-postgres.test.ts` proves the saving on the real database.

- 26 Dec, prices on invoices somebody typed: a new invoice also reads the items its lines name and the price lists of the same books, only to say which lines are not at the usual price. An item of other books is left out without a word. Who may record, and what is recorded, did not change. The test files the entries name were run and pass.

- 26 Dec, company name on documents (SF-34): a new branding field, saved by the same two commands and roles (owner, accountant). Flo's branding tools refuse it, and a save that does not name it keeps the stored one (`company-name-on-documents.test.tsx`, `how-to-pay-postgres.test.ts`). The public invoice, estimate and customer pages show this name where they showed the name of the books; nothing else is added to them. The test files the entries name were run and pass.

- 26 Dec, plans paid by the year (#1423 CR9): the checkout takes `period` (`month` or `year`, anything else is refused) and the price still comes only from `src/lib/plans.ts`. The payment period is kept from the checkout session Stripe returns or signs, not from the browser. Who may open, check or manage a payment did not change. The test files the entries name were run and pass, with `yearly-plans.test.ts`.

## 27 Dec: an email about an invoice, approved by a person

`invoice.email` is new: Flo and connected apps may write an email to a customer about an invoice (owner, 27 Dec: "apps can prepare
emails that go out after I approve"). Drafting sends nothing. It goes out after a signed-in owner, accountant or bookkeeper accepts
the draft that shows the address, the subject and the whole text; an API key cannot run it. The address is always the one kept on
the customer; the input takes none. It is on no list of what may be recorded alone or through an app (`recordingRules.ts`), the
rule for invoices over the approval limit holds, and a changed address or amount is read again first. Proven on the real database in
`invoice-email-draft-postgres.test.ts`.
