# Restore runbook (SEC-11)

There are two separate backups:

| | The app's own workspace backup | Supabase's database backup |
|---|---|---|
| What it holds | One workspace's books and records (the JSON file from Settings → Backup) | The whole database: every workspace, every user, at once |
| Who makes it | The workspace owner, from the app | Supabase, nightly, on a paid plan only |
| Restores | One workspace, from inside the app, in seconds, nothing else touched | The whole project; every workspace goes back to the same moment, and the app is down while it runs |
| Use it for | One company's mistake: wrong import, deleted records, a bad month | The database is lost or damaged for everyone |

## What a workspace backup restore is proven to do

`src/tests/sec11-restore-proof.test.ts` (real database, run in USD, JPY and KWD books) does this:

1. Makes books through the real command door: an invoice, a credit note, a payment that is applied and part refunded, a journal, a fixed-asset cost addition and a stock purchase. It also adds vendors, projects, budgets, tax rates, employees, recurring rules, templates and loans, and closes October.
2. Downloads the backup the way the owner's browser does.
3. Deletes the workspace completely: every row of every table that carries its id, and the workspace row. It then makes a new, empty workspace for the same owner.
4. Restores the downloaded file through the owner's restore door.
5. Checks the result:
   - a second backup equals the first, collection by collection, record by record and field by field;
   - the balances report is identical;
   - the trial balance from the ledger is identical to the last unit of the books' currency and sums to zero;
   - the close date comes back.
6. Restores the same file again over a day of later work (a new asset, customer and sale). Everything made after the backup is gone, and the books are the backup's again.

Two bugs were found by writing this test, and both are fixed in the same change:

- **Assets could not be deleted.** The fixed-asset guard returned nothing on a server-side delete, so assets were never deleted. An asset bought after the backup survived a restore. Fixed by `supabase/migrations/20261203050000_asset_guard_server_delete.sql`.
- **Unapplied payments posted the wrong amount in yen and KWD books.** A payment received with no document to apply it to posted 1/100 of its amount in yen books, and ×10 in KWD books. Fixed in `paymentService.ts` and tested by `payment-unapplied-books-currency.test.ts`.

## How to restore one workspace

1. **Find the file.** Use the newest backup made before the problem. The name looks like `…-backup-<workspaceId>-<date>.json`, from Settings → Backup.
   - A backup restores only into the workspace it came from: the workspace id inside the file must match.
   - A file saved by the browser when the server backup failed is refused. It holds only what the screen had loaded.
2. **Sign in as an owner** with two-step sign-in (aal2). API keys can never restore.
3. **Take a backup of the current state first.** A restore replaces every restorable record.
4. **Open Settings → Backup → Restore and choose the file.**
   - The server checks the file's checksum and signature, every ledger entry, and every record's workspace. Any failure refuses the whole restore and changes nothing.
   - The restore runs in one database transaction: it all happens or none of it does.
5. **If the books are closed** (lock date set), only an unchanged file exported by this server, made when the books were closed at least as far as they are now, is accepted.
   - An older file is refused with the date it was closed through.
   - Reopen those months first, or use a later backup.
6. **Afterwards:**
   - The audit trail has a `WORKSPACE_RESTORED` line saying who restored, how many records in each table, the file's checksum, and whether it was signed.
   - Reconnect anything a backup never carries:
     - bank feeds;
     - connected tools;
     - webhooks;
     - API keys;
     - invitations.
   - Members are never changed by a restore.
   - Uploaded files are never restored from a backup. The restore answer lists files the backup names that are not in the workspace.

What a backup leaves out, and why: `NOT_IN_BACKUP` in `src/server/services/workspaceRestoreService.ts`.

## Supabase's own backups

Source: Supabase's documentation, read 3 Dec 2026 (supabase.com/docs/guides/platform/backups and supabase.com/pricing).

| Plan | Nightly backups | Kept for | Point-in-time recovery |
|---|---|---|---|
| Free | **None.** Supabase advises running `supabase db dump` yourself | — | No |
| Pro | Once a day | 7 days | Paid add-on, about $100 a month per 7 days kept |
| Team | Once a day | 14 days | Paid add-on |
| Enterprise | Once a day | Up to 30 days | Paid add-on |

**What PITR adds:** recovery to any moment, to the second. At worst about two minutes of work is lost. Turning PITR on stops the nightly backups.

**What a Supabase backup does not cover:**

- **Uploaded files.** Files in Supabase Storage (attachments, receipts) are not in the database backup, only their details. A file deleted after the backup is not brought back.
- **Passwords of custom database roles.** Set them again after a restore.
- **Single workspaces.** A restore replaces the whole database: every workspace goes back to the same moment. To keep newer work in other workspaces, restore into a new project, then use that workspace's app backup.
- **Downtime.** The project cannot be used while a restore runs; the time depends on the database size.
- **Downloads.** Nightly physical backups cannot be downloaded. A copy to keep elsewhere is a `pg_dump` / `supabase db dump`.
- **A deleted project.** Deleting the project deletes its backups too.

## The nightly check (S-19, SEC-11)

`.github/workflows/backup-verify.yml` runs at 04:23 UTC every day. It asks Supabase's Management API for the newest completed backup. If none is younger than 26 hours, it fails.

Since SEC-11, the run also **fails when the access token is missing**. Before, it passed with a warning, so it checked nothing and told no one. A failed scheduled run e-mails the repository owner; that e-mail is the alert. `BACKUP_ALERT_WEBHOOK_URL` can send the same alert to a chat channel.

To turn it on, add these in GitHub → Settings → Secrets and variables → Actions:

- the secret `SUPABASE_ACCESS_TOKEN`: a personal access token with backup read access;
- optionally, the variable `SUPABASE_PROJECT_REF`.

On the Free plan, the check will fail every night until there are backups: either move to Pro or keep your own dump.

Recovery steps when it fails: `docs/runbooks/backup-verification.md`.

## Encrypted Drive whole-database drill

The separate whole-database backup/restore draft is documented in [`docs/runbooks/drive-backup.md](../runbooks/drive-backup.md`). It includes Storage objects and uses only a disposable loopback target. Remote checksum verification is not a restore proof; no live encrypted Drive/Storage recovery has been performed in this branch, and the first-testers gate remains not certified.
