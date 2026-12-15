# TRUTH_AUDIT 2026-12-15

**Audit basis:** origin/main at commit `a4dd37a` (DR1 #1322)
**Audit scope:** Issues #1067 and #1335, then all other open issues, then docs/OPEN.md rows, then tracker files
**Rule:** Code on main is the only truth. Docs, issue boxes, and trackers often disagree.

---

## TOTALS

| Verdict | Count |
|---------|-------|
| DONE | 46 |
| PARTIAL | 16 |
| OPEN | 27 |
| STALE-TICK | 0 |
| DUPLICATE | 0 |
| NEEDS-OWNER | 7 |

---

## ISSUE #1067: Flo agent-first — VERDICT: PARTIAL (implementation done, UI/TT documentation gaps)

**Issue body:** Flo agent-first: opt-in conversation memory, TokenForge compression, and free-first cached tax tools

### Section A: Optional conversation memory (default OFF)

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| A: "Remember conversations across sessions" switch, initially OFF | **DONE** | `conversationMemory.ts`: DEFAULT_MEMORY_SETTINGS.enabled = false; `conversationStore.ts`: readMemorySettings/saveMemorySettings; `assistantTurnHandler.ts`: reads settings, OFF unless person turned it on; `FloMemorySettings.tsx`: UI switch component; `Copilot.tsx:209`: renders FloMemorySettings; `src/tests/flo-memory-ui.test.tsx`: tests "memory is off, loads only when opened, and the switch saves for this workspace" and "a quick second change keeps the first one" | — |
| A: Scope to signed-in user AND workspace; server-enforced auth/role checks, tenant isolation, retention | **DONE** | `conversationStore.ts`: all queries scoped by workspace_id + user_id; `assistantTurnHandler.ts`: validates workspace membership; MEMORY_RETENTION_DAYS = 365; applyRetention runs before every read | — |
| A: Do not persist API credentials/tokens in memory | **DONE** | `conversationMemory.ts`: redactSecrets() strips sk_/pk_/rk_/whsec_/xox/ghp/AIza/lf_id_/hex/JWT/Bearer/card patterns before storage; `conversationStore.ts`: appendMessages calls redactSecrets | — |
| A: Preserve ordered original messages separately from summaries, with auditable IDs/timestamps/versions/provenance | **DONE** | `conversationStore.ts`: conversationMessages table has seq, role, content, created_at, version, provenance; exportMessages returns all with version/provenance; clearMessages marks cleared_at | — |
| A: "Continue what we were doing yesterday" — resume specific task with prior messages, decisions, unresolved questions, sandbox proposal IDs | **PARTIAL** | `assistantTurnHandler.ts`: reads messages, planContext builds context; proposal IDs are in the system; re-checking proposal validity/expiry is in sandboxReview | No explicit "continue yesterday" UI flow or prompt; resumption is implicit via memory ON + context |
| A: Existing stateless Flo behavior unchanged when OFF | **DONE** | `assistantTurnHandler.ts`: when memory?.enabled is falsy, history = null, renderScreenChat used instead; Copilot.tsx sends only {question} as issue states | — |
| A: Keep working for viewers and read-only users | **DONE** | `assistantTurnHandler.ts`: readOnly mode uses LIVE_READ_TOOLS, memory handling same path | — |

### Section B: Budget- and age-triggered compression / TokenForge reuse

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| B: Compress after 1/7/30 days OR when context exceeds 8k/16k/32k tokens, whichever first | **DONE** | `conversationMemory.ts`: planContext() checks ageLimit OR historyTokens > budget; COMPRESS_DAYS = [1,7,30]; BUDGET_TOKENS = [8000,16000,32000]; DEFAULT uses 1 day, 16k | — |
| B: TypeScript port of TokenForge routines (token counting, dedup, facts guard, compact rendering, budget planning, source mapping) | **DONE** | `conversationMemory.ts`: countTokens(), dedupe(), extractFacts(), factsKept(), summarize(), planContext(), renderHistory() with source mapping via seq numbers | — |
| B: Do not confuse text dedup with semantic memory; build task/state summary + retrieval of relevant originals | **DONE** | `conversationMemory.ts`: summarize() produces lossy summary with facts listed; originals kept in storage; planContext returns omitted[] list for retrieval; facts guard ensures amounts/dates/IDs survive | — |
| B: Never silently drop material under token cap; preserve originals; make omitted material retrievable | **DONE** | `conversationMemory.ts`: planContext() lists omitted message numbers in `omitted` array; renderHistory shows "[Messages #N, #M are left out here and kept in storage]"; originals never deleted by compression | — |
| B: Only compact stale/older segments; keep recent turns directly accessible; idempotent, retry-safe, debounced, concurrency-safe | **DONE** | `conversationMemory.ts`: KEEP_RECENT = 6 newest stay word-for-word; `conversationStore.ts`: appendMessages retries on key conflict (23505) with exponential backoff, MAX_APPEND_ATTEMPTS = 50 | — |
| B: Test named entities/numbers, conflicting corrections, delayed follow-ups, cross-day continuity, workspace switching, deletion/disable, 8k/16k/32k thresholds, prompt injection, cost measurements | **DONE** (unit) / **OPEN** (integration) | `flo-memory.test.ts`: tests facts, corrections ("not $500, $50"), budgets, prompt injection fence, token caps, performance | No end-to-end integration test with real assistant turns + memory ON/OFF + workspace switching |

### Section C: Shared US tax tool for Flo and invoice UI

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| C: Extract OpenTaxRate logic to single server-side service; both invoice /api/v1/tax/address-rate and Flo lookup_us_sales_tax call it | **DONE** | `usTaxService.ts`: single lookupUsSalesTax(); `usTaxLive.ts`: lookupUsSalesTaxFor() used by both; `externalDataRoutes.ts`: taxDataRouter.get('/address-rate') calls customerAddressRate → lookupUsSalesTaxForTool → lookupUsSalesTaxFor; `assistantToolDefinitions.ts`: lookup_us_sales_tax tool | — |
| C: Lookup order: 1) valid cache, 2) keyless free OpenTaxRate, 3) paid fallback within budget | **DONE** | `usTaxService.ts`: lookup() tries cache first, then free (ask(undefined) — no key header), then paid (takePaid() budget check before ask(apiKey)) | — |
| C: Keyless public tier: 10/min, 300/day per server IP; rate limiting, coalescing, bounded timeouts, global/per-workspace paid quota | **DONE** | `usTaxService.ts`: free 429 sets freeBlockedUntil with Retry-After; `usTaxLive.ts`: ADDRESS_LOOKUPS_PER_DAY = 200 per person; inFlight map coalesces same-question lookups; safeFetch has 8s timeout; paidBudget() global per-day | — |
| C: If free returns 429, respect Retry-After; never spin/retry without bounds; surface free quota exhausted | **DONE** | `usTaxService.ts`: 429 sets freeBlockedUntil = now() + retrySeconds(free.retryAfter)*1000; refusal message "The free address lookups are used up for now" | — |
| C: Paid fallback useful after free 422 ADDRESS_NEEDS_CONFIRMATION; keyed queries can use extra geocoders; 400/422 UNSUPPORTED_STATE not grounds to spend money | **DONE** | `usTaxService.ts`: 422 with code ADDRESS_NEEDS_CONFIRMATION falls through to paid; 422 UNSUPPORTED_STATE returns refusal immediately; 400 returns refusal immediately | — |
| C: Handle 401, 402 NO_CREDITS, 403 KEY_REQUIRED, 429, 502, 504, network errors explicitly | **DONE** | `usTaxService.ts`: 401/403 → key-invalid; 402 → no-credit; 429 → free-quota; network error (status 0) → failed; other status → failed | — |
| C: Provider pricing $1.95/1,000 keyed lookups; free needs no key; docs differ on per-minute limits (300 vs 120) — follow observed response/Retry-After | **DONE** | `usTaxService.ts`: PAID_LOOKUP_COST_USD = 1.95/1000; `usTaxLive.ts`: paidBudget() checks OPENTAXRATE_PAID_FALLBACK env; no hardcoded per-minute limit | — |
| C: Extend typed response parser beyond {rate,components,source}: state, match, jurisdictions, alternatives, locationCode, jurisdiction IDs, parts[].code, parts[].ids, source, reporting, effective date, item taxability, treatment, citations, conditions | **DONE** | `usTaxService.ts`: parseUsTax() returns state, match, jurisdictions, locationCode, source, date, taxability (with status/rate/why); parts include code and ids; uncertain jurisdictions → refusal | — |
| C: Verify returned state agrees with requested taxable destination; validate component sum and schema; never claim certainty if jurisdictions=uncertain | **DONE** | `usTaxService.ts`: parseUsTax() checks state === q.state; validates component sum within 1e-6; jurisdictions === 'uncertain' → refuse 'uncertain' | — |
| C: General rate ≠ item rate; for groceries/services pass code and use taxability[code].rate only if determinate; conditional/not_researched → ask/review, never fall back to general rate or invent 0% | **DONE** | `usTaxService.ts`: when q.code, taxability parsed; only 'taxed' or 'not_taxed' with determinate rate used; otherwise {status:'review', why}; never falls back to general rate | — |
| C: describe requires API key — use only when explicitly enabled/needed, avoiding hidden charges; never double-apply rule.base | **DONE** (design) | `usTaxService.ts`: code path only used when q.code provided; no describe call in the lookup path | — |
| C: Flo gets read-only lookup_us_sales_tax with validated input, tenant-scoped customer/ship-to resolution via server code | **DONE** | `assistantToolDefinitions.ts`: lookupUsSalesTaxInput schema; `customerTaxAddress.ts`: lookupUsSalesTaxForTool reads customer address server-side, validates state/address, refuses on conflict; tool description says "read-only... never posts tax or edits invoice" | — |
| C: Preserve full jurisdiction breakdown/source on approved invoice/ledger lines; fix custom-rate path that collapses components into generic "Tax" | **PARTIAL** | `usTaxService.ts` returns full components with level/name/rate/code/ids; `externalDataRoutes.ts` passes through | Invoice UI integration — whether the invoice screen saves the full breakdown or collapses it: not verified in this audit |
| C: Cache only validated successful usable results, with date-appropriate TTL; safe invalidation; historic effective dates stable | **DONE** | `usTaxService.ts`: cache.write only on successful parsed answer; `usTaxLive.ts`: dated past lookup keeps 365 days, today's keeps 7 days; cache key = JSON.stringify([SCHEMA, state, address, date, code]) | — |
| C: Cache key and metadata support both paid and free calls without accidental duplicate charges; never persist secrets in cache keys/URLs/telemetry/prompts | **DONE** | `usTaxService.ts`: usTaxCacheKey never includes apiKey; cache key is schema+state+address+date+code; `conversationMemory.ts`: redactSecrets before storage | — |
| C: Return source route to end-user (cache/free/paid), timestamp, reason for refusal, optional paid-call usage counts; budget kill switch; cost accounting for paid API separate from AI credits | **DONE** | `usTaxService.ts`: UsTaxAnswerOk has route: 'cache'|'free'|'paid', checkedAt; UsTaxRefusal has route?; `usTaxLive.ts`: attemptUsedPaidBudget tracks paid usage; paidBudget() reads OPENTAXRATE_PAID_FALLBACK=off to disable; PAID_LOOKUP_COST_USD documented | — |

