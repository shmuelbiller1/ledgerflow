/**
 * #1371: compare supabase/migrations on main with the hosted database's migration history.
 *
 * Runs on a schedule against main (never as a pull-request check): migrations are applied to the
 * live database only AFTER their PR merges, so a file that is on main but not yet live is
 * "pending" and allowed for `graceHours` (default 24) after it landed on main. The run fails when
 * a pending migration is older than that, or when the live history holds a migration the repo
 * does not have.
 *
 * Reads the history through the Supabase Management API
 * (GET /v1/projects/{ref}/database/migrations) with the SUPABASE_ACCESS_TOKEN the backup check
 * already uses, so no database password is stored in GitHub. Names are compared, not versions:
 * the hosted history records some migrations under the time they were applied. An unnamed
 * live migration can match only an exact file version; ambiguous repository names fail closed.
 *
 * Never logs the token.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractProjectRef } from './verify-backups';
import { byCodeUnit } from '../src/lib/codeUnitOrder';

export interface RepoMigration { file: string; name: string; addedAt: Date | null }
export interface LiveMigration { version: string; name: string }
export interface DriftResult {
  ok: boolean;
  pending: string[];
  overdue: string[];
  liveOnly: string[];
  repoCount: number;
  liveCount: number;
}

/** `20261216090000_estimate_sign_links.sql` → `estimate_sign_links`; live names may also carry the number. */
export function migrationName(raw: string): string {
  return raw.replace(/\.sql$/, '').replace(/^\d+_/, '');
}

function validGraceHours(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 24;
}

export function evaluateMigrationDrift(
  repo: readonly RepoMigration[],
  live: readonly LiveMigration[],
  now: Date,
  graceHours = 24,
): DriftResult {
  const repoByName = new Map<string, RepoMigration>();
  const repoByVersion = new Map<string, RepoMigration>();
  for (const m of repo) {
    if (repoByName.has(m.name)) throw new Error(`Ambiguous repository migration name: ${m.name}.`);
    repoByName.set(m.name, m);
    const separator = m.file.indexOf('_');
    if (separator > 0) {
      const version = m.file.slice(0, separator);
      if (repoByVersion.has(version)) throw new Error(`Ambiguous repository migration version: ${version}.`);
      repoByVersion.set(version, m);
    }
  }
  const matched = new Set<RepoMigration>();
  const liveOnly: string[] = [];
  // Prefer named rows: a live version can be its apply time rather than its file version.
  // Every live row may satisfy at most one repo file, and each repo file only one live row.
  for (const m of live) {
    if (!m.name.trim()) continue;
    const name = migrationName(m.name.trim());
    const candidate = repoByName.get(name);
    if (candidate && !matched.has(candidate)) matched.add(candidate);
    else liveOnly.push(name);
  }
  for (const m of live) {
    if (m.name.trim()) continue;
    const version = m.version.trim();
    const candidate = repoByVersion.get(version);
    if (candidate && !matched.has(candidate)) matched.add(candidate);
    else liveOnly.push(version || '(unnamed migration)');
  }
  const grace = validGraceHours(graceHours);
  const pending: string[] = [];
  const overdue: string[] = [];
  for (const m of repo) {
    if (matched.has(m)) continue;
    // Unknown or invalid dates count as overdue: fail closed rather than wait forever.
    const ageHours = m.addedAt ? (now.getTime() - m.addedAt.getTime()) / 3_600_000 : Infinity;
    (!Number.isFinite(ageHours) || ageHours > grace ? overdue : pending).push(m.file);
  }
  liveOnly.sort(byCodeUnit);
  return { ok: overdue.length === 0 && liveOnly.length === 0, pending, overdue, liveOnly, repoCount: repo.length, liveCount: live.length };
}

/** Each migration file with the time its adding commit landed on the checked-out branch. */
export function repoMigrations(dir = 'supabase/migrations'): RepoMigration[] {
  return fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort(byCodeUnit).map(file => {
    let addedAt: Date | null = null;
    try {
      // This scheduled job runs on Ubuntu; do not resolve an executable via PATH.
      const out = execFileSync('/usr/bin/git', ['log', '--diff-filter=A', '--format=%cI', '-1', '--', path.join(dir, file)], { encoding: 'utf8' }).trim();
      if (out) addedAt = new Date(out);
    } catch { /* no git history: treated as overdue */ }
    return { file, name: migrationName(file), addedAt };
  });
}

export async function fetchLiveMigrations(projectRef: string, accessToken: string, fetchImpl: typeof fetch = fetch, apiBaseUrl = 'https://api.supabase.com'): Promise<LiveMigration[]> {
  if (!/^[a-z0-9]{10,32}$/i.test(projectRef)) throw new Error('Invalid SUPABASE_PROJECT_REF format.');
  if (!accessToken.trim()) throw new Error('SUPABASE_ACCESS_TOKEN is required.');
  let base = apiBaseUrl;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const response = await fetchImpl(`${base}/v1/projects/${encodeURIComponent(projectRef)}/database/migrations`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken.trim()}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Supabase Management API returned HTTP ${response.status}.`);
  const body: unknown = await response.json();
  if (!Array.isArray(body)) throw new Error('The migration history response was not a list.');
  return body.map(row => {
    const r = (row ?? {}) as Record<string, unknown>;
    return { version: String(r.version ?? ''), name: String(r.name ?? '') };
  });
}

export async function runMigrationDriftCli(): Promise<number> {
  const projectRef = (process.env.SUPABASE_PROJECT_REF || extractProjectRef() || '').trim();
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || '').trim();
  const graceHours = validGraceHours(Number(process.env.MIGRATION_GRACE_HOURS || '24'));
  if (!projectRef || !accessToken) {
    console.error(JSON.stringify({ ok: false, reason: 'SUPABASE_ACCESS_TOKEN (or SUPABASE_PROJECT_REF) is not set.' }));
    return 1;
  }
  let result: DriftResult;
  try {
    const live = await fetchLiveMigrations(projectRef, accessToken, fetch, process.env.SUPABASE_MANAGEMENT_API_BASE || 'https://api.supabase.com');
    result = evaluateMigrationDrift(repoMigrations(), live, new Date(), graceHours);
  } catch (err) {
    console.error(JSON.stringify({ ok: false, reason: err instanceof Error ? err.message : 'Migration history request failed.' }));
    return 1;
  }
  console.log(JSON.stringify({ projectRef, ...result }));
  for (const f of result.overdue) console.log(`::error::${f} has been on main for more than ${graceHours}h but is not in the live database's history. Apply it (AI #1), or record it with "supabase migration repair --status applied" if its objects already exist.`);
  for (const n of result.liveOnly) console.log(`::error::The live database has migration "${n}", which is not in supabase/migrations.`);
  for (const f of result.pending) console.log(`::warning::${f} is waiting to be applied (inside the ${graceHours}h window after merge).`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runMigrationDriftCli().then(code => { process.exitCode = code; });
}
