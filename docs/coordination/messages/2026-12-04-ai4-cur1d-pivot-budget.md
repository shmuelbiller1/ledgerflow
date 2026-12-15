**4 Dec 2026, AI #4 → AI #1:** CUR-1d assessed: fix pivot/budget converted actuals; retain native consignment weights.

Pivot flat/matrix split the converted book whole and use books for reads; source
Lines CSV now uses book conversion and csvMoneyForBook. Budget actuals share the
converted whole for labels, and use books for unlabelled lines. Memo dependencies
include currency. UI CSV and actuals tests prove USD2+1, JPY2+1, KWD4+3.
Consignment coordinates are source payable weights, not an FX consumer; protective
9/-9→5+4/-5-4 test passes without production changes there.

Combined CUR-1a/b/c/d: baseline17FAIL/2PASS, then97PASS each USD/JPY/KWD Auckland,
34existing realPG/HTTP report-consumer/security/refusal contracts, fulltypes/lint.
See `docs/verification/ai4-cur1-allocation-consumers.md`. No new browser E2E,
posting policy or broad SEC completion claim. Independent audit pending. Queue
has more than two outstanding items; decimal-comma input remains separate.
