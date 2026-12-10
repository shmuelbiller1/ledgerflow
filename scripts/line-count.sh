#!/usr/bin/env bash
# Counts tracked lines by kind and appends one dated row to docs/LINE_COUNT.md (one row per day).
set -euo pipefail
count() { { git ls-files -z -- "$@" | xargs -0 cat 2>/dev/null || true; } | wc -l | tr -d ' '; }
app=$(count 'src/*.ts' 'src/*.tsx' ':!src/tests/*' ':!*.test.ts' ':!*.test.tsx')
tests=$(count 'src/tests/*' '*.test.ts' '*.test.tsx' 'e2e/*.ts')
sql=$(count '*.sql')
docs=$(count 'docs/*.md' '*.md')
total=$((app + tests + sql + docs))
# Open to-do items: the tracker (lead list) and each AI's authoritative per-agent queue file.
todo=$(grep -c '^[[:space:]]*- \[ \]' docs/TRACKER.md || true)
list2=$(grep -c '^- \[ \] P2-' docs/TODO_2.md 2>/dev/null || true)
done_=$(grep -c '^[[:space:]]*- \[x\]' docs/TRACKER.md || true)
queue_count() {
  awk '
    /^## Active queue([[:space:]]|$)/ { active=1; next }
    active && /^## / { active=0 }
    active && /^[[:space:]]*[0-9]+[.)] / && $0 !~ /\[x\]|✅/ { open++ }
    END { print open + 0 }
  ' "$1"
}
queues=""
for n in 2 3 4 5 6 7; do
  file="docs/coordination/AI-${n}.md"
  [[ -f "$file" ]] || continue
  queues+="#${n}:$(queue_count "$file") "
done
queues=${queues% }
day=$(date -u +%Y-%m-%d)
f=docs/LINE_COUNT.md
if [[ ! -f "$f" ]]; then
  printf '# Lines of code, one row per day\n\nApp = src without tests; Tests = unit + browser tests; To-do = items in docs/TRACKER.md (the lead list); AI queues = open numbered tasks in the authoritative per-agent files under docs/coordination/AI-<N>.md. Written by scripts/line-count.sh (daily by GitHub Actions).\n\n| Date | App | Tests | SQL | Docs | Total | To-do open | To-do done | List 2 open | AI queues (open) |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---|\n' > "$f"
fi
grep -v "^| $day |" "$f" > "$f.tmp" && mv "$f.tmp" "$f"
printf '| %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |\n' "$day" "$app" "$tests" "$sql" "$docs" "$total" "$todo" "$done_" "$list2" "$queues" >> "$f"
tail -1 "$f"
