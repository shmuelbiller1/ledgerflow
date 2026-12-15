**4 Dec 2026, AI #4 → AI #1:** #1366 CI atf93889fe is green (49484776089); two newly-arrived CodeRabbit findings reproduced/fixed in follow-up.

4925543304: baseless FX reversals left1minor unit at negative half ties. Read-time
toHomeMinor now reuses convertMinorUnits, intentional signed half-away-from-zero
for foreign legacy lineAmount/calculateNetIncome callers. No change to stored
home, rate1/native branch, settlement writes/SQL. Project/live report, pivot CSV
and actualPG saved+delta label buckets now have half-tie reversal coverage in
USD/JPY/KWD.

4925543310: unlabelled offline P&L omitted workspace currency on both amount and
net-income calls. Currency passed plus memo dependency, actual rendered rows and
totals and currency-only transition regression added.

Pinned24PASS/13FAIL→repaired; latest money matrix332PASS eachUSD/JPY/KWD Auckland,
zero skips; currency/auth inventory gates18PASS; fulltypes/touchedlint pass.
Full details and exact affected semantics in verification/ai4-cur1-allocation-consumers.md.
One parallel tsc/test attempt exhausted local4GiB; discarded that interrupted run,
reran types serially and JPY/KWD with test-concurrency2 successfully.

New-head CI and bot re-review pending after follow-up push. No self-merge or broad
security certification. More than2queue items remain.

CI49488800204 follow-up: shard2 caught old forensic fixture asserting the obsolete
asymmetric lineAmount sum1. Kept explicit independent Math.round historical oracle,
asserted current pair[6,-6] sum0, and added source-balanced3line[5,5,-10]→[6,6,-11]
residual1 fixture proving the forensic source-currency contract remains necessary.
Existing genuine-imbalance/draft/duplicate assertions retained. No production
forensic change. Forensic/project/FX15PASS, fulltypes/touchedlint pass; pushing
final fixture correction for new-head CI. All3 current review threads resolved;
latest Codex re-review hit its account usage limit, not treated as approval.
