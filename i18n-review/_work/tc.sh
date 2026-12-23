cd /home/user/ledgerflow; rm -rf node_modules/.cache/tsbuildinfo tsconfig.tsbuildinfo; find . -name '*.tsbuildinfo' -not -path './node_modules/*' -delete
/tmp/tsgo/node_modules/.bin/tsgo --noEmit > /tmp/w/tc.log 2>&1; grep -c 'error TS' /tmp/w/tc.log; grep 'error TS' /tmp/w/tc.log | head -${1:-60} | cut -c1-${2:-300}
