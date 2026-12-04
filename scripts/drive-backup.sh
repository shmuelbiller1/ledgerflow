#!/usr/bin/env bash
# Nightly encrypted backup of the whole database to the owner's Google Drive (owner, 4 Dec).
#
#   1. pg_dump the books (every schema of the app: public, private, sandbox, assistant, ... and any added
#      later; only Supabase's own schemas are left out), and separately the sign-in accounts (schema
#      auth) when the connection may read them. Grants and revokes are kept, so a restore keeps the
#      security hardening (which functions anon/authenticated may call);
#   2. check each dump is a readable archive (pg_restore --list);
#   3. encrypt each with age to the owner's PUBLIC key: only the owner's private key opens it; the
#      runner, GitHub, Google and the AIs never hold that key;
#   4. upload to Google Drive with rclone (scope drive.file: it sees only the files it created), and
#      check the uploaded size matches;
#   5. keep 30 daily copies; on the 1st of the month also keep a monthly copy for 13 months.
#
# Any failure exits non-zero, so the scheduled run goes red and GitHub e-mails the owner.
# Restore: docs/runbooks/drive-backup.md. Nothing secret is printed.
#
# Environment:
#   BACKUP_DATABASE_URL   postgres connection string (secret)
#   AGE_RECIPIENT         the owner's age public key, "age1..."
#   RCLONE_DRIVE_TOKEN    rclone's Google Drive token JSON (secret); not needed with RCLONE_REMOTE set
#   RCLONE_REMOTE         optional: an rclone remote path to use instead of Google Drive (tests)
#   BACKUP_FOLDER         optional: folder name (default "LedgerFlow backups")
#   BACKUP_DATE           optional: YYYY-MM-DD to stamp the files (default: today, UTC)
set -euo pipefail

fail() { echo "drive-backup: $*" >&2; exit 1; }

[[ -n "${BACKUP_DATABASE_URL:-}" ]] || fail "BACKUP_DATABASE_URL is not set (see docs/runbooks/drive-backup.md)"
[[ "${AGE_RECIPIENT:-}" == age1* ]] || fail "AGE_RECIPIENT must be the owner's age public key (age1...)"
for tool in pg_dump pg_restore age rclone; do command -v "$tool" >/dev/null || fail "$tool is not installed"; done

FOLDER="${BACKUP_FOLDER:-LedgerFlow backups}"
DATE="${BACKUP_DATE:-$(date -u +%F)}"
[[ "$DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail "BACKUP_DATE must be YYYY-MM-DD"

if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  REMOTE="$RCLONE_REMOTE"
else
  [[ -n "${RCLONE_DRIVE_TOKEN:-}" ]] || fail "RCLONE_DRIVE_TOKEN is not set (see docs/runbooks/drive-backup.md)"
  export RCLONE_CONFIG_GDRIVE_TYPE=drive
  export RCLONE_CONFIG_GDRIVE_SCOPE=drive.file
  export RCLONE_CONFIG_GDRIVE_TOKEN="$RCLONE_DRIVE_TOKEN"
  # Old copies are deleted for good: Drive's bin keeps files 30 more days and counts them against the quota.
  export RCLONE_DRIVE_USE_TRASH=false
  REMOTE="gdrive:$FOLDER"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
umask 077
# rclone is configured only through the environment above; an empty file keeps it from looking for one
export RCLONE_CONFIG="$WORK/rclone.conf"
: >"$RCLONE_CONFIG"

# Each step reports its own result (a function called from `if`/`||` does not stop on errors by itself).
dump() { # name, then pg_dump arguments
  local name="$1"; shift
  pg_dump --format=custom --no-owner --dbname="$BACKUP_DATABASE_URL" --file="$WORK/$name.dump" "$@" || return 1
  pg_restore --list "$WORK/$name.dump" >/dev/null || { echo "$name: the dump is not a readable archive" >&2; return 1; }
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$WORK/ledgerflow-$name-$DATE.dump.age" "$WORK/$name.dump" || return 1
  rm -f "$WORK/$name.dump"
}

# Schemas Supabase creates and runs itself: a new Supabase project already has them, so they are not
# part of the books. (auth is copied on its own below.) Everything else is the app's and is copied.
SUPABASE_SCHEMAS=(auth storage realtime _realtime supabase_functions supabase_migrations graphql graphql_public
  vault pgsodium pgsodium_masks extensions net cron pgbouncer _analytics pgmq pgtle)
exclude=()
for schema in "${SUPABASE_SCHEMAS[@]}"; do exclude+=("--exclude-schema=$schema"); done

# The books: every workspace, every table, every schema of the app. This one must succeed.
dump books "${exclude[@]}" || fail "the books could not be copied and encrypted"
# The sign-in accounts. Supabase may not let this connection read them; the books are still kept, and
# the run says so (without them, people sign in again by resetting their password after a full restore).
if ! dump accounts --schema=auth 2>"$WORK/accounts.err"; then
  rm -f "$WORK/accounts.dump" "$WORK/ledgerflow-accounts-$DATE.dump.age"
  echo "drive-backup: WARNING the sign-in accounts (schema auth) were not copied: $(head -c 300 "$WORK/accounts.err")" >&2
fi
rm -f "$WORK/accounts.err"

shopt -s nullglob
uploads=("$WORK"/*.dump.age)
[[ "${#uploads[@]}" -ge 1 ]] || fail "nothing to upload"

for file in "${uploads[@]}"; do
  base="$(basename "$file")"
  rclone copyto "$file" "$REMOTE/daily/$base"
  local_size="$(stat -c %s "$file")"
  remote_size="$(rclone size --json "$REMOTE/daily/$base" | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p')"
  [[ "$local_size" = "$remote_size" ]] || fail "$base: uploaded size $remote_size differs from $local_size"
  if [[ "${DATE:8:2}" = "01" ]]; then rclone copyto "$file" "$REMOTE/monthly/$base"; fi
  echo "drive-backup: uploaded $base ($local_size bytes)"
done

# Keep 30 days of daily copies and 13 months of monthly ones (by the date in the file name, so a slow
# upload never shortens the window).
prune() { # sub-folder, keep-from date
  local sub="$1" keep_from="$2" name stamp listing
  # The folder may not exist yet (monthly/ before the first 1st): make it, then a failed listing is a
  # real failure and turns the run red instead of silently skipping the clean-up.
  rclone mkdir "$REMOTE/$sub" || fail "could not open $sub/ to remove old copies"
  listing="$(rclone lsf --files-only "$REMOTE/$sub")" || fail "could not list $sub/ to remove old copies"
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    stamp="$(sed -n 's/.*-\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\)\.dump\.age$/\1/p' <<<"$name")"
    if [[ -n "$stamp" ]] && [[ "$stamp" < "$keep_from" ]]; then rclone deletefile "$REMOTE/$sub/$name"; echo "drive-backup: removed old $sub/$name"; fi
  done <<<"$listing"
}
prune daily "$(date -u -d "$DATE - 30 days" +%F)"
prune monthly "$(date -u -d "$DATE - 13 months" +%F)"

echo "drive-backup: done ($DATE)"
