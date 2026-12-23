#!/bin/bash
# batch.sh <file list> <out> [batch size] : tests in shared processes; files of a failing batch run again on their own
export NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic NODE_OPTIONS=--max-old-space-size=2600
rm -rf $2; mkdir -p $2/b; split -l ${3:-12} $1 $2/b/x
one() { d=$1; f=$2; if timeout 240 node --import tsx --test --experimental-test-isolation=none --test-force-exit --test-timeout=100000 --test-reporter=tap $(cat $f) > $f.log 2>&1; then echo "$f ok" >> $d/done; else while read t; do if timeout 240 node --import tsx --test --test-force-exit --test-timeout=200000 --test-reporter=tap $t > $d/single.log.$$ 2>&1; then echo "$t ok" >> $d/singles; else echo "$t FAIL" >> $d/singles; { echo "##### $t"; cat $d/single.log.$$; } >> $d/fail.$$.log; fi; done < $f; echo "$f split" >> $d/done; fi; }
export -f one
ls $2/b/x?? $2/b/x??? 2>/dev/null | xargs -P 2 -I{} bash -c "one $2 {}"
echo ALLDONE >> $2/done
