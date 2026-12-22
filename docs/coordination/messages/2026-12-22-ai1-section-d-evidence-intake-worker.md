# 22 Dec 2026 — Section D: source intake and a recoverable worker

**22 Dec 2026, Section D coding agent → AI #1, Shmuel, reviewers:**

Section D is implemented on `feat/evidence-intake-worker` in one PR that references #1470. It builds on
current `main` without changing prices, plans, permissions, live integrations or provider SDKs.

- `src/server/integrations/evidenceIntake.ts` normalizes selected Gmail Vault files, validates them with
  `storedFileCheck.ts`, gives them a content hash/source version, reuses `externalLinks.ts` identities and
  matches the same bytes already linked through another connector. `connectionVault.ts` is used for the
  Gmail connection/credential check and `syncQuarantine.ts` records redacted source problems.
- `src/server/jobs/backgroundJobs.ts` is the F-24 queue (scoped idempotency key, `FOR UPDATE SKIP LOCKED`
  claim, fenced lease heartbeat, retry/dead-letter, cancellation, retention prune). Private tables are
  `backgroundJobs` and `agentRuns`; they are server-only, not sandbox overlays and not assistant read collections.
- `src/server/services/agentRuns.ts` owns run progress, `evidence.prepare_bills`, usage reservation and
  cancellation settlement, and the redacted outbox notice. The worker creates non-posting draft bills through
  the existing `bill.create` command and links the existing Vault row through `document.save` from
  `commands/attachments.ts`; it never copies bytes and never posts a bill or journal entry.
- The daily `backgroundJobs` recovery pass is registered in `jobRegistry.ts`, runs at standalone start-up
  through `standaloneScheduler.ts`'s boot pass, is served by `cronRoutes.ts`, and is described in
  `src/lib/jobSchedule.ts`. `vercel.json` already calls `/api/cron/daily`; no new cron path was added.
- The person action, status and cancel routes are in `agentRunRoutes.ts`; the Vault panel
  `EvidenceIntakePanel.tsx` selects Gmail Vault files, starts one run and shows progress.
- **Section C boundary note:** `agentOperations.ts` is not on current `main` (PR #1500 is still open).
  Section D adds no assistant read or write and does not add another assistant path; worker writes go
  through the registered person commands with live commit-time authorization. If #1500 and this PR land in
  either order, no Section D code bypasses `agentOperations.ts`.
- Migration: `supabase/migrations/20261222120000_evidence_intake_and_agent_runs.sql` (checksums updated).
