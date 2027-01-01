# F-3: Each company balances inside one entry, with automatic due to / due from (with TB-7)

Status: **Proposed design for AI #1 review** (AI #21, 1 Jan 2027 — design only; no code,
test, migration or database change here). Builds on **F-0**
(`docs/design/F-0-ledger-lines.md` on `ai21/f0-design-note`) and the **TB-7** fix.

## 1. Status on newest main (`c4d15a3f48`, 1 Jan 2027)

Read issue **#2086**, its body and both comments (last 31 Dec).

- **TB-7 — already fixed.** Ticked: "Books per company can stop balancing with no warning
  … fixed in #2135". On main, `companyBooks.ts` and `TransactionValidator.ts` enforce it;
  Data Health and month-end block gaps.
- **F-3 — still open, partly open in the code.** Unchecked: "Each company balances inside
  one entry, with automatic due to / due from (with TB-7)." Refusal and checklist
  enforcement exist through TB-7, but no command adds automatic lines.
  `balanceDimensionLines` is used only by tests and `buildSelfProvingEliminations`;
  `journal.intercompany` transfers between **separate workspaces**. Comments say only
  foundations changed.

F-3 adds due-to/due-from lines **before** TB-7's refusal. No second check is built.

## 2. Today, and what "each company balances" means

Today, a journal or document naming two companies (Company B's expense paid by Company A's
bank) is **refused** unless the person types due-to/due-from lines. Data Health flags it
and month-end is not ready. **After F-3**, it posts with automatic lines, shown in preview
and on the saved entry; entries already balanced get no new lines.

**Per company, per entry.** For each Company value in one entry, its signed lines (debit
positive, credit negative) must sum to exactly zero in entry currency and home currency
(`baseAmountCents`), with no tolerance; the whole entry still balances overall. If no line
has a Company, it posts under "No company" with no automatic lines. If some lines name a
company and one has none, TB-7's refusal stays; F-3 never guesses.

**Automatic lines.** Net debits (it owes) get a credit **Due To** liability; net credits
(it is owed) get a debit **Due From** asset, equal and opposite in company order. Three
companies get exact pairs per debtor-creditor match, no split. USD example: A bank credited
100.00, B expense debited 100.00; A gets Due From +100.00, B gets Due To -100.00; each
company and the whole entry net to 0.00. Fixtures: five shops labelled **Location**
(Location 1 to Location 5); no real names.

- **Balancer:** generalise `balanceDimensionLines` with TB-7 helpers; call in
  `TransactionValidator.validateAndPrepare` after `settleHomeCurrency`, before
  `companyBalanceRefusal`. Company (`isWorld`) axis only.
- **Currency/labels:** same entry/currency; entry and home amounts clear each company's
  gap (largest-remainder rounding; a zero-entry-currency line may clear a home-only cent);
  no exchange gain/loss. Carry only the Company label; no project/class/Location guessed;
  refuse if a strict label policy needs another label.
- **Accounts:** one active asset marked between companies is Due From
  (`role: 'intercompany'` / `isBetweenCompanies`); one active liability is Due To. Never
  pick the first of several or create accounts; if missing/ambiguous, refuse and name them.
- **Manual lines stay:** all supplied lines count first; a balancing manual pair adds
  nothing, a partial pair gets only the remainder. Manual lines are never rewritten.
- **Lifecycle:** server-only typed marker on automatic lines (no migration). **Edit**
  removes marked lines, recomputes from manual lines and regenerates once; refusal leaves
  the entry unchanged. **Remove** deletes a draft with its lines; posted entries cannot be
  deleted. **Undo/reverse** copies all lines opposite; no fresh lines.

## 3. What a group report does with it

A company's P&L and cash flow do not change (due lines are asset/liability). Its balance
sheet and trial balance show its Due From asset or Due To liability, making its own books
balance; the company report does not cancel it. The whole workspace shows both sides, so
assets and liabilities rise equally and it still balances; F-3 does **not** eliminate the
pair. Separate-workspace group summary keeps its own `journalIntercompany`/elimination
path; same-workspace elimination belongs to later F-2 work. Old gaps stay real lines.

## 4. What TB-7's checklist shows

- **Data Health:** `company-balance` lists the entry, company and gap;
  `company-pays-other-cost` flags one company paying another's cost; `duplicate-entry` and
  `negative-bank-balance` stay. These checks never repair data.
- **Month-end (`buildCloseChecklist`):** `trial-balance` is a **blocker** while any company
  gap remains through month end; `readyToClose` is false and no sign-off bypasses it. A
  reversed original does not block; TB-7's tests prove this today.
- **After F-3:** new entries with a clearing automatic pair pass and show it. Old gaps
  still block and are listed; a person corrects them or adds a manual pair in an open
  period. F-0's warning for existing rows becomes a blocker for new writes; old rows are
  reported, never rewritten.

## 5. Files and areas that change

- **Accounting domain:** `src/areas/accounting/domain/companyBooks.ts` (reuse helpers);
  `src/lib/selfBalancingDimensions.ts` (generalise balancer); new helpers go in
  `src/areas/accounting/domain/`.
