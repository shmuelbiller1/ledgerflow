#!/bin/bash
# print file with line numbers, omitting comment-only lines and long string rows trimmed
for f in "$@"; do echo "=== $f"; awk '{ l=$0; if (l ~ /^[[:space:]]*(\*|\/\*\*|\/\/|\*\/)/) next; if (length(l)>220) l=substr(l,1,220)"…"; printf "%4d %s\n", NR, l }' "$f"; done
