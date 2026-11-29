#!/usr/bin/env python3
"""Print command files with describe/audit/preview/inverse blocks and comments removed, with line numbers."""
import re, sys
SKIP = re.compile(r'^\s*(describe|audit|async preview|preview|inverse|refusals|next)\b[^\n]*[\{\[(]\s*$|^\s*describe: commandDescription|^\s*inverse\(\) \{ return null; \},?$')
for path in sys.argv[1:]:
    lines = open(path).read().split('\n')
    print(f'=== {path}')
    i, n = 0, len(lines)
    while i < n:
        raw = lines[i]; s = raw.strip()
        if s.startswith('//') or s.startswith('*') or s.startswith('/**') or s == '':
            i += 1; continue
        if SKIP.match(raw) and not s.endswith(';'):
            depth = raw.count('{') + raw.count('[') + raw.count('(') - raw.count('}') - raw.count(']') - raw.count(')')
            j = i + 1
            while depth > 0 and j < n:
                depth += lines[j].count('{') + lines[j].count('[') + lines[j].count('(') - lines[j].count('}') - lines[j].count(']') - lines[j].count(')')
                j += 1
            i = j; continue
        if re.match(r'^import ', s): i += 1; continue
        print(f'{i+1:4} {raw[:210]}')
        i += 1
