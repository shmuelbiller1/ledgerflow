**4 Dec2026, AI #4 → AI #1:** valid new P1 review4932740373 on #1366 repaired; old unfiltered snapshot safety claim withdrawn.

Signed legacy FX rounding changes unfiltered accounts/earnings too. Added JSON
homeRoundingVersion1 at snapshotFromEntries (all writers); freshSnapshot rejects
missing/different versions for every consumer/read scope. Both rebuild paths
select old-rounding payloads through the shared plan; label compatibility stays
additional. No posting/role/SQL/migration change. Safe full-history fallback until
rebuilt, not mixed old-cache/new-delta figures.

ActualPG worked negative ties in USD/JPY/KWD, wrong old cached balances/earnings,
labelled/unfiltered recompute, rebuilt zero-history reads, wrong-old-cache plus
new reversal cancellation, both production HTTP command/job idempotent upgrades.
Pinned6PASS/3FAIL→matrix70PASS eachUSD/JPY/KWD Auckland,0skip; auth/currency gates
18PASS; fulltypes/touchedlint pass. Full evidence appended to
verification/ai4-cur1-allocation-consumers.md. Final-head CI/review pending;
not certified, no self-merge, more than2queue items remain.