### Section D: Safe implementation / acceptance criteria

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| D: Organize as incremental PRs: (1) shared tax service + free-first/pay-fallback + tests, (2) Flo read-only tax tool + invoice jurisdiction preservation, (3) opt-in persistent conversation storage and privacy UI, (4) TokenForge compression + cost controls | **DONE** (code) / **OPEN** (PR traceability) | Code is structured as described; `usTaxService.ts` + `usTaxLive.ts` = step 1; `customerTaxAddress.ts` + tool def = step 2; `conversationStore.ts` + `conversationMemory.ts` = step 3; `conversationMemory.ts` compression = step 4 | No PR numbers cited in issue or OPEN.md; git log on main does not show PR references for these |
| D: Deterministic service tests with mocked provider responses for: cache hit, no key/free success, configured key/free success, free 422 then keyed success, 429 free quota then controlled paid fallback, no credits/invalid key, missing/conflicting jurisdictions, taxability not_taxed/conditional/not_researched, rollback/fail closed, concurrent coalescing, PII masking, egress limits | **PARTIAL** | `flo6-address-rate-route.test.ts`: cache hit, customer address, not-member 403, no-address, address-place-conflict; `flo-memory.test.ts`: compression, facts, budgets, dedup, prompt injection; `acc7-platform-grant-lifecycle.test.ts`: entitlement resolver rules | No mocked provider response tests for the tax service (free 422, 429, paid fallback, taxability codes); no concurrent coalescing test for tax lookups |
| D: Assistant-turn and UI tests for memory OFF vs ON, switching books/users, conversation history injection resistance, expired sandbox proposals, credits, replay, safe tax function-call validation/authorization | **PARTIAL** | `flo-memory.test.ts`: memory logic; `flo-memory-ui.test.tsx`: UI tests for memory OFF/ON switch, save, rapid changes; `flo-turn-results.test.ts`: turn delivery; `flo12-turn-idempotency.test.ts`: idempotency; `s27-platform-admin-management.test.tsx`: admin UI | No test for conversation history injection resistance in assistant turns; no test for switching books/users with memory |
| D: Update docs and state exactly what works, what's unverified, what requires tax/accounting professional review | **OPEN** | — | No documentation update found; OPEN.md entries still say "no code cited" |
| D: Keep ordinary screens and existing support ticket/reporting workflows available (agent-first, not agent-only) | **DONE** (design) | `assistantTurnHandler.ts`: AI_OFF_REPLY when workspace.aiAnswers === 'off'; read-only mode separate; existing routes unchanged | — |

