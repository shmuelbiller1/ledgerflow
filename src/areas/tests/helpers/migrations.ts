/**
 * Reads the database definition (supabase/migrations/*.sql) for the structural guard tests:
 * which collections have a table, their per-table rules (lf_rules rows) and indexes.
 */
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase', 'migrations');

export function migrationsSql(): string {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort()
    .map(f => fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'))
    .join('\n');
}

function quotedNames(list: string): string[] {
  return Array.from(list.matchAll(/'([A-Za-z_][A-Za-z0-9_]*)'/g), m => m[1]);
}

/**
 * Tables a migration creates in a loop from a declared name array (`create table if not exists public.%I`
 * inside a `do $$ … $$` block). The FLO-Q tables are declared that way — eight identical tables are a
 * loop, not eight copies of the same 15 lines — so a reader that only looked for literal
 * `create table public."x"` statements would report them as missing.
 */
function loopDeclaredTables(sql: string): Array<{ names: string[]; rules: boolean; allowlist: boolean }> {
  return Array.from(sql.matchAll(/do \$\$([\s\S]*?)\$\$;/g), block => block[1])
    .filter(block => /create table if not exists public\.%I/.test(block))
    .map(block => {
      const declared = block.match(/(?:all_)?tables text\[\] := array\[([\s\S]*?)\];/);
      return {
        names: declared ? quotedNames(declared[1]) : [],
        // the same loop writes the lf_rules row; without it a browser write would not be refused
        rules: /insert into public\.lf_rules/.test(block),
        // ...and it must name the allowlist column: a row inserted without it leaves the guard's list
        // undefined, which is not the same statement as "this table accepts no browser key".
        allowlist: /insert into public\.lf_rules[\s\S]*?allowed_keys/.test(block),
      };
    })
    .filter(entry => entry.names.length > 0);
}

/** Every document table (one per collection), from the all_tables list in the init migration. */
export function documentTables(sql = migrationsSql()): string[] {
  const m = sql.match(/all_tables text\[\] := array\[([\s\S]*?)\];/);
  if (!m) throw new Error('all_tables list not found in supabase/migrations');
  // plus document tables created by later migrations (same shape: id + data jsonb)
  const later = Array.from(sql.matchAll(/create table (?:if not exists )?public\."?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(\s*id text primary key[\s\S]*?data jsonb/g), x => x[1]);
  return [...quotedNames(m[1]), ...later, ...loopDeclaredTables(sql).flatMap(entry => entry.names)];
}

/** Tables that have an lf_rules row (the guard trigger refuses browser writes on any other table). */
export function tablesWithRules(sql = migrationsSql()): string[] {
  const names = new Set<string>();
  for (const block of sql.matchAll(/insert into public\.lf_rules[^;]*;/g)) {
    for (const row of block[0].matchAll(/\(\s*'([A-Za-z_][A-Za-z0-9_]*)'/g)) names.add(row[1]);
    const unnest = block[0].match(/unnest\(array\[([\s\S]*?)\]\)/);
    if (unnest) quotedNames(unnest[1]).forEach(n => names.add(n));
  }
  for (const entry of loopDeclaredTables(sql)) {
    if (entry.rules) entry.names.forEach(name => names.add(name));
  }
  return Array.from(names);
}

/**
 * A table's allowed keys and immutable keys: the first and second '{...}' arrays of its lf_rules
 * row, plus later migrations' `allowed_keys = allowed_keys || array[...]` (same for immutable_keys).
 */
export function ruleArrays(table: string, sql = migrationsSql()): { allowed: string[]; immutable: string[]; hasExplicitAllowlist: boolean } {
  // A table created by a loop that inserts its lf_rules row with `allowed_keys = '{}'` has an explicit
  // empty allowlist: no key may be written from the browser.
  const loopEntry = loopDeclaredTables(sql).find(entry => entry.names.includes(table));
  if (loopEntry?.rules) {
    // Only a row that actually sets `allowed_keys` is an explicit empty allowlist; a loop that forgot the
    // column is reported as missing one, so the guard test catches it.
    return { allowed: [], immutable: [], hasExplicitAllowlist: loopEntry.allowlist };
  }
  const row = sql.match(new RegExp(`\\(\\s*'${table}'\\s*,\\s*'\\{([^}]*)\\}'(?:\\s*,\\s*'\\{([^}]*)\\}')?`));
  const split = (s?: string) => (s ? s.split(',').map(k => k.trim()).filter(Boolean) : []);
  const allowed = row ? split(row[1]) : [];
  const immutable = row ? split(row[2]) : [];
  let hasExplicitAllowlist = Boolean(row);
  for (const update of sql.matchAll(/update public\.lf_rules\s+set([\s\S]*?)where table_name\s*=\s*'([A-Za-z_][A-Za-z0-9_]*)'/g)) {
    if (update[2] !== table) continue;
    if (/allowed_keys\s*=\s*'\{\}'/.test(update[1])) {
      hasExplicitAllowlist = true;
    }
    const added = (column: string) => {
      const m = update[1].match(new RegExp(`${column}\\s*=\\s*(?:coalesce\\(\\s*${column}\\s*,\\s*'\\{\\}'\\s*\\)|${column})\\s*\\|\\|\\s*array\\[([\\s\\S]*?)\\]`));
      return m ? quotedNames(m[1]) : [];
    };
    const nextAllowed = added('allowed_keys');
    if (nextAllowed.length > 0) hasExplicitAllowlist = true;
    allowed.push(...nextAllowed);
    immutable.push(...added('immutable_keys'));
  }
  return { allowed, immutable, hasExplicitAllowlist };
}

/** True when an index covers (workspace_id, (data->>'field')) on the table. */
export function hasWorkspaceFieldIndex(table: string, field: string, sql = migrationsSql()): boolean {
  const quoted = table === table.toLowerCase() ? `(?:"${table}"|${table})` : `"${table}"`;
  // (workspace_id, (data->>'date')) or, since C-20, (workspace_id, (data->>'date') desc, id)
  const re = new RegExp(`create index[^;]*on public\\.${quoted}\\s*\\(\\s*workspace_id\\s*,\\s*\\(data->>'${field}'\\)(?:\\s+desc)?(?:\\s*,\\s*id)?\\s*\\)`, 'i');
  return re.test(sql);
}
