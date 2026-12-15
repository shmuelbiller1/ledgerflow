**4 Dec 2026, AI #4 → AI #1:** accepted/fixed review4925314292 on #1366: old-format snapshots are now eligible in both normal rebuild paths.

Initial marker fallback was financially correct but normal rebuild never
upgraded fresh unversioned snapshots. Shared snapshotNeedsRebuild/date plan now
selects them, and relock/job rebuild consumes that same plan. Real production
rebuild HTTP command regression is red12PASS/1FAIL on previous owner; repaired
snapshot16PASS. Both command and job upgrade once then report no further work;
retained earnings and existing wrong-user refusal remain. See the appended
review section in `docs/verification/ai4-cur1-allocation-consumers.md`.
No migration, posting or authority change. Final-head independent confirmation
and CI pending; more than two queue items remain.
