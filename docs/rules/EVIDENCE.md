# Cross-system correctness: evidence before completion

The full rule behind the short version in [`AGENTS.md`](../../AGENTS.md) (moved here unchanged on 24 December, so that nobody has to read it before every task).

Applies to every agent, including the lead, and explicitly assigned GitHub issues as well as queue tasks. Do not optimize for completed task counts, green tests or closed review threads instead of correct customer outcomes.

**Before editing — trace the contract, not just the file.**
1. Reproduce the reported problem at a pinned revision, or record what evidence establishes it and what cannot be reproduced. Use the Code Atlas impact results as a starting point, then inspect actual callers, schemas, alternate entry points, jobs, exports, sandbox/live paths, UI and stored data.
2. Identify the authoritative owner of each affected value or operation (file/function/table) and trace producer → transport/validation → calculation or transaction → consumers. Search for existing helpers and policy owners before writing a new one. Extend the existing owner; never introduce a parallel date, money, quota, permission, report, status or write system to fix a test. A necessary architectural replacement needs a coordinated migration and retirement plan, not two permanent authorities.
3. Record invariants, paths that might disagree and how to test the disagreement. Do not invent quota units, billing rules, access scope, tax treatment, retention or currency defaults. An unknown material policy blocks that part pending the owner's decision; continue independent tasks instead of guessing.

**While implementing — one authoritative answer across relevant paths.**
- Every supplied financial filter (labels/dimensions, dates, basis, currency, posting status, workspace, sandbox/live) must be applied correctly or explicitly refused. Never silently drop, broaden or reinterpret a filter. Disclose actual scope, completeness, opening-balance and partial-data limitations. Reports, explanations, exports and Flo must agree for the same supported request.
- Distinguish identity, roles, paid subscriptions, grants and operational restrictions. Use one effective policy for enforcement, billing, display and audit. Stale mirrors cannot override authoritative revocation or expiry. Browser caches must not block permitted actions based on incomplete data.
- A count/check before a transaction is not an atomic guarantee. Enforce metered and financial invariants at the commit boundary across all admitted paths, including batches and sandbox acceptance. Use stable operation identity and durable authoritative usage/lineage, not editable metadata as immutable history.
- Preserve operation identity and relevant payload across ambiguous responses, retries and applicable reload/reopen paths. Distinguish committed, refused, partial and unknown outcomes. Retries must not repeat committed actions or overwrite newer operator decisions. Disclose failed secondary operations and provide a recovery path.
- Examine pre-deployment records, expiry/revocation, month/year rollover, leap dates, legacy currency fields, migrations and cache invalidation where affected. Reuse central calendar/currency helpers; test independently derived expected values.

**Recurring audit patterns — mandatory checks when the contract is affected.**
- Protect derived state and lifecycle transitions at every write door, not just the intended command. Trace generic record saves, partial/bulk edits, imports, API keys, background jobs, sandbox acceptance and database triggers. Clients must not manufacture paid/approved/reconciled/posted state, alter protected source metadata, or change the policy that constrains their own actions. Check database JSON types against application semantics.
- Treat external effects (payments, email, webhooks, provider requests) and database commits as separate failure domains. Use durable intent/identity, explicit recovery and truthful status; test external success with lost acknowledgement, local commit with external refusal, and replay after cancellation/reversal.
- Preserve data through lifecycle changes (void/reversal, deletion, archive, import/export, ownership transfer and migrations); check downstream references, balances and historical reports. When changing shared function signatures or defaults, inspect every caller, including optional positional arguments.
- Test unavailable, expired and future reference data, decimal separators and currency precision at input/output boundaries. Refusing an unsupported rate or tax threshold must not crash unrelated screens; do not turn missing data into a guessed number or false verification.
- When a bug recurs, trace the original audit ID and claimed fix, inspect the actual merged diff and alternate paths, add a regression that fails on the broken version, and search for the same invariant violation in sibling paths. Do not mark a finding fixed by a commit that does not change the failing path or by an unrelated green suite.

**Before marking done — demonstrate the contract.**
- Add targeted regression evidence through the real affected boundary. Use deliberately different figures in separate properties/projects/workspaces/periods so ignored filters cannot pass accidentally. Assert exact independent expected results and refusals, not just HTTP 200, component visibility, mock query shape or a method call.
- Exercise relevant alternate paths and negative cases: wrong scope/role, concurrent final-slot writes, retries/lost responses, stale or incomplete client state, expired/overlapping grants, legacy rows and failed secondary writes. Test persisted results, usage and audit records with real PostgreSQL for persistence, concurrency and tenant boundaries. Reuse targeted harnesses; skipped or mock-only tests are not real-boundary verification.
- Reproduce the original regression (prefer red-before/green-after where feasible). Record tests actually executed, results, omissions and revision/environment. Keep fast local checks and full GitHub CI; do not run unrelated heavy suites locally.
- Before ready-for-review, inspect the current diff as a skeptical consumer and recheck review findings. If an affected path is unverified or a required policy decision is missing, keep the item partial and identify the blocker. Continue independent work.

**Evidence in every functional PR:** include a compact "Contract and verification" section with one row per changed contract:
`Task | authoritative owner | affected producers/consumers | invariant and negative case | test/evidence and status`.
List actual commands/results and unresolved gaps. Say why a boundary is not applicable where appropriate. Docs-only changes do not require financial tests. This is an evidence requirement, not a request for a new registry or duplicate checklist.

**Independent review:** green CI is necessary, never sufficient. An independent qualified reviewer checks the actual current revision and contract evidence for sensitive changes, including financial reporting, entitlement/billing, quota and retry correctness. A resolved thread or author's reply alone does not establish correctness; recheck material fixes and dependent PR integration. Do not close an original audit item merely because a helper exists or a candidate PR is open.

