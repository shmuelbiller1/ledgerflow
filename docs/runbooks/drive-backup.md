# Encrypted Drive backup and disposable restore

**Status: draft / not certified.** The TypeScript backup and restore drafts are present, but no live PostgreSQL, Google Drive, or Supabase Storage end-to-end recovery has been run in this branch. A remote SHA-256 match proves ciphertext integrity only; it does not prove that the age private identity can decrypt the files or that a database can be restored. `docs/FIRST_TESTERS_GATE.md` remains **NOT CERTIFIED**.

**Restore tested by the owner (reported 22 Dec 2026):** a restore worked both directly through GitHub and from the Drive files with the offline private key. No JSON report from it is stored here yet; attach one (`restoreVerified: true`) to certify.

## What is captured

`scripts/drive-backup.ts` creates one exported, read-only PostgreSQL `REPEATABLE READ` snapshot and captures:

- a custom-format `pg_dump` containing the database catalog and data;
- Storage bucket settings and every Storage object, downloaded and hashed more than once while metadata is checked for changes;
- a manifest with same-snapshot catalog OIDs, extension membership/configuration metadata, record-count, financial, workspace, and Storage evidence;
- age-encrypted database, Storage, manifest, and completion-receipt payloads in Google Drive.

The completion receipt is uploaded last. Remote verification checks every encrypted file in the selected fresh backup's SHA-256 and the receipt binding. It does **not** imply Supabase PITR and does not set `restoreVerified`.

Daily and monthly copies use separate Drive paths. Retention keeps at most 30 daily and 13 monthly complete, receipt-bound groups, requires the new verified group to be retained, and refuses to prune malformed paths outside a recognizable backup folder. Before any group is purged, its remote ciphertext hashes are verified again; invalid or partial folders are not deleted.

## Prerequisites

Install Node.js/npm, `psql`, `pg_dump`, `pg_restore`, `age`, `rclone`, `tar`, and `sort` in a fixed system location: `/usr/local/bin`, `/usr/bin`, `/bin`, or `/opt/homebrew/bin`. The backup does not inherit an arbitrary `PATH`; link commands installed elsewhere into one of these directories. The backup checks for them before starting. Credential-free tests pass an explicit fixture directory for fake tools.

You need:

