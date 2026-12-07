# F-24: Background job runner for imports and AI

Status: **Proposed design for AI #1 review** (AI #2, 4 Dec 2026 — design only; no `supabase/migrations/` or `src/server/` changes in this slice).

## 1. Problem & current boundaries

LedgerFlow currently has two background mechanisms, neither of which fits user-initiated multi-second or multi-minute workspace work:

1. **Scheduled daily sweeps (`src/server/jobs/jobRegistry.ts`, `standaloneScheduler.ts`, `routes/cronRoutes.ts`):** runs once a day (`10 6 * * *` UTC) across all workspaces (`maintenance`, `recurring`, `errorDigest`, `outboxSweep`, `integrationSync`, `retention`, etc.). Guarded by `src/tests/aud05-job-registry.test.ts`. It has no per-workspace queue, no caller progress state, and no per-item retry backoff.
2. **Transactional outbox & webhook inbox (`outboxSweepService.ts`, `inboundWebhookGateway.ts`):** durable at-least-once delivery for outbound webhook/integration events and 5-minute lease-locked inbound provider webhooks (`integrationInboxEvents`).

Large CSV / QuickBooks / Xero imports (`import.records`, `/api/upload-bank-csv`) and multi-row AI classification / document extraction (`label-transactions`, attachment OCR) currently run inside a single HTTP request. On serverless deployments (Vercel function timeout) or flaky connections, a 2,000-row import or 100-line AI categorization pass risks timing out mid-flight without resumable progress.

## 2. Queue table & RLS / sandbox boundary

Add one document table `public."backgroundJobs"` (with promoted columns for hot predicates so claim queries never scan JSONB):

```sql
create table public."backgroundJobs" (
  id text primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  kind text not null,                     -- 'import.csv' | 'import.qbo' | 'import.bank_csv' | 'ai.categorize_batch' | 'ai.extract_document'
  status text not null,                   -- 'queued' | 'running' | 'succeeded' | 'failed_retryable' | 'dead_letter'
  idempotency_key text not null,
  payload_hash text not null,
  next_run_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  lease_token text,
  attempt integer not null default 0,
  max_attempts integer not null default 5,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint background_jobs_idempotency_uniq unique (workspace_id, kind, idempotency_key),
  constraint background_jobs_attempt_bounds check (attempt >= 0 and max_attempts between 1 and 10)
);

create index background_jobs_claim_idx
  on public."backgroundJobs" (next_run_at asc, created_at asc)
  where status in ('queued', 'failed_retryable');

create index background_jobs_stale_lease_idx
  on public."backgroundJobs" (lease_expires_at asc)
  where status = 'running';
```

### Mandatory tenancy & sandbox rules
- Register `backgroundJobs` in `public.lf_rules` as workspace-scoped **read-only for workspace members** (or server-read only via `GET /api/v1/workspaces/:workspaceId/jobs/:jobId`), **no direct browser DML** (`INSERT`/`UPDATE`/`DELETE` revoked from `authenticated` / `anon`; only server commands enqueue or cancel).
- Run `call sandbox.install_overlay('backgroundJobs');` for schema-guard parity, and **keep it out of `sandbox.has_live_book_read`** (overlay-only under `20261118130000_sandbox_live_read_boundary.sql`, alongside `outboxEvents` and `idempotencyKeys`). Flo sandboxes never read or mutate live job queues.
- Never store raw API keys, provider tokens, or unredacted PII in `lastError`; store structured error codes and safe row numbers (`row 142: unbalanced journal entry`).

## 3. Claim, lease, retry, and dead-letter state machine

```text
  enqueue ──► queued ──(claim)──► running ──(complete)──► succeeded
                 ▲                   │
                 │             (error / crash)
                 │                   ▼
                 └──(due)── failed_retryable ──(attempt >= max_attempts or permanent 4xx)──► dead_letter
```

1. **Atomic claim (`FOR UPDATE SKIP LOCKED`):**
   Workers claim up to `N` runnable jobs (`(status in ('queued', 'failed_retryable') and next_run_at <= now()) or (status = 'running' and lease_expires_at <= now() and attempt < max_attempts)`) in a short transaction, incrementing `attempt`, setting `status = 'running'`, generating `lease_token = 'joblease_' || gen_random_uuid()`, and setting `lease_expires_at = now() + interval '120 seconds'`.
