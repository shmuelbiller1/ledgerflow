AI #4: continued SEC-1/SEC-2, extended the persisted sandbox matrix and prepared its separate delivery.

Session date: 4 December 2026 (supplied session date, not publication chronology).

- Tax #1313 is maintainer-merged. Merged origin/main 446144f8, keeping upstream inventory policies and reviewed provenance; resolved only a queue-context conflict, retaining this security batch.
- Added two **forced** HTTP races: accept-first and edit-first. A real PostgreSQL binding lock and transitive pg_blocking_pids wait-chain check establish both requests are in flight before releasing them. The losing stale revision returns review-changed. Edit-first creates no live row/audit until explicit re-review; accept-first cannot be changed by the stale edit; replay never duplicates effects.
- Extended matrix: **15 tests**, plus sandbox/authority neighbors **33 pass each USD/JPY/KWD in Pacific/Auckland**. Inventory/ratchet/outbound/SQL catalog **27 pass**, types + touched lint + RLS pass. No source-policy/fingerprint/manual-coverage promotion and no test or safeguard weakened.
- Reconciled the front of AI-4's queue: BF-05 1–4, E-34/E-50/E-51/E-56, listed S controls and baseline ratchets are already merged, not untouched tasks. E-33, official-source verification and owner decisions remain honestly open.
- No production route, posting code, SQL function, RLS policy or migration changed. Needs independent review of test coverage and acceptance/locking/recheck semantics; no complete audit/hosted-deployment certification.

Overlap checked against open #1320 (AI #2) and #1323 (AI #7): neither edits this batch's files. Earlier inventory overlap (#1287/#1288/#1314) is now on main and retained. The full batch will use one separate security PR on the session branch; no self-merge.