1. A source database login created with `scripts/setup-backup-role.sql`. Run that SQL only with a PostgreSQL administrator connection to the source database. It creates or updates `ledgerflow_backup` with `BYPASSRLS`, no superuser/CREATEDB/CREATEROLE, and `pg_read_all_data`. The backup job separately checks for write and object-creation privileges. Do not paste a password into this file, chat, or a workflow log.
2. A Google OAuth client dedicated to this backup. Authorize only `https://www.googleapis.com/auth/drive.file` (or rclone's equivalent `drive.file` scope), and retain a long-lived refresh token. The program rejects full-Drive scopes, read-only-only scopes, access tokens without a refresh token, and tokens whose scope cannot be verified.
3. An age **public** recipient in `AGE_RECIPIENT`. The backup program never needs the private identity.
4. A server-side Supabase service-role key for Storage reads. Never expose it to the browser.
5. For a restore drill only: the owner's age identity file with mode `600` or stricter, a separate loopback PostgreSQL server, and a separate empty loopback Supabase Storage target. Existing PostgreSQL roles must already exist; the drill does not create or grant cluster-wide roles.

## Backup configuration

Required environment variables:

| Variable | Meaning |
|---|---|
| `BACKUP_DATABASE_URL` | PostgreSQL URL for the source. Remote URLs must use `sslmode=require`, `verify-ca`, or `verify-full`; loopback test URLs may explicitly use `disable`. |
| `SUPABASE_URL` | HTTPS Supabase URL; loopback HTTP is test-only. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Storage read credential. |
| `AGE_RECIPIENT` | One age public recipient, never an `AGE-SECRET-KEY` identity. |
| `RCLONE_DRIVE_CONFIG` | rclone config text containing the Drive remote, **or** use the three variables below. |
| `RCLONE_DRIVE_CLIENT_ID` | Dedicated OAuth client id when not using config text. |
| `RCLONE_DRIVE_CLIENT_SECRET` | Dedicated OAuth client secret when not using config text. |
| `RCLONE_DRIVE_TOKEN` | OAuth token JSON containing `refresh_token` and the verified `drive.file` scope. |

Optional variables:

- `BACKUP_FOLDER`: Drive folder path; defaults to `LedgerFlow backups`.
- `RCLONE_REMOTE_NAME`: remote section name; defaults to `gdrive`.
- `BACKUP_MONTHLY` (backup scheduling only): `auto` (default; first UTC day of the month), `always`, or `never`.
- `BACKUP_ALERT_WEBHOOK_URL`: optional HTTPS failure webhook; loopback HTTP is test-only.
- `SUPABASE_PROJECT_REF`: public project reference included in alerts.
- `BACKUP_NOW` / `BACKUP_DATE` / `BACKUP_RANDOM`: explicitly scoped test overrides. Do not use them in production; setting both date overrides is refused.

Run from the repository root:

```bash
npx tsx scripts/drive-backup.ts
# or the compatibility launcher:
scripts/drive-backup.sh
```

A successful JSON report has `ok: true`, `checksumVerified: true`, and `restoreVerified: false`. Any failure exits nonzero and emits a redacted result. A Drive quota error is marked as possible, not as a successful backup.

## Verify remote ciphertext

```bash
BACKUP_MODE=google-drive \
REQUIRE_PITR=false \
MAX_BACKUP_AGE_HOURS=26 \
npx tsx scripts/verify-backups.ts
```

`BACKUP_MODE` must be `supabase`, `drive`, or `google-drive`; unknown values fail instead of silently selecting another provider. `REQUIRE_PITR` must be exactly `true` or `false`, and the maximum age must be a finite positive number. Drive mode is not Supabase PITR, so `REQUIRE_PITR=true` is refused.

The repository's existing `.github/workflows/backup-verify.yml` remains the Supabase Management API check. The CI `validate` job also runs the credential-free Drive/Storage/restore regression tests; they use fixtures and fake subprocesses, not live services. **No Drive schedule has been activated by this draft.** Add and approve a separate workflow only after credentials, least-privilege review, and a real disposable recovery drill are complete.

## Disposable restore drill

The restore command is intentionally refused unless `RESTORE_ALLOW_DISPOSABLE=ledgerflow-restore-v1` is set explicitly. It accepts only loopback administration and Storage targets, requires an empty Storage target, and drops only the random database and buckets it created.

**Trust boundary:** PostgreSQL warns that restoring a dump can execute SQL from the source superuser. Age encryption with a public recipient does not authenticate the sender. Restore only a backup you trust from your own source and Drive; do not restore an unsolicited or third-party dump, even into a disposable database.

```bash
RESTORE_ALLOW_DISPOSABLE=ledgerflow-restore-v1 \
BACKUP_ID='YYYYMMDDTHHMMSSZ-0123456789ab' \
BACKUP_MONTHLY=daily \
RESTORE_ADMIN_DATABASE_URL='postgresql://postgres:...@127.0.0.1:5432/postgres' \
RESTORE_STORAGE_URL='http://127.0.0.1:54321' \
RESTORE_STORAGE_SERVICE_ROLE_KEY='...'
AGE_IDENTITY_FILE='/owner-only/path/age-private.key' \
npx tsx scripts/drive-restore.ts
```

For the restore drill only, `BACKUP_MONTHLY` selects the copy to restore: `daily` (the default) or `monthly`. For compatibility, `true` and `always` also select `monthly`, while `false`, `auto`, and `never` select `daily`; these are restore selectors, not backup scheduling instructions. Set `BACKUP_MONTHLY` explicitly in the restore command rather than inheriting a backup scheduling value. Supply the same Drive configuration variables used for backup. `BACKUP_DATABASE_URL` and `SUPABASE_URL`, when supplied, are used to reject a target that is not separate from the source. Do not put real credentials in this command or in chat.

A successful report has `restoreVerified: true` and `targetDatabaseDropped: true`. `permissionsVerified` is deliberately `false`: the drill checks the captured table ACLs and relevant role memberships, not every PostgreSQL role, schema, function, sequence, database, or extension privilege. `scopedPermissionsVerified: true` records only that narrower check. If cleanup fails, the command fails and names only the disposable resource that needs manual owner review; it does not claim cleanup succeeded.

## Scope and limitations

- The TOC check covers schemas (except the commonly omitted `public` schema), relations and their data, sequences, functions/procedures/aggregates, triggers, policies, row-security entries, and extension entries. It uses same-snapshot catalog OIDs and captures extension membership and configuration-table metadata, including separately dumped configuration data where applicable. It does **not** prove equivalence for roles, role memberships, schema/function/sequence/database ACLs, types, domains, operators, casts, publications, subscriptions, large-object metadata, database settings, or every other PostgreSQL catalog class. The manifest records this scope instead of claiming complete catalog equality.
- PostgreSQL normally recreates extension-owned definitions through `CREATE EXTENSION` and dumps extension configuration data separately. The verifier allows entries that `pg_dump` intentionally omits for extension members, while still requiring required entries and configuration data when the captured schema/extension rules call for them. This draft does **not** prove that managed Supabase Auth/Storage schemas or extension-owned objects are completely and portably restored. Owner review of extension versions, managed schemas, and the restore target is required.
- Cluster roles, role passwords, and cluster-wide memberships are not recreated by this drill. The target must already contain compatible roles and extensions. A successful disposable restore is not a production Supabase platform restore, PITR proof, or certification of authentication/session behavior.
- Storage files are captured separately from their database metadata. The drill checks object bytes, bucket settings, and the scoped metadata captured by the backup; it does not prove object-store versioning, lifecycle rules, replication, or durability.
- No live Drive/Storage backup or disposable recovery has been run in this branch. The first-testers gate remains **NOT CERTIFIED** until a real run and independent owner approval are recorded.

## Evidence and incident response

Before certification, pin the commit and record a real disposable run covering database rows/sequences, catalog and ACLs, financial totals, wrong-workspace RLS, Storage objects, and cleanup. An independent qualified reviewer must inspect the security-sensitive backup/restore path.

If backup or verification fails:

1. Preserve the redacted output and Drive folder names; do not delete the only copy.
2. Check tool availability, TLS, role privileges, OAuth scope, age recipient, and Drive quota.
3. Retry with a new backup id rather than overwriting an existing folder.
4. Escalate to the owner for secrets, role changes, or production recovery. Never paste a private age identity, service-role key, database password, or OAuth token into a runbook, issue, or chat.
