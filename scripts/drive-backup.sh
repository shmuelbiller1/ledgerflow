#!/usr/bin/env bash
# Compatibility entry point for the original PR #1158 prototype. The implementation
# lives in TypeScript so snapshot, Storage, checksum and restore tests share code.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if ! command -v npx >/dev/null 2>&1; then
  echo "drive-backup: Node.js/npm is required" >&2
  exit 1
fi
exec npx --no-install tsx scripts/drive-backup.ts