**Issue #1067 overall verdict: PARTIAL**
- Backend implementation: DONE for memory, compression, and tax service
- UI settings switch for memory toggle: DONE
- UI tests for memory ON/OFF: PARTIAL (UI tests exist, but no test for switching books/users with memory, no conversation history injection resistance test)
- Comprehensive mocked provider tests for tax service: OPEN
- Documentation update: OPEN
- PR traceability: OPEN

---

## ISSUE #1335: Unify platform administration — VERDICT: PARTIAL (significant implementation, many checklist items still open)

**Issue body:** Unify platform administration, tester/free access, billing and effective entitlements — master checklist

### Section A: Inventory and authoritative policy

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| A1 Trace all admin screens, settings, routes, commands, scripts, DB columns/JSON fields/RLS, Stripe events, auth claims, user/workspace limits, caches, test-account provisioning; reader/writer matrix | **PARTIAL** | Issue body contains verified starting evidence from main e47d3599; files examined: `adminRoutes.ts`, `giveAccessRoutes.ts`, `adminDirectoryRoutes.ts`, `adminDirectoryService.ts`, `adminIdentityService.ts`, `platformGrantService.ts`, `entitlements.ts`, `plans.ts`, `trialManager.ts`, `subscriptionLifecycleService.ts`, `stripeWebhookRoutes.ts`, `planCapacity.ts`, `developerUsageQuota.ts`, `aiCredits.ts` | Written reader/writer matrix (file, field, authority, scope, purpose, active/dormant status) not found as a standalone artifact |
| A2 Define separate concepts: verified identity, platform admin privilege, workspace membership role, commercial paid subscription, complimentary entitlement, tester classification, operational suspension, usage/AI credit grants, optional explicit overrides | **PARTIAL** | `entitlements.ts`: resolveEffectiveEntitlement() distinguishes planSource (stripe_subscription vs platform_grant vs workspace_plan), billingBypassed, tester, suspended; `platformGrantService.ts`: kind 'tester' vs 'complimentary'; `adminIdentityService.ts`: platform admin role separate from workspace role | Explicit documentation of the concept definitions not found as a standalone doc |
| A3 Reuse plans.ts as plan-definition source; define authoritative persisted records and single effective-entitlement resolver; distinguish purchased plan from granted access; explain precedence, expiry, multiple grants, cancellation, past-due, revocation, overrides, legacy records | **PARTIAL** | `plans.ts`: single PLAN table; `entitlements.ts`: resolveEffectiveEntitlement() with planSource, effectivePlan, billingBypassed, tester, discrepancies; `platformGrantService.ts`: createPlatformGrant/revokePlatformGrant/extendPlatformGrant with durable records; `adminDirectoryRoutes.ts`: grants CRUD | Resolution rules for past-due/revocation/renewal interactions not fully documented |
| A4 Specify user vs workspace scope explicitly; selected vs all currently owned vs future owned workspaces; preserve unrelated membership rights; explicit scope confirmation; recheck identity/ownership/policy version at commit | **PARTIAL** | `platformGrantService.ts`: scope 'all_owned_workspaces' vs 'selected_workspaces'; createPlatformGrant validates ownership at commit; `adminDirectoryRoutes.ts`: GrantCreateBody scope field; `giveAccessRoutes.ts`: workspaceFieldsFor maps level to fields | Future-owned workspace grants: not implemented (grant applies to currently owned only) |
| A5 Define tester and complimentary access as durable audited grants with reason, actor, dates/expiry (optional), scope, status, history, revocation; tester must not imply platform admin, access to other customers' books, or unbounded external AI spend; show sandbox/sample vs ordinary live account | **PARTIAL** | `platformGrantService.ts`: platform_grants table with id, uid, kind, level, scope, workspaceIds, reason, purpose, grantedBy, grantedAt, expiresAt, durationDays, status; `adminDirectoryRoutes.ts`: grants CRUD with audit; `entitlements.ts`: tester flag separate from admin; `giveAccessRoutes.ts`: tester = bypassBilling only | Sandbox/sample environment vs live account distinction: not implemented as explicit UI |
| A6 Inventory all quota/limit gates (seats, companies, storage, transactions, API, compute, AI credits/cost/rate caps); document which are waived by which grant, retaining safety/security ceilings; never silently promise unlimited third-party consumption | **PARTIAL** | `plans.ts`: PlanLimits with seats, storageMb, entities, firmClients, rentalUnits, paymentVolumeCents, assistantModelTurnsPerMonth, assistantCentsPerMonth; `planCapacity.ts`: requirePlanCapacity; `aiCredits.ts`: credits; `developerUsageQuota.ts`: usage quota | Full inventory document not found; which gates are waived by which grant type not documented in one place |
| A7 Define Stripe as authority for actual payment/subscription lifecycle, not manual grants; entitlement override cannot falsely claim charges stopped; separate paid-plan status and complimentary access; define restore-on-revoke and renewal/cancel interactions; explicit confirmed billing actions only | **PARTIAL** | `entitlements.ts`: resolveEffectiveEntitlement returns paid.subscriptionPlan from workspace stripeSubscriptionId/subscriptionStatus, NOT from grant; `platformGrantService.ts`: revoke restores subscriptionPlan; `adminRoutes.ts` comment: "Existing paid Stripe subscription remains and UI warns separately"; `giveAccessRoutes.ts`: stillBilled returned when Stripe subscription exists | Explicit renewal/cancel interaction documentation not found |

