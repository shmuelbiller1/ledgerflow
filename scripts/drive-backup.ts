/**
 * Encrypted, checksummed LedgerFlow database + Supabase Storage backup to Drive.
 *
 * The database is dumped from one exported REPEATABLE READ snapshot. Storage
 * metadata is read at that same snapshot, every object is downloaded separately,
 * and the object list/metadata is checked again after the downloads. No schema
 * exclusions are used for pg_dump: auth, storage, assistant, sandbox and future
 * application schemas are all included.
 *
 * Only the age PUBLIC recipient is needed here. The private identity is never
 * read by this program or stored in GitHub. Remote verification downloads and
 * hashes ciphertext; it does not claim to decrypt or restore a backup.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sendBackupFailureAlert } from './backup-alert';
import { SupabaseStorage, type StorageBucketRow, type StorageObjectRow } from './supabase-storage';
import {
  DAILY_RETENTION,
  DRIVE_BACKUP_FORMAT_VERSION,
  DRIVE_BACKUP_MODE,
  MONTHLY_RETENTION,
  monthlyBackupDue,
  monthlyCandidateMatches,
  REQUIRED_SCHEMAS,
  REQUIRED_TABLES,
  backupIdToMs,
  backupPeriod,
  completeName,
  computeReceipt,
  createBackupId,
  evaluateDriveListing,
  payloadName,
  type DriveCandidate,
  type DriveEvaluationResult,
  type DriveFileEntry,
  type DriveRoot,
  type PayloadKind,
} from './drive-backup-format';

import { backupErrorMessage, isDriveQuotaError, psqlArgs, resolveExecutable, runCommand, toolEnvironment } from './drive-backup-utils';
import { startSnapshot, type SnapshotSession } from './drive-backup-snapshot';
import { verifyDumpList, type CatalogObject } from './drive-backup-catalog';
import {
  canonicalDataFingerprint,
  compareStorageBuckets,
  compareStorageLists,
  hashFile,
  makeStorageArchive,
  safeStoragePath,
  storageObjectKey,
  storageObjectParts,
  storageSize,
  writeJson,
} from './drive-backup-storage';
import {
  encryptFile,
  listRemoteFiles,
  pruneRetention,
  rcloneEnvironment,
  remoteSha256,
  uploadCopy,
  type PreparedFile,
} from './drive-backup-drive';

export { backupErrorMessage, isDriveQuotaError, runCommand, toolEnvironment } from './drive-backup-utils';
export { verifyDumpList } from './drive-backup-catalog';
export type { CatalogObject } from './drive-backup-catalog';
export {
  assertSafeTarArchive,
  canonicalDataFingerprint,
  compareStorageBuckets,
  compareStorageLists,
  hashFile,
  regularFiles,
  safeStoragePath,
  storageBucketSettings,
  storageObjectParts,
  storageSize,
  verifyStorageArchive,
  writeJson,
} from './drive-backup-storage';
export { listRemoteFiles, rcloneEnvironment, remoteSha256 } from './drive-backup-drive';

export interface BackupReport {
  ok: true;
  mode: typeof DRIVE_BACKUP_MODE;
  pitrEnabled: false;
  backupId: string;
  createdAt: string;
  daily: string;
  monthly: string | null;
  databaseObjects: number;
  storageObjects: number;
  checksumVerified: true;
  restoreVerified: false;
  retention: {
    daily: { removed: number; remaining: number; warnings: string[] };
    monthly: { removed: number; remaining: number; warnings: string[] } | null;
  };
}

export interface CatalogInventory {
  schemas: string[];
  schemaObjects: CatalogObject[];
  extensions: CatalogObject[];
  tables: CatalogObject[];
  functions: CatalogObject[];
  triggers: CatalogObject[];
  policies: CatalogObject[];
  roles: CatalogObject[];
  acls: CatalogObject[];
  roleMemberships: CatalogObject[];
  workspaceTables: CatalogObject[];
  buckets: StorageBucketRow[];
  storageObjects: StorageObjectRow[];
}

function hasCommand(command: string): boolean {
  try {
    resolveExecutable(command);
    return true;
  } catch {
    return false;
  }
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function validateAgeRecipient(value: string): string {
  // age's X25519 public recipient is Bech32-encoded. age itself remains the
  // final checksum validator; this check rejects private-key-shaped input and
  // accidental whitespace before any subprocess is started.
  if (!/^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/.test(value)) {
    throw new Error('AGE_RECIPIENT must be one age1 public recipient, never a private identity.');
  }
  return value;
}

function loopbackHostname(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

/** Convert a PostgreSQL URL to libpq environment variables, keeping the URL out of argv. */
export function postgresEnvironment(databaseUrl: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('BACKUP_DATABASE_URL must be a valid PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('BACKUP_DATABASE_URL must use postgres:// or postgresql://.');
  if (!url.hostname || !url.pathname.slice(1)) throw new Error('BACKUP_DATABASE_URL must include a host and database name.');
  const local = loopbackHostname(url.hostname);
  const sslMode = url.searchParams.get('sslmode') || (local ? 'disable' : 'require');
  if (!local && !['require', 'verify-ca', 'verify-full'].includes(sslMode)) {
    throw new Error('A remote backup database URL must require TLS (sslmode=require, verify-ca, or verify-full).');
  }
  const hostname = url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  const env: NodeJS.ProcessEnv = toolEnvironment(base, {
    PGHOST: hostname,
    PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: sslMode,
    PGCONNECT_TIMEOUT: url.searchParams.get('connect_timeout') || '15',
  });
  for (const [parameter, variable] of [['sslrootcert', 'PGSSLROOTCERT'], ['sslcert', 'PGSSLCERT'], ['sslkey', 'PGSSLKEY']] as const) {
    const value = url.searchParams.get(parameter);
    if (value) env[variable] = value;
  }
  return env;
}

export async function queryJson(sql: string, env: NodeJS.ProcessEnv, snapshot?: string, toolDirectory?: string): Promise<unknown> {
  const transaction = snapshot
    ? `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET TRANSACTION SNAPSHOT ${sqlLiteral(snapshot)};\n`
    : '';
  const input = `${transaction}${sql}${snapshot ? ';\nCOMMIT;\n' : ''}`;
  const result = await runCommand('psql', [...psqlArgs()], { env, input, timeoutMs: 120_000, toolDirectory });
  // json_agg puts a line break between array items, so the value can span many lines. In quiet
  // mode psql prints only query output; the value starts at its first line that opens JSON.
  const lines = result.stdout.split('\n').map(line => line.trim()).filter(Boolean);
  const start = lines.findIndex(line => line.startsWith('[') || line.startsWith('{'));
  const json = start === -1 ? lines.at(-1) : lines.slice(start).join('');
  if (!json) throw new Error('psql returned no catalog data.');
  try {
    return JSON.parse(json);
  } catch {
    throw new Error('psql returned malformed catalog JSON; the backup was not accepted.');
  }
}

/** Create the custom archive from the exact exported snapshot. */
export async function createDatabaseDump(snapshot: string, dumpPath: string, env: NodeJS.ProcessEnv, toolDirectory?: string): Promise<void> {
  await runCommand('pg_dump', ['--format=custom', '--snapshot', snapshot, '--file', dumpPath], {
    env,
    timeoutMs: 6 * 60 * 60 * 1000,
    toolDirectory,
  });
}

/** Extract plain SQL with pg_restore; plain output is its default, not a --format option. */
export async function writeDatabaseDataSql(dumpPath: string, dataSqlPath: string, env: NodeJS.ProcessEnv, toolDirectory?: string): Promise<void> {
  await runCommand('pg_restore', ['--data-only', '--no-owner', '--no-privileges', '--file', dataSqlPath, dumpPath], {
    env,
    timeoutMs: 6 * 60 * 60 * 1000,
    toolDirectory,
  });
}

/** Add the same extension-membership lookup used by pg_dump's dump decisions. */
function extensionMembershipSql(
  className: 'pg_namespace' | 'pg_class' | 'pg_proc' | 'pg_trigger' | 'pg_policy',
  oidExpression: string,
  alias = 'ext',
): string {
  return `left join lateral (
    select e.oid::text as extension_oid, e.extname as extension_name,
           (e.oid > 16383) as extension_dump,
           coalesce(${oidExpression} = any(e.extconfig), false) as extension_config
    from pg_depend d
    join pg_extension e on e.oid = d.refobjid
    where d.classid = 'pg_catalog.${className}'::regclass
      and d.objid = ${oidExpression}
      and d.refclassid = 'pg_catalog.pg_extension'::regclass
      and d.deptype = 'e'
    limit 1
  ) ${alias} on true`;
}

export async function catalogInventory(env: NodeJS.ProcessEnv, snapshot?: string): Promise<CatalogInventory> {
  const schemaObjects = await queryJson(`select coalesce(json_agg(to_jsonb(s) order by s.schema_name), '[]'::json) from (
    select n.oid::text as oid, n.nspname as schema_name, n.nspname as name,
           n.nspowner::text as owner_oid, pg_get_userbyid(n.nspowner) as owner,
           (ext.extension_oid is not null) as extension_member,
           ext.extension_oid, ext.extension_name, ext.extension_dump,
           coalesce(ext.extension_config, false) as extension_config
    from pg_namespace n
    ${extensionMembershipSql('pg_namespace', 'n.oid')}
    where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
  ) s`, env, snapshot) as CatalogObject[];
  const schemas = schemaObjects.map(item => {
    const name = String(item.schema_name || item.name || '');
    if (!name) throw new Error('Catalog schema is missing its name; backup refused.');
    return name;
  });
  const tables = await queryJson(`select coalesce(json_agg(to_jsonb(t) order by t.schema_name, t.table_name, t.oid), '[]'::json) from (
    select c.oid::text as oid, n.nspname as schema_name, c.relname as table_name, c.relname as name,
           c.relkind::text as kind, c.relispartition as partitioned, c.relpersistence::text as persistence,
           c.relrowsecurity, c.relforcerowsecurity, c.relispopulated as populated,
           pg_get_userbyid(c.relowner) as owner, (c.oid > 16383) as user_oid,
           (ext.extension_oid is not null) as extension_member,
           ext.extension_oid, ext.extension_name, ext.extension_dump,
           coalesce(ext.extension_config, false) as extension_config
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    ${extensionMembershipSql('pg_class', 'c.oid')}
    where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
      and c.relkind in ('r','p','v','m','f','S')
  ) t`, env, snapshot) as CatalogObject[];
  const extensions = await queryJson(`select coalesce(json_agg(to_jsonb(e) order by e.oid), '[]'::json) from (
    select x.oid::text as oid, x.extname as name, x.extversion as version,
           n.nspname as schema_name, pg_get_userbyid(x.extowner) as owner,
           (x.oid > 16383) as extension_dump,
           (select coalesce(json_agg(cfg.oid::text order by cfg.oid), '[]'::json)
              from unnest(x.extconfig) as cfg(oid)) as config_oids
    from pg_extension x join pg_namespace n on n.oid = x.extnamespace
  ) e`, env, snapshot) as CatalogObject[];
  const functions = await queryJson(`select coalesce(json_agg(to_jsonb(f) order by f.schema_name, f.name, f.arguments, f.oid), '[]'::json) from (
    select p.oid::text as oid, n.nspname as schema_name, p.proname as name,
           pg_get_function_identity_arguments(p.oid) as arguments,
           (select coalesce(string_agg(pg_catalog.format_type(arg.arg_type, null), ', ' order by arg.arg_position), '')
              from unnest(p.proargtypes::pg_catalog.oid[]) with ordinality as arg(arg_type, arg_position)) as toc_arguments,
           p.prokind::text as kind, pg_get_userbyid(p.proowner) as owner,
           (ext.extension_oid is not null) as extension_member,
           ext.extension_oid, ext.extension_name, ext.extension_dump,
           coalesce(ext.extension_config, false) as extension_config
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    ${extensionMembershipSql('pg_proc', 'p.oid')}
    where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
      and (p.prokind = 'a' or not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass
          and d.objid = p.oid and d.deptype = 'i'
      ))
  ) f`, env, snapshot) as CatalogObject[];
  const triggers = await queryJson(`select coalesce(json_agg(to_jsonb(t) order by t.schema_name, t.table_name, t.name, t.oid), '[]'::json) from (
    select tr.oid::text as oid, n.nspname as schema_name, c.relname as table_name, tr.tgname as name,
           tr.tgenabled::text as enabled, tr.tgparentid::text as parent_oid,
           pg_get_userbyid(c.relowner) as owner,
           (ext.extension_oid is not null) as extension_member,
           ext.extension_oid, ext.extension_name, ext.extension_dump,
           coalesce(ext.extension_config, false) as extension_config
    from pg_trigger tr join pg_class c on c.oid = tr.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    ${extensionMembershipSql('pg_trigger', 'tr.oid')}
    left join pg_trigger parent on parent.oid = tr.tgparentid
    where ((not tr.tgisinternal and tr.tgparentid = 0) or tr.tgenabled <> parent.tgenabled)
      and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
  ) t`, env, snapshot) as CatalogObject[];
  const policies = await queryJson(`select coalesce(json_agg(to_jsonb(p) order by p.schema_name, p.table_name, p.name, p.oid), '[]'::json) from (
    select pol.oid::text as oid, n.nspname as schema_name, c.relname as table_name, pol.polname as name,
           pol.polpermissive::text as permissive, pol.polcmd::text as cmd,
           (select coalesce(json_agg(r.rolname order by r.rolname), '[]'::json)
              from pg_roles r where r.oid = any(pol.polroles)) as roles,
           pg_get_expr(pol.polqual, pol.polrelid) as qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) as with_check,
           (ext.extension_oid is not null) as extension_member,
           ext.extension_oid, ext.extension_name, ext.extension_dump,
           coalesce(ext.extension_config, false) as extension_config
    from pg_policy pol join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    ${extensionMembershipSql('pg_policy', 'pol.oid')}
    where c.relkind in ('r', 'p')
      and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
  ) p`, env, snapshot) as CatalogObject[];
  const roles = await queryJson(`select coalesce(json_agg(to_jsonb(r) order by r.name), '[]'::json) from (
    select rolname as name, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolbypassrls
    from pg_roles
  ) r`, env, snapshot) as CatalogObject[];
  const acls = await queryJson(`select coalesce(json_agg(to_jsonb(a) order by a.schema_name, a.table_name, a.grantee, a.privilege_type), '[]'::json) from (
    select n.nspname as schema_name, c.relname as table_name,
           coalesce(grantee.rolname, 'PUBLIC') as grantee, a.privilege_type, a.is_grantable
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    left join pg_roles grantee on grantee.oid = a.grantee
    where c.relkind in ('r','p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and a.grantee <> c.relowner
  ) a`, env, snapshot) as CatalogObject[];
  const roleMemberships = await queryJson(`select coalesce(json_agg(to_jsonb(m) order by m.role_name, m.member_name), '[]'::json) from (
    select role.rolname as role_name, member.rolname as member_name, am.admin_option
    from pg_auth_members am
    join pg_roles role on role.oid = am.roleid
    join pg_roles member on member.oid = am.member
    where role.rolname !~ '^pg_' and member.rolname !~ '^pg_'
  ) m`, env, snapshot) as CatalogObject[];
  const workspaceTables = await queryJson(`select coalesce(json_agg(to_jsonb(w) order by w.schema_name, w.table_name), '[]'::json) from (
    select n.nspname as schema_name, c.relname as table_name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid
    where c.relkind in ('r','p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and a.attname = 'workspace_id' and a.attnum > 0 and not a.attisdropped
  ) w`, env, snapshot) as CatalogObject[];
  const buckets = await queryJson('select coalesce(json_agg(to_jsonb(b) order by b.id), \'[]\'::json) from storage.buckets b', env, snapshot) as StorageBucketRow[];
  const storageObjects = await queryJson('select coalesce(json_agg(to_jsonb(o) order by o.bucket_id, o.name), \'[]\'::json) from storage.objects o', env, snapshot) as StorageObjectRow[];
  return { schemas, schemaObjects, extensions, tables, functions, triggers, policies, roles, acls, roleMemberships, workspaceTables, buckets, storageObjects };
}

function objectKey(schema: string, table: string): string {
  return `${schema}.${table}`;
}

export function quoteIdentifier(value: string): string {
  if (!value || value.includes('\0')) throw new Error('Invalid PostgreSQL identifier.');
  return `"${value.replaceAll('"', '""')}"`;
}

function catalogTableName(table: CatalogObject): { schema: string; table: string } {
  const schema = String(table.schema || table.schema_name || '');
  const name = String(table.table || table.table_name || table.name || '');
  if (!schema || !name) throw new Error('Catalog entry is missing its schema or table name.');
  return { schema, table: name };
}

export interface DatabaseEvidence {
  recordCounts: Record<string, string>;
  financial: { accountTotals: unknown[]; workspaceTotals: unknown[] };
  workspaceCounts: Record<string, unknown[]>;
}

/** Query evidence at the same exported snapshot used by pg_dump. */
export async function captureDatabaseEvidence(inventory: CatalogInventory, env: NodeJS.ProcessEnv, snapshot?: string): Promise<DatabaseEvidence> {
  const recordCounts: Record<string, string> = {};
  for (const key of REQUIRED_TABLES) {
    const [schema, table] = key.split('.');
    const rows = await queryJson(`select json_build_array(json_build_object('count', count(*)::text)) from ${quoteIdentifier(schema)}.${quoteIdentifier(table)}`, env, snapshot) as Array<{ count: string }>;
    if (!rows[0]) throw new Error(`Could not count required table ${key}.`);
    recordCounts[key] = rows[0].count;
  }
  const financial = {
    accountTotals: await queryJson(`select coalesce(json_agg(to_jsonb(t) order by t.workspace_id, t.account_id), '[]'::json) from (
      select workspace_id, account_id, sum(base_amount_cents)::text as total
      from public.transaction_lines group by workspace_id, account_id
    ) t`, env, snapshot) as unknown[],
    workspaceTotals: await queryJson(`select coalesce(json_agg(to_jsonb(t) order by t.workspace_id), '[]'::json) from (
      select workspace_id, sum(base_amount_cents)::text as total
      from public.transaction_lines group by workspace_id
    ) t`, env, snapshot) as unknown[],
  };
  const workspaceCounts: Record<string, unknown[]> = {};
  for (const table of inventory.workspaceTables) {
    const { schema, table: name } = catalogTableName(table);
    const key = objectKey(schema, name);
    workspaceCounts[key] = await queryJson(`select coalesce(json_agg(json_build_object('workspace_id', workspace_id, 'count', count) order by workspace_id), '[]'::json) from (
      select workspace_id, count(*)::text as count from ${quoteIdentifier(schema)}.${quoteIdentifier(name)} group by workspace_id
    ) counts`, env, snapshot) as unknown[];
  }
  return { recordCounts, financial, workspaceCounts };
}

export async function validateBackupRole(env: NodeJS.ProcessEnv, allowTestSuperuser: boolean): Promise<void> {
  // The override exists only for an explicitly loopback test fixture. It can
  // never be enabled by the protected production workflow.
  const testOverride = allowTestSuperuser && env.NODE_ENV === 'test' && loopbackHostname(env.PGHOST || '');
  if (testOverride) return;
  const role = await queryJson(`select coalesce(json_agg(to_jsonb(r)), '[]'::json) from (select rolname as name, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
    from pg_roles where rolname = current_user) r`, env) as Array<Record<string, unknown>>;
  const current = role[0];
  if (!current || current.rolsuper === true || current.rolcreatedb === true || current.rolcreaterole === true || current.rolbypassrls !== true) {
    throw new Error('Backup login must be a non-superuser with BYPASSRLS and no CREATEDB/CREATEROLE; run scripts/setup-backup-role.sql first.');
  }
  const membership = await queryJson("select json_agg(json_build_object('allowed', pg_has_role(current_user, 'pg_read_all_data', 'member')))", env) as Array<{ allowed: boolean }>;
  if (membership[0]?.allowed !== true) throw new Error('Backup login lacks pg_read_all_data; run scripts/setup-backup-role.sql first.');
  const writeMembership = await queryJson("select json_agg(json_build_object('allowed', pg_has_role(current_user, 'pg_write_all_data', 'member')))", env) as Array<{ allowed: boolean }>;
  if (writeMembership[0]?.allowed === true) throw new Error('Backup login must not have pg_write_all_data; refusing a writable backup role.');
  const writes = await queryJson(`select coalesce(json_agg(format('%I.%I', n.nspname, c.relname)), '[]'::json)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p','v','m','f','S') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and ((c.relkind in ('r','p','v','m','f') and (has_table_privilege(current_user, c.oid, 'INSERT') or has_table_privilege(current_user, c.oid, 'UPDATE')
        or has_table_privilege(current_user, c.oid, 'DELETE') or has_table_privilege(current_user, c.oid, 'TRUNCATE')))
        or (c.relkind = 'S' and (has_sequence_privilege(current_user, c.oid, 'USAGE') or has_sequence_privilege(current_user, c.oid, 'UPDATE'))))`, env) as string[];
  if (writes.length) throw new Error(`Backup login has write privilege on ${writes.length} table/sequence(s); refusing a non-least-privilege backup.`);
  const createPrivileges = await queryJson(`select coalesce(json_agg(object_name), '[]'::json) from (
    select format('schema %I', n.nspname) as object_name
    from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and has_schema_privilege(current_user, n.oid, 'CREATE')
    union all
    select format('database %I', current_database()) where has_database_privilege(current_user, current_database(), 'CREATE')
  ) objects`, env) as string[];
  if (createPrivileges.length) throw new Error(`Backup login can create objects in ${createPrivileges.length} location(s); refusing a non-least-privilege backup.`);
}

function backupNow(env: NodeJS.ProcessEnv): Date {
  if (env.BACKUP_NOW && env.BACKUP_DATE) throw new Error('Set only one of BACKUP_NOW and BACKUP_DATE.');
  if (env.BACKUP_NOW) {
    const value = new Date(env.BACKUP_NOW);
    if (!Number.isFinite(value.getTime())) throw new Error('BACKUP_NOW must be an ISO timestamp.');
    return value;
  }
  if (env.BACKUP_DATE) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(env.BACKUP_DATE)) throw new Error('BACKUP_DATE must be YYYY-MM-DD.');
    const value = new Date(`${env.BACKUP_DATE}T12:00:00.000Z`);
    if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== env.BACKUP_DATE) {
      throw new Error('BACKUP_DATE must be a real UTC calendar date.');
    }
    return value;
  }
  return new Date();
}

