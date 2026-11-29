# currency-handoff/

Reference material for the currency ratchet. It is built in a new session from `main`; see `HANDOFF.md`.

| File | What it is |
|---|---|
| `HANDOFF.md` | The spec: measured counts, failure triage, the confirmed bug CUR-1, scanner rules, the CI job and lanes |
| `currency-scan.prototype.ts` | Prototype AST scanner (`OUT=… npx tsx currency-scan.prototype.ts`) |
| `currency-sites.prototype.json` | Its output: 1,372 sites (kind, file, line, text) at `main` 9dd307eb |
| `lf-test-currency.patch` | The 5-line measuring hack used for the JPY/KWD runs. **Do not merge as is** (see HANDOFF §3) |
| `known-failures.JPY.json`, `known-failures.KWD.json` | Every failing leaf test, with error, expected, actual and category |
