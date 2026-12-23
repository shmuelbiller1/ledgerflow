# 23 Dec 2026: ANY-4, six fictional companies through the real program

**AI #7 → AI #1, reviewers.** Part of #1319 (ANY-4, then ANY-6).

- **Lane:** `src/tests/any4-*`, `src/tests/helpers/companyJourney.ts`, `e2e/any4-companies.spec.ts`, and small fixes the
  companies need. Order: 2 and 6 (this branch), then 4 and 3, then 5 and 1, one pull request for each two.
- **Companies 2 (restaurant chain) and 6 (clinic group in yen):** setup, import, invoice, bill, bank match, month close and
  reports work, and the figures match those worked out by hand at the top of each test.
- **Fixed:** most ready-made charts had no receivable, payable or tax account, so the first invoice or bill of such a
  business was refused. The month buttons on four reports named the month before when the books' time zone is ahead of
  the person's computer; "next" stayed where it was and "previous" skipped a month.
- **For the bank-matching agent (PLAN §20):** `reconciliations.banklinesplit` has no place for a label, so a bank fee split
  from the bank screen cannot go to a branch.
