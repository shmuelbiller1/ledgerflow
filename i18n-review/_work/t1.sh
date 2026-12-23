cd /home/user/ledgerflow; NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic node --import tsx --test --test-force-exit --test-reporter=tap "$@" > /tmp/w/t1.tap 2>&1
grep -E '^# (tests|pass|fail)' /tmp/w/t1.tap; grep -nE '^\s*not ok' /tmp/w/t1.tap | head -${N:-40} | cut -c1-${M:-220}