### Section B: Consolidate administration

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| B1 Single admin Users & Access landing with search by verified email/ID, pagination, role/plan/tester/grant/status filters, last updated, truthful empty/error/loading states | **DONE** | `adminDirectoryRoutes.ts`: GET /api/v1/admin/users with search, role/status/grant/kind/plan filters, keyset pagination (startAfter), limit 1-100, counts; `SystemUsersPanel.tsx`: TanStackDataGrid with server-side search, filters, "Load more", counts from response, empty state | — |
| B2 User detail: account identity, effective platform role, tester status, owned/member workspaces, selected workspace commercial plan and paid subscription status, access grants/expiry/reason, actual effective entitlements, usage/limits, source of each, discrepancies; no sensitive bank/tax/password/token/private customer accounting data | **DONE** | `adminDirectoryRoutes.ts`: GET /api/v1/admin/users/:userId → directoryUserDetail(); `adminDirectoryService.ts`: detail includes user, identity (claims vs directory), activeGrants, recentGrants, workspaces (with entitlement, subscription, limits), drift; `SystemUsersPanel.tsx`: B2 detail panel shows all this | — |
| B3 Clear actions: grant free/complimentary access, grant tester access, extend/expire/revoke grant, choose scope, inspect before/after, optional credits with explicit amount/cost, distinguish subscription cancellation from entitlement change; allow pre-workspace grant or explain if not supported; no silent success for zero workspaces | **PARTIAL** | `adminDirectoryRoutes.ts`: POST /api/v1/admin/platform-grants (create with scope, durationDays, expiresAt, reason, purpose), POST .../revoke, POST .../extend; `giveAccessRoutes.ts`: POST /api/v1/admin/give-access (legacy compatibility); `platformGrantService.ts`: createPlatformGrant reports zero-workspace outcome; `SystemUsersPanel.tsx`: Modify role, Suspend/Reactivate | Optional credits with explicit amount/cost: not found |
| B4 Manage platform admin grant/revoke separately from tester/paid/free access, with explicit confirmation, least privilege, fresh authentication/MFA, self/last-admin protection; never make an ordinary tester admin | **DONE** | `giveAccessRoutes.ts`: makeAdmin/removeAdmin via setPlatformAdminRole separate from level; `adminIdentityService.ts`: assertPlatformAdminRoleAllowed, assertNotLastPlatformAdmin; `SystemUsersPanel.tsx`: "Also make a platform admin" checkbox separate; self-removal blocked | — |
| B5 Workspace detail and global defaults in same admin navigation, not competing editors; global defaults affect intended scope only; do not silently overwrite existing individual grants, balances, seats, paid subscriptions; safe preview and per-target outcome for approved bulk action; avoid bulk grants by default | **OPEN** | — | No workspace detail admin screen found; no global defaults admin screen found; `adminRoutes.ts` has PUT /api/v1/admin/workspaces/:workspaceId but no corresponding UI |
| B6 Retire/redirect redundant UI only once canonical workflows available; clearly separate platform operations/telemetry, support, billing, user access, customer workspace settings; use common UI primitives | **DONE** | `SystemCommandCenter.tsx`: WORKSPACE_POLICY_WRITES_AVAILABLE = false (dormant bulk writes disabled); `SystemUsersPanel.tsx`: old "God Mode"/"Restrict" presets removed (E15); `GrantManagementPanel.tsx`: replaces legacy GiveAccessPanel's grant/admin sections with canonical workflows (#1335 B3/B4/B6); `adminDirectoryRoutes.ts` + `adminDirectoryService.ts` = one directory; `b3-grant-management-panel.test.tsx`: tests "legacy GiveAccessPanel retired" | File `GiveAccessPanel.tsx` still exists but is not imported or shown by any active code; only legacy test `s27-platform-admin-management.test.tsx` references it |
| B7 Customer-facing Billing/Usage/Team screens report same effective policy, commercial plan and grant status as admin, with clear source/expiry/charges, not contradictory labels | **OPEN** | — | Not verified in this audit; requires checking customer-facing screens |

