# F-1: Year-end close to Retained Earnings

Status: **Proposed design for AI #1 review** (AI #21, 30 Dec 2026 — design only; no code,
migration or database update in this branch).

F-1 is linked to **TB-6** (AI #22). TB-6 owns the balance-sheet split between Retained
Earnings (profit before the fiscal year start) and Net Income (profit for the current
fiscal year). F-1 owns the year-end closing entry that actually moves the year's profit
or loss into Retained Earnings. This note fixes that boundary so the two tasks do not
build the same calculation twice.

## 1. Current state and what changes

Today CA-07 forbids a closing entry (`docs/design/EG-3-period-closing.md`):

- `period.yearclose` (`src/server/commands/periods.ts`) reads the year's entries, records
  the profit in the audit trail and a `periodClosings` document (`entryPosted: false`),
  and optionally locks the year.
- The balance sheet carries all profit since the books began in one `netIncome` figure.
  `computeBalanceSheet` (`src/server/reports/computeReports.ts`) has no fiscal-year split.
- Old entries marked `metadata.isYearEndClose: true` are ignored by `isPostable`
  (`src/lib/txFilters.ts`), so they affect no report (the pre-CA-07 fix).

F-1 replaces the CA-07 rule for new closes: the close posts **one closing journal entry**
that zeroes the year's profit-and-loss accounts and puts the result in the designated
Retained Earnings equity account. TB-6 changes the balance-sheet reading at the same time
so past profit is shown as Retained Earnings and only the open fiscal year is shown as
Net Income.

## 2. Exact boundary with TB-6 (AI #22)

| Area | Owner | Contract |
|---|---|---|
| Balance-sheet split: Retained Earnings before the fiscal year start and Net Income for the current fiscal year | **TB-6** | One shared pure calculation in the server report domain and the same fields on every balance-sheet consumer (server report, screen, CSV, report pack, statement figures, by-label/company sheets, registry). No second calculation in a screen. |
| Fiscal-year start used by the split | **TB-6** | The workspace's `fiscalYearStartMonth` (or the closing date's existing `fiscalYearStart` rule for a close date). TB-6 exposes the helper so F-1 does not reimplement calendar rules. |
| Which equity account is Retained Earnings | **TB-6** | TB-6 defines the shared `isRetainedEarningsAccount` rule and uses it to show that equity account in the Retained Earnings line. F-1 calls the same rule to choose the posting target. Safe default: active equity with `subtype === 'retained_earnings'`; else exactly one active equity account whose normalised name matches “retained earnings”; if none or several, refuse and name the accounts. |
| Closing entries in the balance-sheet split | **TB-6** | TB-6's balance-sheet calculation includes new closing entries as ordinary postable ledger entries. After a close, the P&L accounts are zero and the Retained Earnings equity account carries the result; the split must not double count that result as prior-year P&L. Legacy `metadata.isYearEndClose` entries stay ignored as today. |
| Posting the closing entry, its marker, P&L exclusion, lock, drafts, second-close refusal, reversal on reopen | **F-1** | F-1 writes one balanced entry through the existing ledger posting path; marks it with a new marker (not the legacy `isYearEndClose` marker); updates `periodClosings` and the closing snapshot in the same transaction. |
| What F-1 needs from TB-6 to start | **Dependency** | The shared `isRetainedEarningsAccount` rule and the split function/fields it exposes (retained earnings, current-year net income, total equity, total claims, `isBalanced`), including the closing-entry treatment above. F-1 must not add a second split. If TB-6 is not merged, F-1 waits for it or builds on its branch. |

F-1 also depends on **F-0** for the ledger-lines projection: `transaction_lines.is_postable`
currently matches `isPostable` and treats old year-end close entries as false. F-1's new
closing entry must be postable in the ledger projection (so trial balance/balance sheet
see it); only P&L reports exclude it. The F-0 projection rule must know the new marker or
F-1 must extend it in the same change.

TB-6 is **not** allowed to post, reverse, lock or create a closing entry. F-1 is **not**
allowed to redefine the balance-sheet labels, split or TB-6's display fields. F-1 uses
TB-6's result and feeds it correct post-close ledger balances.

**Minimum hand-off from TB-6 before F-1 starts:**

1. The shared `isRetainedEarningsAccount` rule, so F-1 posts to the account TB-6 shows
   as Retained Earnings.
2. A shared balance-sheet split function that accepts the fiscal-year start and returns
   Retained Earnings, current-year Net Income, total equity, total claims and
   `isBalanced`; the same fields are wired to every balance-sheet consumer.
3. The closing-entry rule above: new `yearEndClosing` entries are included in the
   ledger side of the split as postable entries; the legacy `isYearEndClose` entries
   stay ignored everywhere.
4. Tests for prior-year profit in Retained Earnings, current-year profit in Net Income,
   a loss, a non-January fiscal year and a closed year transferred to Retained Earnings.

## 3. Which accounts close

- **Fiscal year:** `yearStart` through `closingDate`, both inclusive, using the existing
  `fiscalYearStart(closingDate)` rule (twelve months ending on a month end; February
  leap-year handling stays as it is).