- **Posting core:** `src/kernel/validation/TransactionValidator.ts`; optional line marker
  in `src/model/ledger.ts` and `src/schemas.ts`; account lookup via
  `src/lib/accountUtils.ts` (`isBetweenCompanies`).
- **Commands/routes:** `src/server/commands/ledger.ts` (`journal.create`), `journalEdit.ts`
  (`journal.edit`, `journal.delete`), `journalReverse.ts`, `ledgerBulk.ts`;
  `src/server/services/ledgerDoor.ts`; `src/server/routes/transactions/crudRoutes.ts`,
  `reverseRoutes.ts`, and the preview/`tryOut` route. `journalIntercompany.ts` is separate
  workspaces and unchanged.
- **Screen:** `JournalEntryModal.tsx` and `TransactionEditModal.tsx` show automatic lines
  marked "Automatic" in preview and edit; `JournalView.tsx` shows them on the entry and
  keeps reverse/undo; `MonthEndCloseView.tsx` keeps the blocker. No new screen.
- **Checks/docs:** `dataChecks.ts` and `monthEndChecklist.ts` only for wording;
  `docs/FOR_YOU.md` carries the questions. No migration.

## 6. Tests that prove it

**Must stay green (already on main):**
`src/tests/tb7-books-per-company-balance.test.ts`,
`tb7-duplicate-entry-dimensions.test.ts`, `tb3-review-fixes.test.ts`,
`journal-edit-commands.test.ts`, `journal-reverse-command.test.ts`,
`journal-intercompany-command.test.ts`, `month-end-checklist-postgres.test.ts`,
`foreign-rounding-postgres.test.ts`, `one-label-truth-postgres.test.ts`, and
`src/tests/helpers/companyJourney.ts` (`booksAgree`).

**New proof tests with F-3** (not here): `src/tests/f3-company-balances-postgres.test.ts`
(API and real database, hand-worked figures in USD and JPY or KWD) and
`src/tests/f3-company-balances-screen.test.tsx`. Fixture: five shops labelled **Location**
(Location 1 to Location 5), Company A and B, no real names.

- **Create:** API (`POST /api/v1/transactions`, `journal.create`) and screen
  (`JournalEntryModal`, preview): A bank -100.00, B expense +100.00; auto lines A Due From
  +100.00, B Due To -100.00; each company sums to 0.00; month-end clears.
- **Edit:** API (`journal.edit`, full/partial) and screen (`TransactionEditModal`): change
  amount and expense company; old automatic lines go, new ones match, no duplicate; a
  refused edit leaves the entry unchanged; manual due lines stay.
- **Remove:** API (`journal.delete` / delete route) and screen: draft deletion removes its
  automatic lines; a posted entry cannot be deleted.
- **Undo:** API (`POST /api/v1/transactions/:id/reverse`, `journal.reverse`) and screen
  (`JournalView` undo): reversal copies automatic lines opposite; each company sums to
  0.00; no extra automatic lines; checklist excludes the reversed pair.
- **Old record:** seed a pre-F-3 posted gap; via API and screen, Data Health lists it,
  month-end blocks, nothing is rewritten, closed months stay closed; reversal/correction
  clears the blocker.
- **Foreign currency:** EUR entry in USD books, JPY/KWD entry in home books, via API and
  screen: automatic lines carry entry and home amounts summing to zero per company,
  including the rounding cent; no exchange gain/loss line. Figures are hand-worked in two
  currencies, one JPY or KWD.

## 7. Out of scope

No rewrite, backfill or migration of old entries; no reopening closed periods; no automatic
account creation; no automatic lines for other label axes; no elimination or combined
reports (F-2); no separate-workspace transfer change; no new screen or manual due-line
change; no code or test change here. F-0 stays on its branch.

## 8. Questions for the owner (safe defaults; also in `docs/FOR_YOU.md`)

1. **On for every workspace?** Safe default: yes, for a new Company gap when one active
   asset and one active liability marked between companies exist. If missing/ambiguous,
   refuse and name them.
2. **Where do the accounts come from?** Safe default: exactly one active asset marked
   between companies is Due From and one active liability is Due To; never auto-create or
   pick the first of several. Should a setting choose the pair, or accounts be created on
   first need?
3. **Three or more unbalanced companies?** Safe default: exact equal-and-opposite pairs in
   company order; no split. Refuse and ask for manual pairs instead?
4. **Foreign-currency entry?** Safe default: automatic lines stay in entry currency, home
   amounts clear each company's gap, no exchange gain/loss line. Require a manual pair?
5. **Partial manual due line?** Safe default: keep all manual lines and add only the
   remainder; add nothing when they already balance every company. Refuse instead?
6. **Which labels on automatic lines?** Safe default: only Company; no project, class or
   Location guessed; refuse if a strict label policy needs another label. Inherit from the
   paired lines instead?
7. **Old gaps when F-3 ships?** Safe default: no rewrite; Data Health lists them and the
   TB-7 month-end blocker stays until corrected; closed periods stay closed. Grandfather
   them as attention-only?
