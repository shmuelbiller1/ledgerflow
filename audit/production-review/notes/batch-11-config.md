# Batch 11: config, scripts, api, sdk, templates (93 files, 41,399 lines) (done)

**Method.** Most of the lines are `package-lock.json` (17,764) and the generated `assistant/tools.json` (11,521). Read every file that runs in production or writes to it: `server.ts`, `api/index.mjs`, `vercel.json`, `vite.config.ts` (build `define`, service worker caching), `index.html`, `src/App.tsx` routing, `src/firebase.ts`, `sdk/ledgerflowClient.ts`, `assistant/gemini.ts`, the Supabase email templates, and the operator scripts (`grant-admin`, `recompute-document-tax`, `verify-backups`, `restore-drill`, `check-prod-env`, `generate-supabase-config`, `vercel-csp`, `build-email-templates`, `load/*`). Dev-only tooling (codemods, CI metrics, ratchets, Playwright helpers, atlases) was skimmed for anything that touches a real database or deployment.

## Read and found correct
- **`server.ts`:** every router is mounted behind `authenticate` / `apiAuthenticate` except the public ones by design (public invoices with their own limiter, invites, email-event webhook with a secret token, cron with `Bearer CRON_SECRET`, status). `aiRouter` has no mount-level auth but each route uses `requireAiUser` (batch 05). CSRF runs before the body parser; webhooks are registered before it so their raw bodies verify.
- **`api/index.mjs`:** caches the app promise and drops it on a failed start, so a cold-start error is retried.
- **`vercel.json`:** HSTS with preload, `nosniff`, `X-Frame-Options: SAMEORIGIN`, `strict-origin-when-cross-origin` (token paths `/i/`, `/c/`, `/e/`, `/invite/` do not leak cross-origin and carry `X-Robots-Tag: noindex`). The enforced CSP still allows `script-src 'unsafe-inline'`; the report-only policy drops it (staged rollout S-23, already noted in batch 03). The CSP is checked against the Supabase project at build (`scripts/vercel-csp.ts`).
- **`vite.config.ts`:** the service worker uses `NetworkOnly` for every same-origin `/api/` request and every Supabase host or `/auth|rest|realtime|storage|functions/v1` path, so no financial or auth response is cached on the device; hashed assets are cached with HTML fallbacks refused. `define` exposes only `NODE_ENV`. `allowedHosts: ['.e2b.app']` is dev-server only.
- **`sdk/ledgerflowClient.ts`:** retries a POST only when it carries an `Idempotency-Key`, and both routes it posts to honour the key (`routes/transactions/crudRoutes.ts:148`, `bulkRoutes.ts:19`). 429s are retried with `retry-after`.
- **`assistant/`:** model function calls are routed only to the sandbox door (`/api/v1/sandboxes/:id/steps|tools`), with a strict name pattern; the server decides what can be drafted.
- **Email templates:** standard `{{ .ConfirmationURL }}` links; the built files match the sources apart from brand substitution.
- **`scripts/grant-admin.ts`:** sets the admin claim and profile and writes the same audit row as the in-app grant.
- **`scripts/recompute-document-tax.ts`:** dry run by default; `--apply` needs `--uid`. Its service (`taxRecomputeService`, earlier noted as having no in-app caller) is reachable through this script. A rerun is safe: `lib/taxRecompute.ts:62` counts the script's own posted adjustments, so a corrected document shows no difference. Entries go through `TransactionValidator` (lock date) and leave an audit row.
- **`scripts/restore-drill.mjs`:** refuses anything but a localhost `lf_test*` database and drops only the temporary database it created.
- **`scripts/verify-backups.ts`:** read-only (Management API GET) and fails closed.
- **`scripts/load/*`:** defaults to `http://localhost:3000` and needs an explicit workspace and test account.
- **Dependencies:** `npm audit --omit=dev` reports 0 vulnerabilities (P-11-1).

## Minor candidates (not registered)
- **`scripts/check-prod-env.ts`** does not check `CRON_SECRET`. Without it, `/api/cron/*` refuses every call (fails closed), so on Vercel the daily jobs silently never run; the preflight lists the scheduler only as a manual check. `schedulerState` reports it at runtime.
- **Supabase auth settings** (confirmation, redirect allow-list, password rules, MFA, token lifetimes) are not in the repository (no `supabase/config.toml`); they live in the Supabase dashboard and were not reviewed.

**Result:** no new finding.