- **Accounts closed:** every account in the workspace chart whose account type is
  profit-and-loss (`income`, `revenue`, `cost_of_goods`, `cogs`, `expense`), including
  contra accounts, with a non-zero net balance for the fiscal year in the books' home
  currency. Calculate each balance the same way as the P&L: posted entries only,
  `lineAmount` in home cents (stored `baseAmountCents` first), date range
  `yearStart..closingDate`, no legacy year-end entries.
- **Accounts not closed:** asset, liability and equity accounts, including the Retained
  Earnings target. Zero-balance P&L accounts get no line.
- **Orphan lines:** if a posted closing-year entry hits an account that is absent from the
  chart, refuse the close and list the account ids. Do not guess whether it is P&L or
  balance sheet. Safe default: refuse; this is a data repair, not part of the close.
- **Line direction:** each P&L account receives the negative of its closing-year balance,
  so its ledger balance becomes zero. The sum of those lines is posted to the Retained
  Earnings account with the opposite sign:
  - **Profit:** debit revenue/income accounts, credit expense/COGS accounts, credit
    Retained Earnings for the net profit.
  - **Loss:** the same lines, but Retained Earnings receives a debit for the net loss.
    Safe default: use the same Retained Earnings account with a negative (debit) balance;
    do not invent an “Accumulated Deficit” account unless AI #1/owner asks for one.
- **Currency and rounding:** the entry is in the books' home currency, `exchangeRate: 1`;
  each line's `amountCents` and `baseAmountCents` are equal home-currency minor units.
  The P&L lines and the Retained Earnings line must sum to exactly zero cents. Any
  rounding difference from foreign entries is already settled by `lineAmount` /
  `settleHomeCurrency`; the Retained Earnings line takes the exact residual, never a
  separate invented rounding line.

## 4. Drafts and unposted entries in the closing year

F-1 uses the existing year-lock draft rule, not a second one:

- Refuse the close while any draft document or unposted entry dated after the current
  lock and on or before `closingDate` exists: collections `transactions`,
  `journalEntries`, `invoices`, `bills`, `payments`, `creditNotes`, `vendorCredits`
  (`draftsStuckBy` / `trappedDrafts` in `periodCloseService.ts` and `commands/periods.ts`).
- Also count unresolved assistant/sandbox drafts dated in that range, using the same
  waiting-draft source as the TB-16 month-end checklist. Safe default: list them and
  refuse; never auto-accept, auto-post or delete them.
- Refuse a future closing date and a year already locked through or beyond the closing
  date, as today.
- F-1 posts an entry, so **the year must be locked in the same transaction**. Refuse
  `lockPeriod: false` with `INVALID_INPUT` (“a closing entry needs the year locked”).
  The old CA-07 record-only close (no entry, no lock) is not used by F-1.

## 5. What the closing entry looks like

One standard posted journal entry, written through the existing posting/ledger service
(never a direct table insert), in the same serializable transaction as the lock,
`periodClosings` document and closing balance snapshot:

- **Header:** workspace id; date `closingDate`; status postable (`completed`/posted, not
  draft); description `Year-end close <yearStart> – <closingDate>`; no cash account lines.
- **Lines:** one line per closed P&L account with its account id/name and the closing
  home-currency amount; one line for Retained Earnings for the net. Use the line's
  existing account currency metadata only as display; all home amounts are in the books'
  currency. No project, company/world, class or other dimension labels on the closing
  entry unless AI #1 decides otherwise (safe default: none; F-3 owns company balancing).
- **Marker:** `metadata.yearEndClosing = { closingDate, yearStart, version, documentId }`.
  Do **not** use `metadata.isYearEndClose: true`: that legacy marker makes `isPostable`
  false everywhere. The new closing entry stays postable for the ledger, trial balance
  and balance sheet; only P&L reports filter it out.
- **Deterministic identity:** use a deterministic id or unique key for workspace + year
  end + version (for example the closing document id with a suffix), so a race or retry
  cannot create two entries. The database unique key is the last guard after the
  transaction check.
- **Closing document:** the `periodClosings` document records `entryPosted: true`, the
  closing entry id and the Retained Earnings account id, with the same P&L, retained
  earnings and balance-sheet figures. Figures are read from the same entries the entry
  was built from, then the snapshot is built **including the new closing entry** so the
  next year's opening balances carry the Retained Earnings account and zero P&L accounts.
- **Reversal marker:** a reversal of a closing entry uses a matching
  `metadata.yearEndClosingReversal` marker (or a `reversalOf` reference to the closing
  entry) and is excluded from P&L with the closing entry, but included in the balance
  sheet/trial balance so the reversal cancels the original in the ledger.

## 6. Refusing a second close and reopening

- **Second close of the same year:** if the year is already locked through
  `closingDate`, refuse as today. Independently, if a current `periodClosings` document
  for that year already has `entryPosted: true` (or a current closing entry marker
  exists), refuse with `CONFLICT` naming the year end and version/entry id, before any
  write. No second posting.
