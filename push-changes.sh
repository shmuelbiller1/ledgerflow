#!/bin/bash
set -e
cd /home/user/ledgerflow
git add src/tests/reconcile-update-transaction-guard.test.ts
git commit -F commit-message.txt
git push origin push-final3:audit/recover-1317-1321-1322 --force
