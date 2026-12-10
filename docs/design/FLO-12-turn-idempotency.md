# FLO-12: turn execution and draft idempotency — implementation plan

**Status: draft implementation for sandbox turns; not independently reviewed.** A finished-result delivery buffer is not an execution lock. Before this change a second POST with the same turn ID could call the model again, and either `add` or `add-batch` could append another set of review steps. The revision gate prevents replaying an already-accepted review, but does not prevent duplicated drafts. Do not admit create-type batch workflows on the strength of that gate.

## Contract

- A client-chosen UUID identifies one logical turn, not the text of a question. Bind it to the authenticated person, workspace, sandbox (or live-read mode), and a fingerprint of the validated request. The same key with different content or scope must be refused, not replayed. Two different UUIDs for identical questions are different turns.
- A completed matching POST returns the same stored HTTP result; it does not call the provider, charge again, append memory, or draft again. The recovery GET uses the same person, workspace and sandbox/mode binding. Scope is checked against the live membership and open sandbox before any replay.
- Concurrent matching POSTs never both execute. A second caller sees a clearly indicated in-progress result, not an empty success or a new execution. Handle database failures fail-closed for draft-capable turns.
- A crash after some draft writes but before a final answer must not trigger a blind rerun. Return an explicit interrupted/unknown outcome directing the person to inspect the review. This is not a claim that an answer exists or that no steps were drafted. A person may choose a new turn only after reviewing the workspace. Never silently steal a timed-out execution and rerun it.
- A completed answer has bounded retention and no provider input/record text in logs. The deduplication marker for a draft-capable turn must outlive any retry while its sandbox is open; otherwise a late retry after result expiry creates a second draft. Once a sandbox is closed/expired and the live ownership check forbids turning it, cleanup may purge its markers. Erasure deletes the person's and workspace's records. Limits and cleanup must avoid unbounded rows.
- Older clients that omit an ID may still ask read-only questions if compatibility requires it, but must not execute draft-capable turns without an explicit execution key. No input-derived deduplication: two legitimately identical commands must remain possible.

## Transaction boundaries to preserve

1. Claim the execution durably before calling the provider, with a unique key and request/sandbox binding. Only the holder of an opaque attempt token may continue.
2. Every model-proposed `add` and `add-batch` must recheck that claim and attempt token **under lock in the same serializable transaction as the sandbox step and overlay writes**. Also record that a draft was committed in that transaction. A rollback leaves neither the step nor its marker. A revoked, expired, closed or foreign sandbox cannot write. This is separate from the browser or assistant-token review endpoints, whose documented API must not accept a forged turn token.
3. Persist the final result and complete the claim before returning success. If final persistence fails after drafting, the result is uncertain; never report durable replay or rerun the model. Provider calls are outside database transactions; do not hold a row lock or database connection for their duration.
4. Preserve review service role checks, high-risk confirmation, explicit acceptance, atomic batch limits, and sandbox-only writes. The execution claim cannot authorize a command or accept anything. A failed/refused model result must not be recorded as a successful action.

The existing `assistant."turnResults"` is keyed only by workspace, person and turn ID and is overwritten on conflict; it expires after one hour. It needs a migration or replacement contract, not an in-place edit to an already-applied migration. Avoid putting a new control table in the `sandbox` schema without updating overlay discovery/housekeeping: those functions currently enumerate sandbox tables as if they were overlays. Review retention, RLS/revokes, size limits, migration checksums and account/workspace erasure as part of implementation.

## Evidence required before calling FLO-12 idempotency done

- Real PostgreSQL/HTTP tests with a controlled provider: simultaneous duplicate POSTs, completed replay, payload and sandbox mismatch, cross-person and cross-workspace refusal, distinct IDs with identical input, error responses, and process-interruption after a committed draft but before the final answer. Check that retries create no extra steps or billing/memory writes.
- Inject rollback inside a multi-step draft and immediately after its commit; assert the marker and writes are atomic. Check replay after the answer retention window while the sandbox remains open, closed/expired sandbox rejection, cleanup and erasure, database outage, and old clients without IDs.
- Exercise both individual proposal tools and the 12-bank-line batch, without accepting or posting real money. Test recovery and understandable interrupted states in the browser. Real-provider compatibility and reminder workflow evidence are separate requirements, not proved by the mock.
- Independent security/financial review and green CI before enabling create-type batches or marking the item complete.

## Draft-capable implementation in progress

A first implementation uses `assistant."turnExecutions"`, prevents the same person reusing a turn ID across workspaces, and checks its opaque attempt inside the same transaction as every model-proposed sandbox add. It is **not independently reviewed**. Running/abandoned claims are never taken over; a completed reply is replayed for one hour and the marker survives while the sandbox exists. Cleanup scrubs expired reply bodies on the daily maintenance run, and erasure removes the claim. The implementation currently covers draft-capable sandbox turns only: live-read turns retain the old delivery buffer and may execute twice. Full FLO-12, real-provider proof, reminder workflows, an unmocked browser-to-PostgreSQL failure journey and independent audit remain open; the phone-width browser with a stubbed API shows the warning and draft without reposting.