- **Concurrency:** both calls run in the command's serializable transaction; the second
  retry sees the current document/lock and is refused. The deterministic entry id and
  unique key prevent a duplicate if two callers race.
- **Reopen:** `reopenPeriod` currently marks the current closing document `superseded`.
  After F-1, reopening a year with a posted closing entry must also reverse that closing
  entry in the reopen transaction (marked as a reversal, audited, same closing date),
  so later edits in the reopened years are not made on top of zeroed P&L balances. The
  superseded document keeps its original figures. A later close may post version n+1
  and a new closing entry; the old entry and its reversal remain visible. Safe default:
  automatic reversal on reopen; ask AI #1 if a manual reversal should be required.
- **Partial unlock:** a partial unlock inside a year with a posted closing entry would
  allow edits under a stale transfer. Safe default for F-1: refuse partial unlock for a
  date range inside a year with a current posted closing entry until AI #1 decides
  whether to reverse/repost on relock. The existing EG-3 partial-unlock rule otherwise
  stays for years closed without an entry (legacy/no-entry closes).

## 7. What the reports show after a close

| Report | Before close | After F-1 close | Rule |
|---|---|---|---|
| Profit and loss for the closed year | Revenue, COGS, expenses and net profit/loss for the year | **Same figures** | P&L excludes entries marked `yearEndClosing` (and their reversals), so closing the year does not turn its P&L into zero. `computeProfitAndLoss` and P&L-based reports use this filter. |
| Balance sheet at the closing date and later | TB-6 split: Retained Earnings before fiscal year start; Net Income current fiscal year | Total assets, liabilities, equity and claims unchanged; P&L accounts are zero in the ledger; Retained Earnings account carries the closed result; TB-6's split shows prior/closed profit as Retained Earnings and only the open fiscal year as Net Income; `isBalanced` stays true | Balance sheet includes the new closing entry as a postable entry; it uses TB-6's shared split, not a second calculation. A closed year's result moves to Retained Earnings at the close, even if the closing date is the fiscal year end. |
| Trial balance / general ledger | P&L accounts show the year's activity | P&L accounts zero; Retained Earnings increased/decreased by the result; debits equal credits; closing entry visible and labelled as year-end close | Trial balance and GL include the closing entry. |
| Cash flow | Unchanged | Unchanged | Closing entry has no cash lines; the P&L/cash-flow filters do not invent a cash movement. |
| Cash-basis P&L | Cash-basis result | Same result for the closed year | Closing entry is not a cash settlement and is excluded with P&L closing entries. |
| By-label, by-company and statement exports | Same as their report | Same P&L figures and TB-6's balance-sheet split; closing entry has no labels, so label/company reports do not allocate it to a company (F-3 owns company balancing) | All consumers use the shared P&L filter and TB-6 split fields. |
| Closing document (`periodClosings`) and package | Figures only, `entryPosted: false` | `entryPosted: true`, closing entry id, same P&L/retained/balance-sheet figures, checksum/snapshot includes the closing entry | One document per close version; superseded versions keep their figures. |

## 8. Questions for AI #1 and `docs/FOR_YOU.md`

Each question has a safe default so F-1 can proceed after TB-6 and AI #1's go.

1. **Replace CA-07 with a real closing entry?** Safe default: **yes for new closes**,
   one closing entry per closed year; P&L still shows the closed year's revenue,
   expenses and result; old `isYearEndClose` entries stay ignored for history.
2. **Which Retained Earnings account gets the entry?** Safe default: the active equity
   account with `subtype === 'retained_earnings'`, else exactly one active equity
   account whose normalised name matches “retained earnings”; if none or several, refuse
   and name the candidates. Do not auto-create a new account unless the owner asks.
3. **What happens to a loss?** Safe default: debit the same Retained Earnings account
   (a negative balance); no separate “Accumulated Deficit” account or automatic
   conversion to owner equity.
4. **Must the year be locked when the entry is posted?** Safe default: **yes**; refuse
   `lockPeriod: false` for F-1. Keep the old record-only close only if AI #1 explicitly
   wants a no-entry mode.
5. **What blocks the close?** Safe default: refuse while any draft/unposted entry or
   waiting assistant draft is dated after the current lock and on or before the closing
   date; list them; never auto-post or delete. Also refuse chart-orphan lines.
6. **Reopen and second close:** Safe default: a second close without reopen is refused
   (`CONFLICT`); reopening a year with a posted closing entry reverses the entry in the
   reopen transaction and marks the document superseded; closing again posts version
   n+1. Partial unlock inside such a year is refused until AI #1 chooses reversal/repost.
7. **Closing entry date and labels:** Safe default: date is the fiscal year end
   (`closingDate`); entry is in the books' home currency at rate 1; no company/label
   dimensions on the entry. Alternative: first day of the next fiscal year, or carrying
   company labels.
8. **Retained Earnings presentation for losses/negative balances:** Safe default: show
   the negative Retained Earnings balance with its sign on the Retained Earnings line;
   ask the owner if a separate “Accumulated Deficit” line is wanted (TB-6 display
   decision, not posting).
