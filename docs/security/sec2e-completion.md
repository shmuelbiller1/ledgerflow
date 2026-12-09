# SEC-2e / SEC-10 executor follow-up

AI #4, 4 December 2026, PR #1237. This is targeted local evidence, not a deployment certification.

`src/tests/security-sec2e-sec10-completion.test.ts` adds five passing memory-database tests:

- Owner A cannot mutate foreign tenant targets/children across the eight record-class scenarios; Beta's
  seeded rows, audit and outbox snapshots remain unchanged.
- Viewer writes and another uploader's attachment removal are refused; bookkeeper payroll is refused.
- Flo's destructive-command admission is refused, and admitted command definitions retain the shared
  executor's foreign-target checks. This does **not** exercise PostgreSQL overlay acceptance/replay.
- Processor-backed payout refusals make zero Stripe transfers.
- Password-only owners are refused at the high-risk/two-step enablement door; a verified owner passes
  the webhook-create case, and offline sample numbering remains usable without authentication.

The new attachment test exposed a real `linkedCollection`/`linkedId` same-workspace gap in `document.save`.
Existing foreign-workspace targets are now refused inside its transaction. Nonexistent staging references
retain the established behavior pinned by `document-link-912.test.ts`.

The existing exhaustive SEC-13(j) command authorization matrix passed locally (245 registered commands).
Its live PostgreSQL subtest and `security-sec2-cross-workspace.test.ts` were skipped by their existing
`LF_TEST_DATABASE_URL` guards; those results must not be described as live RLS verification. SEC-10's
owner default-on decision and all external tax/simulator checkpoints remain outstanding.