### Section C: Implementation and tests

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| C1 Consolidate duplicated grant/role/plan-override mutations into reviewed registered commands or common authoritative services with compatible adapters, schema, authorization, idempotency, concurrency checks, auditable behavior | **DONE** | `platformGrantService.ts`: createPlatformGrant/revokePlatformGrant/extendPlatformGrant; `adminIdentityService.ts`: stagePlatformAdminRole/suspendPlatformUser/reactivatePlatformUser/reconcileAdminIdentity; `giveAccessRoutes.ts`: giveAccess() adapts to these services; `adminDirectoryRoutes.ts`: all writes go through services; idempotency via extractCanonicalOperationId/deriveScopedOperationKey/executeIdempotent | — |
| C2 Resolve claims/profile/admin index drift; document source of authority and durable failure/reconciliation protocol across Supabase and DB; external auth not part of DB transaction; verify stale sessions/tokens after role change; repair on retry | **DONE** | `adminIdentityService.ts`: syncAdminClaims() projects directory to Supabase claims; `adminDirectoryRoutes.ts`: GET /api/v1/admin/users/:userId/identity shows claimSyncNeeded/needsReview; POST .../identity/reconcile repairs; `giveAccessRoutes.ts`: after directory write, checks dirIsAdmin === outcomeIsAdmin before syncing claims | — |
| C3 Make paid subscription events and administrative grants order-independent under retries, duplicate/stale/out-of-order Stripe events, renewal, upgrade, expiry, cancellation, revocation; never overwrite active paid subscription | **DONE** (code) | `entitlements.ts`: resolveEffectiveEntitlement reads subscriptionPlan from workspace, not grant; `platformGrantService.ts`: revoke restores subscriptionPlan, not pre-grant snapshot; `acc7-platform-grant-lifecycle.test.ts`: tests order-independence, multi-grant mirror rules, Stripe subscription not overwritten | — |
| C4 Review authorization/RLS for grant, read/list and support operations, cross-workspace boundaries, guest/ordinary user denial, API keys, Flo, audit data and restore/export paths; restore/import must not grant privilege | **PARTIAL** | `adminDirectoryRoutes.ts`: all endpoints requireAdmin; `giveAccessRoutes.ts`: requireAdmin; RLS on platform_grants/users tables; `authRoutes.ts`: authSessionService | Full RLS review document not found; restore/import privilege grant prevention not verified |
| C5 Ensure no misleading success on failed/partial updates; display exact affected workspaces and pending/failed external reconciliation; preserve audit trail and operation IDs; audit before/after minimal safe fields | **DONE** | `giveAccessRoutes.ts`: adminError returned when role change fails after access change; `adminDirectoryRoutes.ts`: all responses include status; `adminRoutes.ts`: writeAuditLogStrict in transactions; `platformGrantService.ts`: operationId supported | — |
| C6 Design safe migration/backfill of legacy bypassBilling, plan aliases, tester audit history, existing overrides; read-only discrepancy report and dry-run with uncertain cases flagged for owner rather than inferred | **OPEN** | — | No migration/backfill design found; no discrepancy report tool found |
| C7 Remove or deprecate dormant overlapping write paths only after caller inventory, compatibility tests, independent review; guard against new unapproved writers or divergent entitlement calculations | **PARTIAL** | `SystemCommandCenter.tsx`: WORKSPACE_POLICY_WRITES_AVAILABLE = false; `adminRoutes.ts` comment: "Audit server routes and disabled paths before deciding to retire or safely replace"; legacy GiveAccessPanel still functional | GiveAccessPanel.tsx and giveAccessRoutes.ts still active alongside new adminDirectoryRoutes; not retired |
| C8-ai Add independent security/privacy review and regression evidence | **OPEN** | — | Not done |