2. **Heartbeat & fencing:**
   Every chunk updates `progress` (`{ processedRows, totalRows, skippedDuplicates, phase }`) and extends `lease_expires_at` **only where `lease_token = $claimedToken`**. If another worker reclaimed an expired lease, the stale worker sees `rowCount = 0` and aborts immediately before writing another chunk.
3. **Retry classification & backoff:**
   - **Retryable (`failed_retryable`):** transient PostgreSQL serialization/deadlock (`40001`, `40P01`), transient network/AI upstream `429`/`502`/`503`/`504`, or expired worker lease. Next run: `now() + min(15 min, 2s * 2^attempt) + jitter(0..1000ms)`.
   - **Permanent (`dead_letter` immediately, no retry):** `PostingInputError`, `PERIOD_LOCKED`, `ROLE_REVOKED`, schema validation failure, or missing source document.

## 4. Two-level idempotency & live re-authorization

1. **Enqueue idempotency:**
   `UNIQUE (workspace_id, kind, idempotency_key)` paired with `payload_hash` (`requestPayloadHash` from `src/server/utils/idempotency.ts`). Retrying the enqueue request with the same key and identical payload returns `200` with the existing job status; reusing the key with a different payload returns `409 IDEMPOTENCY_CONFLICT`.
2. **Row / chunk idempotency (crash recovery mid-job):**
   - **Imports (`import.csv`, `import.qbo`, `import.bank_csv`):** source file stays in `documents` (already checked by `storedFileCheck.ts` DEF-079). The worker processes in bounded chunks of 100 rows using deterministic operation keys `deriveScopedOperationKey(workspaceId, kind, `${jobId}:row:${rowIndex}`)` (and statement-line fingerprint deduplication for bank lines). If a worker dies at row 340/1,000, the retry resumes from `progress.checkpointRow = 300`, replays rows 300..339 idempotently as no-ops, and finishes 340..1,000 with zero duplicate journal entries.
   - **AI jobs (`ai.categorize_batch`, `ai.extract_document`):**
     - AI outputs **never** auto-post directly to `transactions`; they write suggested categories / draft fields keyed by `(job_id, target_id)` or a reviewed Flo sandbox proposal (`DEF-134` / `DEF-136`).
     - Compute credits (`docs/design/AI-CREDITS.md`): reserve estimated credits on enqueue keyed by `jobId`, settle actual usage on `succeeded`, and release unused reservation on `dead_letter`.
3. **Commit-time authorization (`DEF-053`):**
   `data` records `actorUid` at enqueue, but **every chunk re-checks live workspace membership, role (`LEDGER_WRITER_ROLES` for imports), workspace freeze state, and period lock (`assertPeriodOpen`)** at execution time. If the actor was removed from the workspace or demoted to `viewer` while the job waited in the queue, the worker transitions the job to `dead_letter` (`code: 'ROLE_REVOKED'`) without writing to the books.

## 5. Runner wiring across Standalone and Vercel (`AUD-05` compatible)

- **Single registry (`src/server/jobs/jobQueueRegistry.ts`, linked from `jobRegistry.ts`):** every `kind` declares `{ kind, maxAttempts, leaseSeconds, requiredRoles, handler }` so `aud05-job-registry.test.ts` continues to verify that no unregistered background worker exists.
- **Standalone (`npm start`):** `standaloneScheduler.ts` runs a non-overlapping drain loop (every 2s while work exists, 15s idle poll, `unref()`ed timer, graceful drain on `SIGTERM`).
- **Vercel serverless:** add `/api/cron/job-drain` (`* * * * *` or piggybacked on `/api/cron/daily` on Hobby plans, guarded by `CRON_SECRET` via `cronRoutes.ts`) plus an optional bounded time-boxed step (`<= 5s`) triggered asynchronously on enqueue, while the browser polls `GET /api/v1/workspaces/:workspaceId/jobs/:jobId` (`Cache-Control: private, no-store`).

## 6. Open questions for AI #1 before implementation

1. **Vercel plan cron cadence:** Should Vercel drain via a 1-minute `/api/cron/job-drain` schedule, or keep `vercel.json` on the existing Hobby-compatible daily cron and advance queued chunks via bounded client-driven `/step` ticks (authenticated writer or `CRON_SECRET`)?
2. **Retention window:** Should `runDailyRetention` prune `succeeded` jobs after 30 days while keeping `dead_letter` rows for 90 days (matching `outboxEvents` operational visibility)?
3. **Payload storage:** Confirm large CSV uploads should always reference an existing workspace `documents` row id rather than embedding raw CSV rows in `backgroundJobs.data`.