export async function runDriveBackup(options: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}): Promise<BackupReport> {
  const env = options.env || process.env;
  const required = ['BACKUP_DATABASE_URL', 'AGE_RECIPIENT', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  for (const key of required) if (!env[key]) throw new Error(`${key} is not set; see docs/runbooks/drive-backup.md.`);
  validateAgeRecipient(String(env.AGE_RECIPIENT));
  for (const tool of ['psql', 'pg_dump', 'pg_restore', 'age', 'rclone', 'tar', 'sort']) {
    if (!hasCommand(tool)) throw new Error(`${tool} is not installed.`);
  }
  const work = await mkdtemp(join(tmpdir(), 'ledgerflow-drive-backup-'));
  let snapshot: SnapshotSession | undefined;
  let backupId: string | null = null;
  try {
    const configPath = join(work, 'rclone.conf');
    const rclone = await rcloneEnvironment(env, configPath);
    const commandEnv = rclone.env;
    const dbEnv = postgresEnvironment(env.BACKUP_DATABASE_URL!, env);
    const now = backupNow(env);
    const id = createBackupId(now, env.BACKUP_RANDOM || randomBytes(6).toString('hex'));
    backupId = id;
    const createdMs = backupIdToMs(id)!;
    const createdAt = new Date(createdMs).toISOString();
    const dailyPeriod = backupPeriod(id);
    const monthlyPeriod = backupPeriod(id, true);
    const monthlySetting = env.BACKUP_MONTHLY ?? 'auto';
    if (!['auto', 'always', 'never'].includes(monthlySetting)) {
      throw new Error('BACKUP_MONTHLY must be auto, always, or never.');
    }
    const monthly = monthlySetting === 'always' || (monthlySetting === 'auto' && now.getUTCDate() === 1);

    snapshot = await startSnapshot(dbEnv);
    await validateBackupRole(dbEnv, env.BACKUP_ALLOW_SUPERUSER_FOR_TEST === 'true');
    const inventory = await catalogInventory(dbEnv, snapshot.id);
    const missingSchemas = REQUIRED_SCHEMAS.filter(schema => !inventory.schemas.includes(schema));
    if (missingSchemas.length) throw new Error(`Missing required schema(s): ${missingSchemas.join(', ')}; backup refused.`);
    const tableKeys = new Set(inventory.tables.map(table => objectKey(String(table.schema || table.schema_name), String(table.table || table.table_name))));
    const missingTables = REQUIRED_TABLES.filter(table => !tableKeys.has(table));
    if (missingTables.length) throw new Error(`Missing required table(s): ${missingTables.join(', ')}; backup refused.`);
    const databaseEvidence = await captureDatabaseEvidence(inventory, dbEnv, snapshot.id);

    const dumpPath = join(work, 'database.dump');
    // Keep ownership and ACL statements in the archive. The disposable restore
    // recreates the catalog roles before pg_restore; no production role is changed.
    await createDatabaseDump(snapshot.id, dumpPath, dbEnv);
    const dumpList = await runCommand('pg_restore', ['--list', dumpPath], { env: dbEnv, timeoutMs: 120_000 });
    verifyDumpList(dumpList.stdout, inventory);
    const dumpHash = await hashFile(dumpPath);
    const dumpListPath = join(work, 'database-list.txt');
    await writeFile(dumpListPath, dumpList.stdout, { mode: 0o600, flag: 'wx' });
    const dumpListHash = await hashFile(dumpListPath);
    const dataSqlPath = join(work, 'database-data.sql');
    await writeDatabaseDataSql(dumpPath, dataSqlPath, dbEnv);
    const dataFingerprint = await canonicalDataFingerprint(dataSqlPath, work, dbEnv);
    // The exported snapshot is needed only for PostgreSQL catalog/data capture.
    // Close it before the potentially long Storage and Drive transfers.
    await snapshot.close();
    snapshot = undefined;

    const storage = new SupabaseStorage(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, options.fetchImpl);
    const apiBuckets = await storage.listBuckets();
    compareStorageBuckets(inventory.buckets, apiBuckets);
    const listApiObjects = async (buckets: StorageBucketRow[]): Promise<StorageObjectRow[]> => {
      const objects: StorageObjectRow[] = [];
      for (const bucket of buckets) objects.push(...await storage.listObjects(String(bucket.id || bucket.name)));
      return objects;
    };
    const apiObjects = await listApiObjects(apiBuckets);
    compareStorageLists(inventory.storageObjects, apiObjects);

    const storageRoot = join(work, 'storage');
    await mkdir(storageRoot, { recursive: true, mode: 0o700 });
    const restoredObjects: Array<StorageObjectRow & { sha256: string; bytes: number }> = [];
    for (const bucket of inventory.buckets) {
      const bucketId = String(bucket.id || bucket.name || '');
      // Validate even empty bucket ids before using one in a filesystem path.
      const marker = safeStoragePath(storageRoot, bucketId, '__bucket__');
      await mkdir(dirname(marker), { recursive: true, mode: 0o700 });
    }
    for (const object of inventory.storageObjects) {
      const { bucket, path } = storageObjectParts(object);
      const destination = safeStoragePath(storageRoot, bucket, path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const downloaded = await storage.download(bucket, path, destination);
      const expectedSize = storageSize(object);
      if (expectedSize !== null && downloaded.bytes !== expectedSize) throw new Error(`Downloaded Storage object size differs from metadata for ${bucket}/${path}.`);
      restoredObjects.push({ ...object, bucket_id: bucket, name: path, ...downloaded });
    }
    // Re-list after the first read, then hash every object a second time. This
    // catches same-size replacements as well as additions, deletions and metadata
    // changes; no second full copy is retained on disk.
    const apiObjectsAfter: StorageObjectRow[] = await listApiObjects(apiBuckets);
    compareStorageLists(apiObjects, apiObjectsAfter);
    compareStorageLists(inventory.storageObjects, apiObjectsAfter);
    const firstHashes = new Map(restoredObjects.map(object => [storageObjectKey(String(object.bucket_id), String(object.name)), object]));
    for (const object of inventory.storageObjects) {
      const { bucket, path } = storageObjectParts(object);
      const first = firstHashes.get(storageObjectKey(bucket, path));
      if (!first) throw new Error(`Missing first Storage hash for ${bucket}/${path}.`);
      const second = await storage.hashDownload(bucket, path);
      if (second.sha256 !== first.sha256 || second.bytes !== first.bytes) {
        throw new Error(`Storage object content changed during backup for ${bucket}/${path}; partial backup refused.`);
      }
    }
    const apiObjectsAfterSecond = await listApiObjects(apiBuckets);
    compareStorageLists(inventory.storageObjects, apiObjectsAfterSecond);
    compareStorageLists(apiObjectsAfter, apiObjectsAfterSecond);
    const apiBucketsAfter = await storage.listBuckets();
    compareStorageBuckets(inventory.buckets, apiBucketsAfter);
    compareStorageBuckets(apiBuckets, apiBucketsAfter);
    const storageArchive = join(work, 'storage.tar');
    await makeStorageArchive(storageRoot, storageArchive, inventory.buckets, restoredObjects);
    const storageHash = await hashFile(storageArchive);

    const manifest = {
      formatVersion: DRIVE_BACKUP_FORMAT_VERSION,
      mode: DRIVE_BACKUP_MODE,
      backupId: id,
      createdAt,
      completedAt: new Date().toISOString(),
      pitr: { enabled: false, reason: 'Supabase Free plan has no PITR; this is an external logical backup.' },
      database: {
        file: 'database.dump',
        sha256: dumpHash.sha256,
        bytes: dumpHash.bytes,
        dataSha256: dataFingerprint.sha256,
        dataBytes: dataFingerprint.bytes,
        dataFingerprint: 'ordered non-COPY data statements plus table-associated sorted COPY rows and sequence values',
        snapshot: { isolation: 'REPEATABLE READ', readOnly: true, exported: true },
        schemas: inventory.schemas,
        schemaObjects: inventory.schemaObjects,
        extensions: inventory.extensions,
        tables: inventory.tables,
        functions: inventory.functions,
        triggers: inventory.triggers,
        policies: inventory.policies,
        roles: inventory.roles,
        requiredSchemas: REQUIRED_SCHEMAS,
        requiredTables: REQUIRED_TABLES,
        recordCounts: databaseEvidence.recordCounts,
        financial: databaseEvidence.financial,
        workspaceCounts: databaseEvidence.workspaceCounts,
        acls: inventory.acls,
        roleMemberships: inventory.roleMemberships,
        workspaceTables: inventory.workspaceTables,
        dumpListSha256: dumpListHash.sha256,
        archiveReadable: true,
        catalogTocObjectsMatch: true,
        catalogCoverage: 'same-snapshot schema/relation/routine/trigger/policy/RLS and extension TOC entries with catalog OIDs; configuration data where applicable; not a complete catalog equivalence proof',
      },
      storage: {
        file: 'storage.tar',
        sha256: storageHash.sha256,
        bytes: storageHash.bytes,
        buckets: inventory.buckets,
        objects: restoredObjects.map(object => ({
          bucket: object.bucket_id,
          path: object.name,
          sha256: object.sha256,
          bytes: object.bytes,
          metadata: object.metadata || null,
          updatedAt: object.updated_at || object.updatedAt || null,
        })),
        objectCount: restoredObjects.length,
        actualFilesDownloaded: true,
        metadataMatchesApi: true,
        stableAfterDownload: true,
        archiveChecksumsVerified: true,
      },
      verification: {
        databaseDumpReadable: true,
        databaseCatalogTocObjectsPresent: true,
        storageFilesChecksumVerified: true,
        storageMetadataAndApiAgree: true,
        allPayloadsRequireAgeEncryption: true,
      },
    };
    const manifestPath = join(work, 'manifest.json');
    await writeJson(manifestPath, manifest);
    const manifestPlainHash = await hashFile(manifestPath);

    const prepared: PreparedFile[] = [];
    for (const [kind, plainPath, plainHash] of [
      ['database', dumpPath, dumpHash],
      ['storage', storageArchive, storageHash],
      ['manifest', manifestPath, manifestPlainHash],
    ] as Array<[PayloadKind, string, { sha256: string; bytes: number }]>) {
      const encryptedPath = join(work, `${kind}.age`);
      await encryptFile(env.AGE_RECIPIENT!, plainPath, encryptedPath, commandEnv);
      const encryptedHash = await hashFile(encryptedPath);
      prepared.push({
        kind,
        plainPath,
        encryptedPath,
        name: payloadName(kind, id, encryptedHash.sha256),
        plainSha256: plainHash.sha256,
        encryptedSha256: encryptedHash.sha256,
        bytes: encryptedHash.bytes,
      });
    }
    const receipt = computeReceipt(id, {
      database: prepared.find(file => file.kind === 'database')!.encryptedSha256,
      storage: prepared.find(file => file.kind === 'storage')!.encryptedSha256,
      manifest: prepared.find(file => file.kind === 'manifest')!.encryptedSha256,
    });
    const completePlainPath = join(work, 'complete.json');
    await writeJson(completePlainPath, {
      formatVersion: DRIVE_BACKUP_FORMAT_VERSION,
      mode: DRIVE_BACKUP_MODE,
      backupId: id,
      createdAt,
      status: 'encrypted-payload-checks-passed',
      receipt,
      databaseSha256: dumpHash.sha256,
      storageSha256: storageHash.sha256,
      manifestSha256: manifestPlainHash.sha256,
      pitrEnabled: false,
      restoreVerified: false,
    });
    const completeEncryptedPath = join(work, 'complete.age');
    await encryptFile(env.AGE_RECIPIENT!, completePlainPath, completeEncryptedPath, commandEnv);
    const completeHash = await hashFile(completeEncryptedPath);
    prepared.push({
      kind: 'complete',
      plainPath: completePlainPath,
      encryptedPath: completeEncryptedPath,
      name: completeName(id, receipt, completeHash.sha256),
      plainSha256: completeHash.sha256,
      encryptedSha256: completeHash.sha256,
      bytes: completeHash.bytes,
    });

    await uploadCopy(`${rclone.remote}/daily`, dailyPeriod, id, prepared, createdMs, commandEnv);
    // Daily periods are full UTC dates; monthly periods are YYYY-MM. Both
    // copies are verified before either retention pass can delete anything.
    if (monthly) await uploadCopy(`${rclone.remote}/monthly`, monthlyPeriod, id, prepared, createdMs, commandEnv);
    const dailyRetention = await pruneRetention(rclone.remote, false, id, commandEnv);
    const monthlyRetention = monthly ? await pruneRetention(rclone.remote, true, id, commandEnv) : null;
    const report: BackupReport = {
      ok: true,
      mode: DRIVE_BACKUP_MODE,
      pitrEnabled: false,
      backupId: id,
      createdAt,
      daily: `daily/${dailyPeriod}/${id}`,
      monthly: monthly ? `monthly/${monthlyPeriod}/${id}` : null,
      databaseObjects: inventory.tables.length,
      storageObjects: restoredObjects.length,
      checksumVerified: true,
      restoreVerified: false,
      retention: {
        daily: dailyRetention,
        monthly: monthlyRetention,
      },
    };
    return report;
  } catch (error) {
    if (backupId && error instanceof Error) (error as Error & { backupId?: string }).backupId = backupId;
    throw error;
  } finally {
    if (snapshot) await snapshot.close();
    await rm(work, { recursive: true, force: true });
  }
}

async function verifyDriveRoot(
  remoteRoot: string,
  monthly: boolean,
  env: NodeJS.ProcessEnv,
  options: { nowMs?: number; maxAgeHours?: number },
): Promise<DriveEvaluationResult> {
  const rootName: DriveRoot = monthly ? 'monthly' : 'daily';
  const names = (await listRemoteFiles(remoteRoot, env, monthly)).map(name => name.replace(/^(?:\.\/)+/, ''));
  const entries: DriveFileEntry[] = names.map(path => ({ path }));
  const evaluationOptions = { nowMs: options.nowMs, maxAgeHours: options.maxAgeHours, requireFreshness: !monthly, requireChecksums: false, root: rootName };
  let result = evaluateDriveListing(entries, evaluationOptions);
  if (!result.ok || !result.candidate) return result;
  const candidate: DriveCandidate = result.candidate;
  for (const file of candidate.files) {
    const entry = entries.find(item => item.path === file.path);
    if (!entry) return evaluateDriveListing(entries, evaluationOptions);
    entry.sha256 = await remoteSha256(`${remoteRoot}/${file.path}`, env);
  }
  result = evaluateDriveListing(entries, { ...evaluationOptions, requireChecksums: true });
  const limit = monthly ? MONTHLY_RETENTION : DAILY_RETENTION;
  if (result.ok && result.completedBackupCount > limit) {
    return { ...result, ok: false, reason: `${monthly ? 'Monthly' : 'Daily'} retention exceeds ${limit} complete backups; refusing to report success.` };
  }
  return result;
}

/** Verify fresh daily ciphertext and the newest monthly ciphertext, never PITR. */
export async function verifyDriveBackups(options: {
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
  maxAgeHours?: number;
} = {}): Promise<DriveEvaluationResult> {
  const env = options.env || process.env;
  const work = await mkdtemp(join(tmpdir(), 'ledgerflow-drive-verify-'));
  try {
    const configPath = join(work, 'rclone.conf');
    const rclone = await rcloneEnvironment(env, configPath);
    const nowMs = options.nowMs ?? Date.now();
    const daily = await verifyDriveRoot(`${rclone.remote}/daily`, false, rclone.env, { nowMs, maxAgeHours: options.maxAgeHours });
    if (!daily.ok) return { ...daily, monthlyBackupId: null, monthlyChecksumVerified: false };
    const monthly = await verifyDriveRoot(`${rclone.remote}/monthly`, true, rclone.env, { nowMs, maxAgeHours: options.maxAgeHours });
    const monthlyMissing = monthly.completedBackupCount === 0 && /No Google Drive backup folders/.test(monthly.reason);
    const monthlyExpected = monthlyBackupDue(nowMs, daily.candidate);
    const currentMonthly = monthlyCandidateMatches(monthly.candidate, nowMs);
    if (monthlyMissing && !monthlyExpected) {
      return {
        ...daily,
        monthlyBackupId: null,
        monthlyChecksumVerified: false,
        reason: `${daily.reason} No monthly backup is due yet.`,
      };
    }
    if (monthlyExpected && !currentMonthly) {
      return {
        ...daily,
        ok: false,
        checksumVerified: false,
        monthlyBackupId: monthly.backupId,
        monthlyChecksumVerified: false,
        reason: 'A monthly Drive backup is due for the current UTC month but no complete matching monthly folder was found. Supabase PITR is not enabled.',
        issues: [...daily.issues, ...monthly.issues],
      };
    }
    if (!monthly.ok) {
      return {
        ...daily,
        ok: false,
        checksumVerified: false,
        monthlyBackupId: monthly.backupId,
        monthlyChecksumVerified: false,
        reason: `Monthly Drive verification failed: ${monthly.reason}`,
        issues: [...daily.issues, ...monthly.issues],
      };
    }
    return {
      ...daily,
      monthlyBackupId: monthly.backupId,
      monthlyChecksumVerified: monthly.checksumVerified,
      reason: `${daily.reason} Newest monthly copy ${monthly.backupId || ''} also passed remote SHA-256 verification.`,
      issues: [...daily.issues, ...monthly.issues],
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function runDriveBackupCli(): Promise<number> {
  const env = process.env;
  try {
    const report = await runDriveBackup({ env });
    console.log(JSON.stringify(report));
    return 0;
  } catch (error) {
    const reason = backupErrorMessage(error, env);
    const backupId = (error as { backupId?: string } | null)?.backupId || null;
    const result = {
      ok: false,
      backupId,
      mode: DRIVE_BACKUP_MODE,
      pitrEnabled: false,
      walgEnabled: false,
      restoreVerified: false,
      checksumVerified: false,
      reason,
      driveQuotaPossible: isDriveQuotaError(error),
    };
    console.error(JSON.stringify(result));
    if (env.BACKUP_ALERT_WEBHOOK_URL) {
      try {
        await sendBackupFailureAlert(env.BACKUP_ALERT_WEBHOOK_URL, env.SUPABASE_PROJECT_REF || '', result);
      } catch (alertError) {
        console.error(`Backup alert delivery failed: ${backupErrorMessage(alertError, env)}`);
      }
    }
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void runDriveBackupCli().then(code => { process.exitCode = code; });
}
