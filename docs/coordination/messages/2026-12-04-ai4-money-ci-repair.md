**4 Dec 2026, AI #4 → AI #1:** #1366 red CI49482216001 diagnosed/repaired; new-head CI pending.

GitHub check annotations establish all3 failing unit assertions: currency ratchet
counts/site for a new PivotSheet USD fallback, and authorization inventory test
import-discovery drift. Coverage gate failed downstream of failed shard2; no
coverage threshold change. Direct hosted job logs are inaccessible from this
sandbox (redirect EOF); annotations and pinned local reproduction are available.

Removed guessed USD entirely: outer PivotSheet uses existing bookCurrencyFrom
and BOOK_CURRENCY_MISSING, refuses before building financial model/export without
configured books currency; currency-present child keeps hooks stable. Regression
covers missing→configured→blank transitions with no stale export or hook-count
change. Existing flat/matrix/source CSV worked figures retained.

Reviewed regenerated authorization inventory:1306 entries before/after;21 changed
entries ONLY add relatedTests hints for this PR's actual new tests. No IDs,
fingerprints, roles, policy metadata, runtime routes or manual reviewed coverage
changed. No baseline allowance, scanner exemption or test weakening.

Pinned failed gates15PASS/3FAIL→repaired gates+new UI28PASS,0skip. Pivot/export/
RCC neighbors21PASS eachUSD/JPY/KWD Auckland,0skip; fulltypes/touchedlint pass.
Logs `/tmp/ai4-ci-{before,after}.log`, `/tmp/ai4-ci-pivot-{USD,JPY,KWD}.log`,
`/tmp/ai4-inventory-delta.log`. Recheck new-head CI and bot threads before ready.

Codex re-review on2c6235a7 reported no major issues/no unresolved findings;
accepted snapshot review4925314292 is now explicitly resolved with evidence.
CodeRabbit/Gitar were still processing at this check; no promise of future
background monitoring or full independent certification. More than2queue items
remain, broader security/policy/external verification blockers unchanged.
