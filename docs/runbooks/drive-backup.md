# Nightly encrypted backup to Google Drive

Every night at 02:41 UTC, `.github/workflows/drive-backup.yml` runs `scripts/drive-backup.sh`:

1. **Copies the whole database.**
   - `ledgerflow-books-DATE.dump.age` holds every workspace and every table: all of the app's schemas (`public`, `private`, `sandbox`, `assistant`, ... and any added later). Only Supabase's own schemas (storage, realtime, vault and so on) are left out, because a new Supabase project already has them. The permissions are kept too, so a restore keeps the security hardening (which functions signed-out and signed-in users may call).
   - `ledgerflow-accounts-DATE.dump.age` holds the sign-in accounts (schema `auth`), when Supabase lets the connection read them. If it doesn't, the run says so and the books are still kept.
2. **Locks each copy with your own key** (age encryption to your public key). Only your private key opens it. GitHub, Google and the AIs never have that key.
3. **Uploads to your Google Drive**, into the folder `LedgerFlow backups/daily`, and checks the uploaded size. On the 1st of each month it also keeps a copy in `LedgerFlow backups/monthly`.
4. **Keeps 30 daily copies and 13 monthly ones**, and deletes older ones for good (not to the Drive bin, which would keep them 30 more days and count them against your space).
5. **Fails loudly:** a failed run turns red and GitHub e-mails you. Until the setup below is done, it fails every night.

The connection to Google Drive uses **rclone** with the scope `drive.file`. It can only see and change the files it created, never anything else in your Drive. You can cut it off at any time: Google Account → Security → Third-party access → rclone → Remove access.

## Setup (once, about 15 minutes)

You need a computer with a terminal (Windows: PowerShell; Mac: Terminal). Nothing secret is pasted into a chat: each secret goes straight into GitHub.

### 1. Your lock key

1. Install **age**:
   - Windows: `winget install FiloSottile.age`
   - Mac: `brew install age`
   - or download it from https://github.com/FiloSottile/age/releases
2. Run:
   ```
   age-keygen -o ledgerflow-backup-key.txt
   ```
   It prints `Public key: age1...`. Copy that line; it goes into GitHub in step 4.
3. Open `ledgerflow-backup-key.txt` and save **its whole content** (the line starting `AGE-SECRET-KEY-`) as a secure note in Proton Pass. Also print one copy and keep it somewhere safe.

   **Without this key no backup can ever be opened, by anyone, including you.**

### 2. Permission to write to your Drive

1. Install **rclone**:
   - Windows: `winget install Rclone.Rclone`
   - Mac: `brew install rclone`
   - or https://rclone.org/downloads
2. Run:
   ```
   rclone config create gdrive drive scope=drive.file
   ```
   A Google sign-in page opens. Sign in with the account whose Drive should hold the backups, then click **Allow**.
3. Run:
   ```
   rclone config show gdrive
   ```
   Copy everything after `token = `. It is one line starting `{"access_token"` and ending `}`.

### 3. The database connection

1. Open the Supabase dashboard, choose the project, then **Connect**.
2. Copy the **Session pooler** connection string (`postgresql://postgres.sbxxbbscuwmlkvcvkbxi:[YOUR-PASSWORD]@...pooler.supabase.com:5432/postgres`).
   - It has to be the *pooler* one: GitHub's machines cannot reach the direct address.
3. Put your database password in place of `[YOUR-PASSWORD]`. If you don't know it, reset it under Project Settings → Database. The app's own connection setting in Vercel uses the same password, so update `DATABASE_URL` there too if you reset it.

### 4. Put the three things into GitHub, protected

1. On github.com, open the repository, then **Settings → Environments → New environment**, and name it `nightly-backup`.
2. Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main`.
   - This is what keeps pull requests and forks from ever reading these secrets.
3. Under **Environment secrets**, add:
   - `BACKUP_DATABASE_URL`: the connection string from step 3.
   - `RCLONE_DRIVE_TOKEN`: the token from step 2.
4. Under **Environment variables**, add `BACKUP_AGE_RECIPIENT`: the `age1...` public key from step 1.

### 5. First run

1. Go to **Actions → Nightly encrypted backup to Google Drive → Run workflow**.
2. After a few minutes it should be green.
3. Check that the folder `LedgerFlow backups/daily` in your Drive now holds the files.

## Restore

1. Download the file you need from Drive, for example `ledgerflow-books-2026-12-04.dump.age`.
2. Unlock it with your key:
   ```
   age --decrypt -i ledgerflow-backup-key.txt -o books.dump ledgerflow-books-2026-12-04.dump.age
   ```
3. Look inside without changing anything:
   ```
   pg_restore --list books.dump
   ```
4. Restore it into a **new, empty** database (a new Supabase project, or a branch), never straight over the live one:
   ```
   pg_restore --no-owner --dbname="postgresql://...new database..." books.dump
   ```
   Restore into a new **Supabase** project (or branch): it already has the roles the permissions name (`anon`, `authenticated`, `service_role`). Restore the accounts file the same way first if you need it. Then point the app at it, or copy back only what was lost. Ask AI #1 to do this step with you.

   For restoring a single workspace from the app's own backup file, see [../security/restore-runbook.md](../security/restore-runbook.md).

## Notes

- **One secret to protect:** the database password now also lives in GitHub, in the protected environment only. A read-only backup account would be better. Supabase decides whether such an account may read past the row rules, so that is a later step, to be tested on a Supabase branch first.
- **Size:** each nightly copy is compressed. Watch your Drive's free space; 30 daily copies plus 13 monthly ones are kept.
- **Tested** (4 Dec, local database): every table copied and restored into an empty database (243 of 243, with the revoked permissions still revoked); the file is unreadable without the key; the wrong key is refused; old copies are removed; the monthly copy is made on the 1st; a database that cannot be reached fails the run and uploads nothing.
