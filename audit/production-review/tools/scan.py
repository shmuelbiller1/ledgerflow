#!/usr/bin/env python3
"""
Automated lead scan over the production files the 2026-11-22 audit left NOT REVIEWED (tests excluded).
Each hit is a lead for the manual pass, not a finding. Run from the repository root:
    python3 audit/production-review/tools/scan.py > audit/production-review/tools/scan-leads.md
"""
import csv, os, re, collections

INV = 'audit/accounting-review-2026-11-22/INVENTORY.csv'
rows = [r for r in csv.DictReader(open(INV)) if r['status_this_audit'].strip() == 'NOT REVIEWED' and r['area'] != 'Tests and fixtures']
CODE = ('.ts', '.tsx', '.mjs', '.js')
files = [r['path'] for r in rows if os.path.isfile(r['path'])]

def code_lines(path):
    with open(path, errors='ignore') as fh:
        for n, line in enumerate(fh, 1):
            s = line.strip()
            if s.startswith(('//', '*', '/*')):
                continue
            yield n, line.rstrip('\n')

RULES = {
    'S1 fixed /100 or *100 on a cents value (currency-unaware scale)': (CODE, re.compile(r'(cents|minor|amount\w*)\)?\s*/\s*100\b(?!\s*\))|\b100\s*\*\s*\w*(amount|price|rate)\b|(cents|amountCents|totalCents)\w*\s*/\s*100\)\.toFixed\(2\)', re.I)),
    'S2 Math.round(x * 100) from a float amount': (CODE, re.compile(r'Math\.round\([^)]*\*\s*100\s*\)')),
    'S3 money ?? / || fallback to a second field': (CODE, re.compile(r'\b\w+\.\w*(Cents|Amount)\b\s*(\?\?|\|\|)\s*\w+\.\w*(Cents|Amount)\b')),
    'S4 SQL text built with ${} interpolation': (CODE, re.compile(r'`[^`]*\b(SELECT|INSERT|UPDATE|DELETE|WHERE|ORDER BY)\b[^`]*\$\{', re.I)),
    'S5 toISOString().slice(0, 10) (UTC day, can be yesterday/tomorrow locally)': (CODE, re.compile(r'toISOString\(\)\s*\.\s*(slice|substring)\(\s*0\s*,\s*10\s*\)|toISOString\(\)\.split\([\'"]T')),
    'S6 new Date("YYYY-MM-DD"-like) parse of a stored date': (CODE, re.compile(r'new Date\(\s*\w+(\.\w+)*\.(date|issueDate|dueDate|startDate|endDate|periodEnd|periodStart)\s*\)')),
    'S7 .sort() with no comparator': (CODE, re.compile(r'\.sort\(\s*\)')),
    'S8 dangerouslySetInnerHTML / eval / new Function': (CODE, re.compile(r'dangerouslySetInnerHTML|\beval\(|new Function\(')),
    'S9 empty catch block': (CODE, re.compile(r'catch\s*(\(\s*\w*\s*\))?\s*\{\s*\}')),
    'S10 Math.random in server or id/token code': (CODE, re.compile(r'Math\.random\(')),
    'S11 parseFloat on a money value': (CODE, re.compile(r'parseFloat\([^)]*(amount|price|total|balance|cost|value)', re.I)),
    'S12 floating money sum (reduce with + on amount / 100)': (CODE, re.compile(r'reduce\([^)]*\+\s*[^)]*/\s*100')),
}

hits = collections.defaultdict(list)
for path in files:
    ext = os.path.splitext(path)[1]
    if ext not in CODE:
        continue
    for n, line in code_lines(path):
        for name, (exts, rx) in RULES.items():
            if ext in exts and rx.search(line):
                hits[name].append((path, n, line.strip()[:160]))

# migrations: tables without row level security, permissive policies, SECURITY DEFINER without search_path
mig = sorted(p for p in files if p.startswith('supabase/migrations/') and p.endswith('.sql'))
all_sql = {p: open(p, errors='ignore').read() for p in sorted(os.path.join('supabase/migrations', f) for f in os.listdir('supabase/migrations') if f.endswith('.sql'))}
created = {}
for p, sql in all_sql.items():
    for m in re.finditer(r'create table (?:if not exists )?(?:public\.)?"?(\w+)"?', sql, re.I):
        created.setdefault(m.group(1).lower(), p)
rls = set(m.group(1).lower() for sql in all_sql.values() for m in re.finditer(r'alter table (?:if exists )?(?:only )?(?:public\.)?"?(\w+)"?\s+enable row level security', sql, re.I))
for t, p in sorted(created.items()):
    if t not in rls and p in mig:
        hits['M1 table created with no ENABLE ROW LEVEL SECURITY anywhere'].append((p, 0, t))
for p in mig:
    sql = all_sql[p]
    for m in re.finditer(r'using\s*\(\s*true\s*\)|with check\s*\(\s*true\s*\)', sql, re.I):
        hits['M2 policy USING (true) / WITH CHECK (true)'].append((p, sql[:m.start()].count('\n') + 1, m.group(0)))
    for m in re.finditer(r'security definer', sql, re.I):
        body = sql[m.start():m.start() + 600].lower()
        if 'search_path' not in body and 'search_path' not in sql[max(0, m.start() - 400):m.start()].lower():
            hits['M3 SECURITY DEFINER without a fixed search_path'].append((p, sql[:m.start()].count('\n') + 1, 'security definer'))
    for m in re.finditer(r'grant [^;]* to (anon|public)\b', sql, re.I):
        hits['M4 grant to anon/public'].append((p, sql[:m.start()].count('\n') + 1, m.group(0)[:120]))

print('# Automated lead scan — production files not reviewed by the 2026-11-22 audit\n')
print(f'Files scanned: {len(files)} ({sum(1 for p in files if p.endswith(CODE))} code, {len(mig)} migrations).\n')
print('| Rule | Leads |\n|---|---|')
for name in list(RULES) + ['M1 table created with no ENABLE ROW LEVEL SECURITY anywhere', 'M2 policy USING (true) / WITH CHECK (true)', 'M3 SECURITY DEFINER without a fixed search_path', 'M4 grant to anon/public']:
    print(f'| {name} | {len(hits[name])} |')
for name in hits:
    print(f'\n## {name}\n')
    for p, n, s in hits[name]:
        print(f'- `{p}:{n}` — `{s}`')