### Section D: Verification

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| D1 Real DB/API regression matrix: normal/free/paid/tester/complimentary, before and after new workspace creation, selected vs all scope, member vs owner, expiry/revoke, paid subscription retained, credits/caps, role drift | **PARTIAL** | `acc6-admin-directory.test.ts`: directory pagination past 100, search, filters, orphans, suspend/reactivate, session revocation, grants CRUD, identity drift; `acc7-platform-grant-lifecycle.test.ts`: resolver rules, multi-grant, expiry, billing bypass, malformed expiry | Full regression matrix not run; new workspace creation after grant not tested |
| D2 Test Stripe lifecycle with test fixtures/mocks or Stripe test mode; no real billing changes; test grant/revoke with subscription already active and webhook replay/out-of-order delivery; assert actual charged status | **OPEN** | — | No Stripe test mode tests found; webhook replay tests not found |
| D3 Browser customer/admin journeys: find tester by email, grant free access with explicit scope, verify effective rights and customer billing display, expire/revoke, check paid status, inspect audit history; mobile/lightweight | **OPEN** | — | No browser test found for this journey |
| D4 Compare current vs proposed policy against representative existing records using safe redacted/synthetic data; report unresolved commercial decisions and migration discrepancies; owner approves production rollout | **OPEN** | — | Not done |
| D5 Independent STRONG accounting/security/admin review, required CI, exact PR/commit/test links, before/after architecture, documented exceptions | **OPEN** | — | Not done |

### Section E: Complete SaaS customer/account operations

