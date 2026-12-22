# Backup & PITR verification (S-19)

How LedgerFlow verifies daily that Supabase database backups (or Point-in-Time Recovery) exist and are fresh, and what to do if the check fails.

## What runs automatically

- **Script:** `scripts/verify-backups.ts` (unit-tested in `src/tests/security-s19-backup-verification.test.ts`).
- **Schedule:** `.github/workflows/backup-verify.yml` runs daily at `04:23 UTC` and on manual dispatch.
- **Check:** Queries Supabase Management API `GET /v1/projects/{ref}/database/backups`, confirms at least one `COMPLETED` backup (or active PITR physical recovery anchor when `pitr_enabled: true`) is no older than `MAX_BACKUP_AGE_HOURS` (default `26` hours).
- **Failure behaviour:** With credentials configured, the script exits 1 on HTTP errors, stale/missing timestamps, or disabled PITR when `REQUIRE_PITR=true`, and optionally POSTs a redacted JSON alert to `BACKUP_ALERT_WEBHOOK_URL` (HTTPS required). When PITR is required, a recent completed backup does not substitute for a fresh reported physical timestamp.
- **Limitations:** Since SEC-11 (3 Dec) missing credentials **fail** the scheduled run (before, `--skip-if-unconfigured` passed it with a warning, so it checked nothing and told no one); a failed scheduled run e-mails the owner. A fresh provider-reported timestamp does not prove WAL continuity or a successful restore; the workspace-level restore is proven by `src/tests/sec11-restore-proof.test.ts` (see [../security/restore-runbook.md](../security/restore-runbook.md)). On the Supabase Free plan there are no backups, so the check fails every night until the project is on Pro or a dump is kept.

## Owner setup (once)

1. In Supabase Dashboard → **Account → Access Tokens**, create a read-only / backups-scoped Personal Access Token (`sbp_...`).
2. In GitHub → **Repository Settings → Secrets and variables → Actions**:
   - Add secret `SUPABASE_ACCESS_TOKEN` = the PAT.
   - Optionally add secret `BACKUP_ALERT_WEBHOOK_URL` = your Slack/PagerDuty/ops HTTPS webhook.
   - Optionally add variable `REQUIRE_PITR` = `true` (recommended on Pro+ with PITR enabled) and `MAX_BACKUP_AGE_HOURS` = `26`.
3. Trigger **Actions → Backup verification (S-19) → Run workflow** once to verify a green run.

## Manual run from a terminal

```bash
SUPABASE_ACCESS_TOKEN="sbp_..." SUPABASE_PROJECT_REF="<hosted-supabase-project-ref>" npx tsx scripts/verify-backups.ts
```

## If the check fails

1. Open Supabase Dashboard → **Project → Database → Backups** and inspect whether the scheduled backup or WAL archive failed or is still in progress.
2. Do **not** run destructive migrations or bulk cleanups until a fresh manual backup or PITR check succeeds.
3. For a non-destructive local restore check against a disposable test database, run:
   ```bash
   LF_TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/lf_test" node scripts/restore-drill.mjs
   ```
4. If the outage persists, open a Supabase support ticket and follow [database-down.md](database-down.md) / [incident.md](incident.md).

## Encrypted Drive mode (draft)

The same verifier accepts `BACKUP_MODE=drive` or `google-drive` for the encrypted Drive format. Use `REQUIRE_PITR=false`: Drive ciphertext is not Supabase PITR. Unknown modes, invalid `REQUIRE_PITR` values, and invalid/non-positive `MAX_BACKUP_AGE_HOURS` values fail closed rather than selecting a different provider or freshness window.

```bash
BACKUP_MODE=google-drive REQUIRE_PITR=false MAX_BACKUP_AGE_HOURS=26 npx tsx scripts/verify-backups.ts
```

Remote verification checks structure and SHA-256 ciphertext only. It does not decrypt or restore. The CI `validate` job runs the credential-free Drive/Storage/restore regression fixtures; they do not contact Drive or Storage. The owner setup, restore drill, and the fact that no Drive schedule is active are documented in [drive-backup.md](drive-backup.md). The scheduled workflow above still queries Supabase's Management API unless the owner separately approves a Drive workflow.
