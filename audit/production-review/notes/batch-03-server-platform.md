# Batch 03: server platform (auth, config, db, http, jobs, middleware, reports, storage, utils)

Status: **done**. 62 inventory files plus 3 new ones (`db/pg/booksVersion.ts`, `reports/agingSettlements.ts`, `reports/documentVoidDates.ts`).
Findings: PR-015, PR-016, PR-017, PR-018, PR-019. The "checked and found correct" items are listed in FINDINGS.md under Batch 03.

Probes:
- `probes/p03-ssrf.ts`: IPv6-literal cases against `resolveSafeTarget`.
- Live loopback test, written inline in PROBES.md (P-03-1b).
- `probes/p03-sales-by-item.ts`: tax-inclusive invoice versus `buildInvoiceLines`.

## Per-file notes

| Area | Files | Notes |
|---|---|---|
| auth | apiAuthenticate, assistantToken, requestUser, supabaseAuth, systemJobAuth, workspaceRole | Correct; see FINDINGS. `isEmailConfirmed` caches a positive result for the process lifetime (fine). The API-key user's email is the fixed `developer@ledgerflow.io` in audit lines (cosmetic). |
| config | assertStartupConfig, env | When NODE_ENV is missing, a `.ts` entry point defaults to development, which fills SESSION_SECRET, SYSTEM_SALT and INVITE_SECRET with dev values. Production builds default to production. Noted, not a finding. |
| db | firestore, slowQueryLog, pg/* | `encodeValue` turns a bigint into Number silently (precision loss above 2^53; no money path sends a bigint). `createBinding` counts open sandboxes and inserts in a single statement but takes no lock, so two parallel creates can exceed 3 (Info). `booksVersion` hashes `id:xmin` per table (sound). |
| http | apiRequestLog, contentSecurityPolicy, cspViolations, ledgerWriter, origins, requestContext, safeRequestTarget, securityMiddleware, serveApp, serverKit, sparseFields | PR-018 and PR-019 (`handleApiError` echoes messages). The enforced CSP still allows `script-src 'unsafe-inline'` until `CSP_TIGHTEN=enforce`; the tightened policy is report-only by default. That matters for the `EmailSettings.tsx:220` `dangerouslySetInnerHTML` lead in batch 10. `apiRequestLog.ip` takes `X-Forwarded-For` as sent (log only). |
| jobs | jobRegistry, schedulerState, standaloneScheduler | A claim document per due time stops two servers both running the daily job. A boot pass runs only for `recurring`, which is idempotent per date. |
| middleware | csrf, periodLock, planCapacity, rateLimiters, sharedRateLimiter | PR-017. The shared limiter fails closed (503). `requirePlanCapacity` reads limits before any membership check, so a 404 versus 402 response reveals whether a workspace ID exists (IDs are random; Info). |
| openapi | openapi.ts | Static description. |
| reports | byLabel, explain, groupAccounts, itemReports, readScope, referenceReport, reportOpening, agingSettlements, documentVoidDates | PR-015. `groupAccounts` rounds each account's translated amount separately, so a consolidated line can be off by ±1 cent per account; the CTA line is supplied by the caller (not checked here). The inventory valuation past-date path uses stock history (ISS-131). |
| storage | supabaseStorage | Recursive prefix delete is guarded by `guardEffect`, so it cannot run inside a sandbox. |
| utils | assetCommandRoute, commandExecutor, commandResponses, fileValidation, formatTzDate, idempotency, journalDocumentAnswer, ledgerBatchCommandRoute, legacyCommandRoute, legacyPostingAnswer, logSafe, logger, safeFetch, urlHelper, zip | PR-016 and PR-019. `executeIdempotent` replays a legacy key without checking actor or payload (the key is workspace-scoped; Info). `fileValidation` labels any NUL-free file as `text/csv` (by design). |