| Item | Verdict | Evidence | Missing |
|------|---------|----------|---------|
| E1 Complete server-side directory for all actual accounts and workspaces, not first 100; stable cursor pagination, indexed search/filter/sort, counts, auth/profile reconciliation; include unprovisioned/orphaned identities with explicit state | **DONE** | `adminDirectoryRoutes.ts`: GET /api/v1/admin/users returns users + orphaned + counts.profiles + counts.orphaned; keyset pagination (startAfter); limit 1-100; search by email/id; `acc6-admin-directory.test.ts`: tests 120+ accounts, orphans listed as unprovisioned | — |
| E2 User summary: stable ID, verified email, display name, registered at, last successful sign-in, last meaningful activity, account status, email verification, MFA enrollment summary, sign-in provider summary; distinguish unavailable from never/not configured | **DONE** | `adminDirectoryService.ts`: directoryUserDetail returns user (uid, email, accountState, role, isAdmin, createdAt, updatedAt), auth (emailVerified, provider, mfaEnrolled, lastSignInAt — null = unavailable); `SystemUsersPanel.tsx`: shows all fields, "Unknown" for missing | — |
| E3 Account lifecycle: invited/pending verification/active/suspended/deletion pending/deleted (or actual supported states), reason/time/actor; separate subscription, grant, role, lifecycle status; implement reviewed suspend/reactivate with session/API enforcement; never delete books as side effect of suspension | **PARTIAL** | `adminIdentityService.ts`: suspendPlatformUser/reactivatePlatformUser; `adminDirectoryRoutes.ts`: POST .../suspend, .../reactivate; `SystemUsersPanel.tsx`: Suspend/Reactivate buttons; accountState = active|suspended|unprovisioned|deleted; suspension does not touch books | Deletion pending state not implemented; invite/pending verification lifecycle not in directory |
| E4 Onboarding/invitations: safely invite tester/customer, show invite and registration status, resend verification or invitation when permitted, revoke expired/unused invites; no administrator-set or visible password, no bypass of verification | **OPEN** | — | No invitation system found in admin directory |
| E5 Account security support: initiate secure recovery through existing verified channels; authorized session revocation, compromised-account containment, MFA support with safe identity verification and recovery policy; no passwords, recovery secrets, full tokens, or ability to silently bypass MFA; step-up authentication and audit for sensitive actions | **PARTIAL** | `adminDirectoryRoutes.ts`: POST /api/v1/admin/users/:userId/revoke-sessions → authAdmin.revokeRefreshTokens(); `authRoutes.ts`: authSessionService has session listing/revocation; `authAuditService.ts`: auth audit | MFA support/enrollment not in admin scope; recovery flow not in admin |
| E6 Support roles: define least-privilege support read/triage, billing manager, access manager, security operator, platform owner responsibilities; implement scoped role capabilities only after review; do not grant broad accounting-data access for support; no unrestricted impersonation; preserve owner/last-admin safeguards | **OPEN** | — | No support roles defined or implemented |
| E7 Customer and tester lifecycle views: tester cohort/label, purpose, grant start/end, contact/feedback and testing status, optional opt-in communication preferences, live vs isolated test environment, approved test data reset only within isolated scope; distinguish real customers testing from synthetic/test accounts; do not erase real books | **PARTIAL** | `platformGrantService.ts`: grants have kind, purpose, grantedAt, expiresAt, status; `adminDirectoryRoutes.ts`: GET /api/v1/admin/platform-grants lists grants; `entitlements.ts`: tester flag | Tester cohort view not implemented; communication preferences not implemented; live vs isolated environment distinction not implemented |
| E8 Workspace relationship view: all owned/member workspaces with role, invited/active status, created date, subscription/effective access, relevant utilization; no default access to transactions/bank statements/private documents; link to authorized actions; protect shared-workspace ownership during departure/deletion | **DONE** | `adminDirectoryService.ts`: directoryUserDetail.workspaces includes id, name, relationship, entitlement (effectivePlan, planSource, sources, tester, suspended, billingBypassed), subscription (subscriptionStatus, paymentStatus, planBeforeGrant), limits; `SystemUsersPanel.tsx`: shows workspaces with all fields | — |
| E9 Customer support timeline: tickets, status, recent authorized diagnostic summaries, relevant account changes, grant and billing history, email delivery outcomes; redact sensitive contents, include timestamps and provenance; link existing support center rather than duplicate tickets | **OPEN** | — | No support timeline implemented |
| E10 Usage and operational overview: registered/verified/active accounts and workspaces, recent signups, paid/free/tester counts, subscription status, actual usage/limits, storage, AI/API cost and credits, failed jobs/requests; define periods, denominators, currency, freshness; distinguish measured vs estimated and incomplete; aggregate with privacy-aware design | **OPEN** | — | No operational overview dashboard found |
| E11 Billing operations: show paid amount/currency/status, renewal and cancellation dates, invoices/receipts, outstanding payment status from verified provider records; link approved Stripe management workflows; no card numbers or payment credentials; refunds/cancellations/charges require explicit confirmation and owner-approved permissions; no live actions during development | **OPEN** | — | No billing operations screen found in admin |
| E12 Account data rights: reuse secure export, retention, archive, deletion and recovery flows; reviewed admin-assisted requests with identity verification, legal/accounting retention and shared ownership safeguards; status/history and confirmation; no arbitrary customer data browsing, export or hard deletion from admin by default | **OPEN** | — | Not implemented in admin scope |
| E13 Operational customer notes/tags and communication: minimal access-controlled, audited support notes, tester grouping, relevant notifications/announcements and opt-in feedback follow-up; no sensitive profiling or automatic marketing messages; reuse existing support/email infrastructure, respect opt-outs | **OPEN** | — | Not implemented |
| E14 Admin dashboard/reporting: clear actionable summaries and filters, drill-down to canonical user/workspace detail, source timestamps, explicit unknowns, no mock metrics or contradictory duplicates; export only necessary authorized administrative metadata with redaction and audit if needed | **OPEN** | — | No admin dashboard found |
| E15 Replace misleading "God Mode"/"Restrict" numeric presets with explicit grant/limit/suspension operations and confirmed before/after effective results; trace whether legacy per-user limits are actually enforced; remove misleading controls or migrate safely, never silently increase limits | **DONE** | `SystemUsersPanel.tsx`: old "Custom Limit"/"Compute Limit" columns and "Unlimit (God Mode)"/"Restrict" presets removed; comment: "the server never enforced those per-user fields"; `SystemCommandCenter.tsx`: WORKSPACE_POLICY_WRITES_AVAILABLE = false; `adminIdentityService.ts`: suspend/reactivate instead of numeric limits | — |
| E16 Add independent security/privacy review and regression evidence for >100 accounts, pagination and search, incomplete identity records, invite and suspended lifecycle, session revocation and stale credentials, delegated support permissions, account removal/shared workspace protection, Stripe and tester isolation, admin timeline redaction and audit; test with synthetic accounts only; no real-customer actions | **OPEN** | `acc6-admin-directory.test.ts`: tests 120+ accounts, orphans, suspend/reactivate, session revocation | Full independent security review not done |

**Issue #1335 overall verdict: PARTIAL**
- DONE: B1, B2, B4, C1, C2, C3, C5, E1, E2, E8, E15
- PARTIAL: A1, A2, A3, A4, A5, A7, B3, B6, C4, C7, D1, E3, E5, E7
- OPEN: B5, B7, C6, C8-ai, D2, D3, D4, D5, E4, E6, E9, E10, E11, E12, E13, E14, E16

---

## OTHER OPEN ISSUES (summary)

### Severe/critical

| # | Title | Verdict | Notes |
|---|-------|---------|-------|
| 1345 | Flo drafts become 'review-changed' whenever the ledger health job writes the workspace row | **OPEN** | Real bug: ledgerHealth writes workspace row → version bump → all pending steps show review-changed. Fix: move ledgerHealth off workspace row OR record only fields steps actually read. |
| 1343 | Nightly full CI failed on main | **OPEN** | CI issue |
| 1337 | Admin audit follow-up — atomic quotas, key-rotation reporting and membership audit (W11/W12/QT1/MB1) | **DONE** | All four findings implemented: W11 (atomic quota in usTaxLive.ts), W12 (failed/concurrent mutually exclusive in fieldReencryption.ts), QT1 (monthly counter in quotaMeter.ts), MB1 (MEMBER_ADDED audit in workspaceApi.ts) |
| 1333 | Frontend unification, readable controls & feature discoverability — master customer-experience checklist | **OPEN** | P0 items in PR #1338 (open, merge conflicts); P1-P4 not started. Related to #1335 B6/B7. |
| 1324 | Deep line-level audit: merged PRs 11–25 Oct — real-Postgres probes | **OPEN** | Audit finding |
| 1319 | [Commercial] Sellable multi-entity product: step-by-step checklist to fill the gap | **OPEN** | NEEDS-OWNER (commercial) |

