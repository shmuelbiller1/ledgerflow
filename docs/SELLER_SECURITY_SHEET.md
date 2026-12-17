# LedgerFlow security controls for sellers

This sheet describes controls evidenced in this repository. It is not a SOC 2, ISO 27001, penetration-test, or legal-compliance attestation. Sellers should provide their own deployment-specific evidence and review the hosted configuration before making a customer commitment.

## Tenant isolation and access

- Workspace records are tenant-scoped. Supabase Row Level Security policies and database tests in `supabase/tests/rls.test.sql` cover outsider visibility, role-based write restrictions, and refusal of direct browser DML on protected accounting records.
- Workspace roles constrain command operations; commands also validate workspace membership and ownership before writes. API keys may be scoped, and cross-workspace operations require authorization in every participating workspace.
- The assistant uses server-side read tools and field projection/redaction. It is not a substitute for row-level authorization; do not expose it as a broader-data access route.

## Ledger integrity and audit evidence

- Ledger writes go through server command paths and the ledger door's balance/validation checks. Period locks are checked at posting time.
- Audit entries are hash chained. The chain is tamper evidence, not immutability: an administrator with database access may alter records; a chain verification can detect some changes but does not prevent them. Preserve a head hash outside the system if independent tamper detection is required.
- RLS and command tests are repository evidence, not evidence that a particular production database has the same migrations and policies. Verify the deployed schema, policies, grants, secrets, backups and monitoring for each customer environment.

## Seller review checklist

1. Confirm the customer's workspace roles, invited members, API-key scope and MFA/two-step settings.
2. Verify applied migrations and RLS policies in the target Supabase project; run the applicable RLS suite in a controlled environment.
3. Keep service-role credentials server-side; never place them in browser code or customer-visible logs.
4. Review retention, backup/restore, incident response, data residency, encryption key rotation and vendor/subprocessor terms for the actual deployment.
5. Validate assistant field classifications and row access for the customer's data before enabling assistant tools. Party free-text notes and tax-status flags are hidden; other book-record free text remains data, not redacted content. An owner can optionally set an assistant world read boundary in Settings → AI assistant: exact single-world record reads are filtered, while broad report/book-question tools are refused. This is not an RLS or member-access boundary; member-level vendor row filtering remains unimplemented, so do not claim it.
6. Explain that an audit hash chain provides detectable evidence, not immutable storage or independent notarization.

## Evidence map

- RLS policies and tests: `supabase/migrations/`, `supabase/tests/rls.test.sql`.
- Command roles, workspace checks and idempotency: `src/server/commands/`, `src/server/utils/commandExecutor.ts`.
- Ledger validation and period locking: `src/server/services/ledgerDoor.ts`, `src/kernel/validation/TransactionValidator.ts`, `src/lib/periodLock.ts`.
- Audit evidence: `src/lib/auditHashChain.ts`, `src/server/services/auditLogService.ts`, `docs/SECURITY_CONTROLS.md`.
- Assistant projections: `src/server/services/assistantFieldPolicy.ts`, `src/server/services/sandboxTools.ts`.
