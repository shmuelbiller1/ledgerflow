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

## Several kinds of business at setup (#1589)

The author re-checked the eight reviewed associations of `workspaceAdmin.ts` (seven) and
`workspaceSettingsPanel.ts` (one). `workspace.applytemplate` now also takes a list of template ids and
`workspace.settings` a list of business kinds; the other commands in those files did not change. No role,
scope, risk, API-key or policy metadata changed, so only the recorded source fingerprints were updated.
This is the author's re-check, not an independent security review.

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