### Audit FINDINGS issues (1317, 1321, 1322, 1325, 1329, 1332)

These are deep audit findings from specific time windows. Each contains multiple sub-findings. **Verdict: OPEN** — these are audit reports, not implementation tasks. The findings need to be triaged and assigned.

### Other

| # | Title | Verdict | Notes |
|---|-------|---------|-------|
| 1223 | [AI #6] G-8: onboarding email delivery and opt-in contract | **OPEN** | |
| 1207 | AI #6 handoff: G-17, FLO-11/12 and B-5/6 require reviewed server/data contracts | **OPEN** | |
| 1081 | Production-code review checklist: 65 findings (from draft PR #1079, do not merge) | **OPEN** | Historical checklist |
| 1029 | Audit sensitive data sent by sandbox assistant tools and viewer book policies | **OPEN** | |
| 150 | Independent audit agent: exhaustive function review, integration map, and first-tester release gate | **OPEN** | |

---

## DOCS/OPEN.md ROWS (sample — full file is 3361 lines)

The OPEN.md entries for #1067 (OPEN-480 through OPEN-504) and #1335 (OPEN-559 through OPEN-600) all say "no code cited" and "open". **This is STALE**: significant code exists for both issues.

**Conflict:** OPEN.md says "no code cited" for #1067 and #1335 items, but the code on main implements:
- #1067: conversation memory, TokenForge compression, shared tax service with free-first/paid-fallback
- #1335: admin directory, user detail, grants CRUD, suspend/reactivate, session revocation, entitlement resolver, God Mode removal

These OPEN.md rows need to be updated by the refresh workflow after docs-only changes are committed.

---

## NEEDS-OWNER QUESTIONS (plain language)

1. **#1335 A7 / C3**: When a platform grant is revoked, the code restores the current Stripe subscription plan. But what should happen when a Stripe subscription is cancelled or past-due independently of a grant? Should the grant's plan override survive a Stripe cancellation, or should the workspace revert to free? This is a commercial policy decision.

2. **#1335 A4**: Grants currently apply only to workspaces the user owns at the time of the grant. Should a grant also apply to workspaces created after the grant? If so, for how long? This affects the scope model.

3. **#1335 A6**: Which specific quota gates are waived by tester grants vs complimentary (full) grants? The code has bypassBilling for both, but the exact limits that are waived (seats, API, AI credits, storage) are not documented in one place. The owner needs to confirm the commercial policy.

4. **#1067 D**: The UI settings switch for the memory toggle — is this a required deliverable, or is the backend-only implementation (memory OFF by default, no UI to turn it on) acceptable for now? The code has no UI to enable memory.

5. **#1067 C**: The invoice screen receives the full tax component breakdown from the tax service. Does the invoice UI currently save the full breakdown (state, county, city, districts with rates) or collapse it into a single "Tax" line? This affects whether the "preserve full jurisdiction breakdown" requirement is met.

6. **#1335 B5**: Should there be a workspace detail admin screen? The code has PUT /api/v1/admin/workspaces/:workspaceId but no corresponding UI. Is this in scope for #1335 or a separate task?

7. **#1335 E11**: Billing operations (show invoices, renewal dates, cancel subscription, issue refunds) — is this in scope for #1335 or a separate billing module? The code has no billing operations UI in the admin.

8. **#1319**: The multi-entity product gap analysis — what is the owner's timeline and budget for filling this gap? This is a commercial product decision.

---

## SOURCE CONFLICTS FOUND

1. **OPEN.md vs code for #1067**: OPEN.md rows OPEN-480 through OPEN-504 say "no code cited" and "open". The code on main implements the memory system, TokenForge compression, and shared tax service. These rows are stale.

2. **OPEN.md vs code for #1335**: OPEN.md rows OPEN-559 through OPEN-600 say "no code cited" and "open". The code on main implements the admin directory, user detail, grants, suspend/reactivate, session revocation, entitlement resolver, and God Mode removal. These rows are stale.

3. **Issue #1335 boxes vs code**: The issue body has checkboxes. Some are ticked ([x]) in the issue but the corresponding code may not exist, or vice versa. For example:
   - B5 (workspace detail) is unchecked in the issue AND not implemented in code — consistent
   - B6 (retire redundant UI) is ticked in the issue; `GrantManagementPanel` replaced `GiveAccessPanel` in the app, though the old file still exists — correct tick
   - E15 (God Mode removal) is unchecked in the issue but implemented in code — the code is ahead of the issue

4. **Issue #1067 boxes vs code**: The issue has no checkboxes ticked, but significant code exists. The issue is behind the code.

---

## STALE TICKS FOUND

None. (Previous audit flagged #1335 B6 as stale-tick, but this was incorrect: `GrantManagementPanel.tsx` replaced `GiveAccessPanel` in the application; the old file exists but is not imported or shown by any active code. The issue checkbox is correct.)

---

**Generated by Claude Code on origin/main a4dd37a**
