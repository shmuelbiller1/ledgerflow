/**
 * Owner-local restore drill for an encrypted LedgerFlow Drive backup.
 *
 * This command never accepts a production target. It creates a random database
 * on a loopback PostgreSQL server, restores there with triggers disabled for
 * that one session, verifies the data/catalog/Storage copies, and drops only
 * that database and the Storage buckets created by the drill. The age private
 * identity is read by age from a owner-only file; it is never printed or put in
 * GitHub Actions.
 */
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertSafeTarArchive,
  backupErrorMessage,
  canonicalDataFingerprint,
  catalogInventory,
  captureDatabaseEvidence,
  hashFile,
  listRemoteFiles,
  postgresEnvironment,
  queryJson,
  rcloneEnvironment,
  runCommand,
  safeStoragePath,
  storageBucketSettings,
  toolEnvironment,
  verifyStorageArchive,
  type CatalogInventory,
  type CatalogObject,
} from './drive-backup';
import {
  DRIVE_BACKUP_FORMAT_VERSION,
  DRIVE_BACKUP_MODE,
  backupIdToMs,
  backupPeriod,
  canonicalJson,
  evaluateDriveListing,
  isValidBackupId,
  type DriveCandidate,
  type DriveFileEntry,
  type PayloadKind,
} from './drive-backup-format';
import { SupabaseStorage, type StorageBucketRow, type StorageObjectRow } from './supabase-storage';

const RESTORE_CONFIRMATION = 'ledgerflow-restore-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const PSQL_ARGS = ['--no-psqlrc', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'];

interface StoredObject extends StorageObjectRow {
  bucket: string;
  path: string;
  sha256: string;
  bytes: number;
}

interface BackupManifest {
  formatVersion: typeof DRIVE_BACKUP_FORMAT_VERSION;
  mode: typeof DRIVE_BACKUP_MODE;
  backupId: string;
  createdAt: string;
  pitr: { enabled: false };
  database: {
    sha256: string;
    dataSha256: string;
    recordCounts: Record<string, string>;
    financial: { accountTotals: unknown[]; workspaceTotals: unknown[] };
    workspaceCounts: Record<string, unknown[]>;
    schemas: string[];
    tables: CatalogObject[];
    functions: CatalogObject[];
    triggers: CatalogObject[];
    policies: CatalogObject[];
    roles: CatalogObject[];
    acls: CatalogObject[];
    roleMemberships: CatalogObject[];
    workspaceTables: CatalogObject[];
  };
  storage: {
    sha256: string;
    buckets: StorageBucketRow[];
    objects: StoredObject[];
  };
}

interface CompleteReceipt {
  backupId: string;
  createdAt: string;
  receipt: string;
  databaseSha256: string;
  storageSha256: string;
  manifestSha256: string;
  pitrEnabled: false;
}

export interface RestoreReport {
  ok: true;
  mode: 'google-drive-restore';
  pitrEnabled: false;
  restoreVerified: true;
  backupId: string;
  databaseDataSha256: string;
  users: string;
  auditRecords: string;
  attachments: string;
  financialTotalsVerified: true;
  financialTotalsBalanced: true;
  workspaceIsolationVerified: true;
  /** Only captured table ACLs and relevant memberships are checked. */
  permissionsVerified: false;
  scopedPermissionsVerified: true;
  storageObjectsVerified: number;
  targetDatabaseDropped: true;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label} in backup manifest.`);
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label} in backup manifest.`);
  return value;
}

function hash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HEX64.test(value)) throw new Error(`Invalid ${label} checksum in backup manifest.`);
  return value;
}

function sqlLiteral(value: string): string {
  if (value.includes('\0')) throw new Error('Invalid SQL text value.');
  return `'${value.replaceAll("'", "''")}'`;
}

function parseManifest(value: unknown, backupId: string): BackupManifest {
  const root = record(value, 'manifest');
  if (root.formatVersion !== DRIVE_BACKUP_FORMAT_VERSION || root.mode !== DRIVE_BACKUP_MODE || root.backupId !== backupId) {
    throw new Error('Backup manifest format, mode, or id does not match the requested restore.');
  }
  const createdMs = backupIdToMs(backupId);
  if (createdMs === null || root.createdAt !== new Date(createdMs).toISOString()) {
    throw new Error('Backup manifest timestamp does not match the requested backup id.');
  }
  if (record(root.pitr, 'PITR').enabled !== false) throw new Error('A backup claiming PITR is not a LedgerFlow Drive backup.');
  const database = record(root.database, 'database manifest');
  const storage = record(root.storage, 'Storage manifest');
  hash(database.sha256, 'database');
  hash(database.dataSha256, 'database data');
  hash(storage.sha256, 'Storage archive');
  if (!record(database.recordCounts, 'record counts') || !record(database.financial, 'financial evidence') || !record(database.workspaceCounts, 'workspace evidence')) {
    throw new Error('Backup manifest lacks database verification evidence.');
  }
  for (const key of ['schemas', 'tables', 'functions', 'triggers', 'policies', 'roles', 'acls', 'roleMemberships', 'workspaceTables']) array(database[key], key);
  array(storage.buckets, 'Storage buckets');
  const objects = array(storage.objects, 'Storage objects');
  for (const value of objects) {
    const object = record(value, 'Storage object');
    if (typeof object.bucket !== 'string' || typeof object.path !== 'string' || typeof object.bytes !== 'number' || !Number.isSafeInteger(object.bytes) || object.bytes < 0) {
      throw new Error('Invalid Storage object entry in backup manifest.');
    }
    hash(object.sha256, 'Storage object');
  }
  return value as BackupManifest;
}

function parseComplete(value: unknown, backupId: string): CompleteReceipt {
  const root = record(value, 'completion receipt');
  if (root.formatVersion !== DRIVE_BACKUP_FORMAT_VERSION || root.mode !== DRIVE_BACKUP_MODE || root.status !== 'encrypted-payload-checks-passed') {
    throw new Error('Completion receipt format, mode, or status is not a LedgerFlow Drive backup.');
  }
  if (root.backupId !== backupId || root.pitrEnabled !== false || root.restoreVerified !== false) throw new Error('Completion receipt does not match the requested restore.');
  const createdMs = backupIdToMs(backupId);
  if (createdMs === null || root.createdAt !== new Date(createdMs).toISOString()) {
    throw new Error('Completion receipt timestamp does not match the requested backup id.');
  }
  return {
    backupId,
    createdAt: root.createdAt as string,
    receipt: hash(root.receipt, 'receipt'),
    databaseSha256: hash(root.databaseSha256, 'receipt database'),
    storageSha256: hash(root.storageSha256, 'receipt Storage'),
    manifestSha256: hash(root.manifestSha256, 'receipt manifest'),
    pitrEnabled: false,
  };
}

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')) as unknown; } catch { throw new Error(`Could not read decrypted JSON from ${path.split('/').pop()}.`); }
}

function normalized(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalized).sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  }
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(input).sort((a, b) => a.localeCompare(b)).map(key => [key, normalized(input[key])]));
  }
  return value;
}

function assertSameJson(actual: unknown, expected: unknown, label: string): void {
  if (canonicalJson(normalized(actual)) !== canonicalJson(normalized(expected))) throw new Error(`Restore verification failed: ${label}.`);
}

function loopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

function connectionKey(url: URL): string {
  const host = loopback(url.hostname) ? 'loopback' : url.hostname.toLowerCase();
  return `${host}:${url.port || '5432'}/${decodeURIComponent(url.pathname.slice(1))}`;
}

export function validateRestoreAdminUrl(value: string | undefined, sourceUrl?: string): URL {
  if (!value) throw new Error('RESTORE_ADMIN_DATABASE_URL is required; no database default is permitted.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('RESTORE_ADMIN_DATABASE_URL must be a valid PostgreSQL URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopback(url.hostname)) {
    throw new Error('Restore drill only supports a loopback PostgreSQL server; production and cloud databases are forbidden.');
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!/^(?:postgres|lf_test(?:_.+)?|ledgerflow_restore(?:_.+)?)$/.test(database)) {
    throw new Error('The loopback administration database must be postgres, lf_test, or ledgerflow_restore_*.');
  }
  if (sourceUrl) {
    let source: URL;
    try { source = new URL(sourceUrl); } catch { throw new Error('BACKUP_DATABASE_URL is invalid.'); }
    if (connectionKey(source) === connectionKey(url)) throw new Error('The restore administration database must be different from the source database.');
  }
  return url;
}

export function validateTargetStorageUrl(value: string | undefined, sourceUrl?: string): string {
  if (!value) throw new Error('RESTORE_STORAGE_URL is required for a separate disposable Storage target.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('RESTORE_STORAGE_URL must be a valid URL.'); }
  if (url.username || url.password || url.search || url.hash || !loopback(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Restore Storage must be a separate loopback URL without credentials, a query, or a fragment.');
  }
  if (sourceUrl) {
    let source: URL;
    try { source = new URL(sourceUrl); } catch { throw new Error('SUPABASE_URL is invalid.'); }
    if (source.origin === url.origin) throw new Error('Restore Storage must be a different origin from the source Supabase project.');
  }
  return value.replace(/\/$/, '');
}

async function validateIdentityFile(value: string | undefined): Promise<string> {
  if (!value) throw new Error('AGE_IDENTITY_FILE is required on the owner-local restore machine; never paste the private key into chat.');
  const info = await lstat(value);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    throw new Error('AGE_IDENTITY_FILE must be a regular owner-only file (mode 600 or stricter).');
  }
  return value;
}

async function runPsql(input: string, env: NodeJS.ProcessEnv): Promise<string> {
  return (await runCommand('psql', PSQL_ARGS, { env, input, timeoutMs: 6 * 60 * 60 * 1000 })).stdout;
}

async function parseLastJson(output: string): Promise<unknown> {
  const line = output.split('\n').map(item => item.trim()).filter(Boolean).at(-1);
  if (!line) throw new Error('PostgreSQL returned no verification result.');
  try { return JSON.parse(line) as unknown; } catch { throw new Error('PostgreSQL returned malformed verification JSON.'); }
}

interface DownloadedBackup {
  manifest: BackupManifest;
  candidate: DriveCandidate;
  databaseDump: string;
  storageArchive: string;
  complete: CompleteReceipt;
}

async function downloadAndDecrypt(env: NodeJS.ProcessEnv, work: string, backupId: string, monthly: boolean, identityFile: string): Promise<DownloadedBackup> {
  const createdMs = backupIdToMs(backupId);
  if (createdMs === null) throw new Error('BACKUP_ID is invalid.');
  const rclone = await rcloneEnvironment(env, join(work, 'rclone.conf'));
  const rootName = monthly ? 'monthly' : 'daily';
  const period = backupPeriod(backupId, monthly);
  const names = (await listRemoteFiles(`${rclone.remote}/${rootName}`, rclone.env, true)).map(name => name.replace(/^(?:\.\/)+/, ''));
  const prefix = `${period}/${backupId}/`;
  const entries: DriveFileEntry[] = names.filter(name => name.startsWith(prefix)).map(path => ({ path }));
  if (entries.length === 0) throw new Error(`Drive backup ${backupId} was not found in ${rootName}/${period}.`);
  const evaluation = evaluateDriveListing(entries, { nowMs: createdMs + 1000, requireFreshness: false, requireChecksums: false, root: rootName });
  if (!evaluation.ok || !evaluation.candidate) throw new Error(`Drive backup ${backupId} is incomplete or malformed; restore refused.`);
  const candidate = evaluation.candidate;
  await mkdir(join(work, 'encrypted'), { recursive: true, mode: 0o700 });
  await mkdir(join(work, 'plain'), { recursive: true, mode: 0o700 });
  const plainPaths: Partial<Record<PayloadKind | 'complete', string>> = {};
  for (const file of candidate.files) {
    const encryptedPath = join(work, 'encrypted', `${file.kind}.age`);
    const extension = file.kind === 'database' ? 'dump' : file.kind === 'storage' ? 'tar' : 'json';
    const plainPath = join(work, 'plain', `${file.kind}.${extension}`);
    await runCommand('rclone', ['copyto', `${rclone.remote}/${rootName}/${file.path}`, encryptedPath], { env: rclone.env, timeoutMs: 6 * 60 * 60 * 1000 });
    const encryptedHash = await hashFile(encryptedPath);
    if (encryptedHash.sha256 !== file.expectedSha256) throw new Error(`Encrypted Drive checksum mismatch for ${file.name}; restore refused.`);
    await runCommand('age', ['--decrypt', '-i', identityFile, '--output', plainPath, encryptedPath], { env: rclone.env, timeoutMs: 6 * 60 * 60 * 1000 });
    await chmod(plainPath, 0o600);
    plainPaths[file.kind] = plainPath;
  }
  const manifestPath = plainPaths.manifest;
  const databaseDump = plainPaths.database;
  const storageArchive = plainPaths.storage;
  const completePath = plainPaths.complete;
  if (!manifestPath || !databaseDump || !storageArchive || !completePath) throw new Error('Decrypted backup is missing a required payload.');
  const manifest = parseManifest(await readJson(manifestPath), backupId);
  const complete = parseComplete(await readJson(completePath), backupId);
  if (complete.receipt !== candidate.receipt) throw new Error('Decrypted completion receipt does not match the Drive receipt binding.');
  const databaseHash = await hashFile(databaseDump);
  const storageHash = await hashFile(storageArchive);
  const manifestHash = await hashFile(manifestPath);
  if (databaseHash.sha256 !== manifest.database.sha256 || complete.databaseSha256 !== databaseHash.sha256) throw new Error('Decrypted database checksum mismatch.');
  if (storageHash.sha256 !== manifest.storage.sha256 || complete.storageSha256 !== storageHash.sha256) throw new Error('Decrypted Storage checksum mismatch.');
  if (complete.manifestSha256 !== manifestHash.sha256) throw new Error('Decrypted manifest checksum mismatch.');
  return { manifest, candidate, databaseDump, storageArchive, complete };
}

async function extractStorage(archive: string, work: string): Promise<{ root: string; manifest: BackupManifest['storage'] }> {
  await assertSafeTarArchive(archive);
  const root = join(work, 'storage-source');
  await mkdir(root, { recursive: true, mode: 0o700 });
  await runCommand('tar', ['--no-same-owner', '--no-same-permissions', '-xf', archive, '-C', root], { env: toolEnvironment() });
  await verifyStorageArchive(archive, root);
  const inner = record(await readJson(join(root, 'storage-manifest.json')), 'Storage archive manifest');
  if (inner.formatVersion !== DRIVE_BACKUP_FORMAT_VERSION) throw new Error('Storage archive manifest format version is unsupported.');
  const buckets = array(inner.buckets, 'Storage archive buckets');
  const objects = array(inner.objects, 'Storage archive objects').map(value => record(value, 'Storage archive object'));
  return { root, manifest: { buckets: buckets as StorageBucketRow[], objects: objects as StoredObject[], sha256: '' } };
}

function roleName(role: CatalogObject): string {
  return String(role.name || role.rolname || '');
}

async function prepareRoles(manifest: BackupManifest, targetEnv: NodeJS.ProcessEnv): Promise<void> {
  const current = await queryJson("select coalesce(json_agg(json_build_object('name', current_user)), '[]'::json)", targetEnv) as Array<{ name: string }>;
  const currentUser = current[0]?.name;
  if (!currentUser) throw new Error('Could not determine the disposable database role.');

  // PostgreSQL roles and memberships are cluster-wide, not database-local.
  // A fresh database does not make creating or granting them disposable.
  // Require the source's existing roles instead of changing the server.
  const required = new Set<string>([currentUser]);
  for (const role of manifest.database.roles) {
    const name = roleName(role);
    if (name && !name.startsWith('pg_')) required.add(name);
  }
  for (const acl of manifest.database.acls) {
    const grantee = String(acl.grantee || '');
    if (grantee && grantee !== 'PUBLIC') required.add(grantee);
  }
  const values = [...required].map(sqlLiteral).join(',');
  const existing = await queryJson(`select coalesce(json_agg(rolname order by rolname), '[]'::json) from pg_roles where rolname in (${values})`, targetEnv) as string[];
  const existingSet = new Set(existing);
  const missing = [...required].filter(name => !existingSet.has(name)).sort((a, b) => a.localeCompare(b));
  if (missing.length) {
    throw new Error(`Restore drill requires existing PostgreSQL role(s): ${missing.join(', ')}. Refusing to create or grant cluster-wide roles.`);
  }
}

async function verifyDatabase(manifest: BackupManifest, targetEnv: NodeJS.ProcessEnv, work: string): Promise<{ inventory: CatalogInventory; dataSha256: string; users: string; auditRecords: string; attachments: string }> {
  const inventory = await catalogInventory(targetEnv);
  const evidence = await captureDatabaseEvidence(inventory, targetEnv);
  assertSameJson(evidence.recordCounts, manifest.database.recordCounts, 'critical record counts');
  assertSameJson(evidence.financial, manifest.database.financial, 'financial totals');
  assertSameJson(evidence.workspaceCounts, manifest.database.workspaceCounts, 'workspace isolation counts');
  for (const key of ['schemas', 'tables', 'functions', 'triggers', 'policies', 'acls', 'workspaceTables'] as const) {
    assertSameJson(inventory[key], manifest.database[key], `restored catalog ${key}`);
  }
  const sourceRoles = new Set(manifest.database.roles.map(roleName).filter(name => name && !name.startsWith('pg_')));
  const targetRoles = new Set(inventory.roles.map(roleName));
  for (const role of sourceRoles) if (!targetRoles.has(role)) throw new Error(`Restore verification failed: role ${role} is missing.`);
  const current = await queryJson("select coalesce(json_agg(json_build_object('name', current_user)), '[]'::json)", targetEnv) as Array<{ name: string }>;
  const currentUser = current[0]?.name || '';
  const relevantMemberships = inventory.roleMemberships.filter(member => {
    const role = String(member.role_name || '');
    const name = String(member.member_name || '');
    return sourceRoles.has(role) && sourceRoles.has(name) && role !== currentUser && name !== currentUser;
  });
  assertSameJson(relevantMemberships, manifest.database.roleMemberships.filter(member => {
    const role = String(member.role_name || '');
    const name = String(member.member_name || '');
    return sourceRoles.has(role) && sourceRoles.has(name) && role !== currentUser && name !== currentUser;
  }), 'restored role memberships');

  const dataSql = join(work, 'restored-data.sql');
  await runCommand('pg_dump', ['--data-only', '--format=plain', '--no-owner', '--no-privileges', '--file', dataSql], { env: targetEnv, timeoutMs: 6 * 60 * 60 * 1000 });
  const fingerprint = await canonicalDataFingerprint(dataSql, work);
  if (fingerprint.sha256 !== manifest.database.dataSha256) throw new Error('Restore verification failed: complete database row/sequence fingerprint differs.');
  const totals = evidence.financial.workspaceTotals as Array<{ total?: unknown }>;
  let balanced = true;
  for (const row of totals) {
    try { if (BigInt(String(row.total)) !== 0n) balanced = false; } catch { balanced = false; }
  }
  if (!balanced) throw new Error('Restore verification failed: the restored trial balance is not zero.');
  return {
    inventory,
    dataSha256: fingerprint.sha256,
    users: evidence.recordCounts['auth.users'] || '0',
    auditRecords: evidence.recordCounts['public.auditLogs'] || '0',
    attachments: evidence.recordCounts['storage.objects'] || '0',
  };
}

async function verifyWorkspaceIsolation(targetEnv: NodeJS.ProcessEnv): Promise<void> {
  const suffix = randomBytes(5).toString('hex');
  const user = 'lf-restore-probe-user';
  const workspaceA = `lf_restore_ws_a_${suffix}`;
  const workspaceB = `lf_restore_ws_b_${suffix}`;
  const role = await queryJson("select coalesce(json_agg(json_build_object('super', rolsuper, 'bypass', rolbypassrls)), '[]'::json) from pg_roles where rolname = 'authenticated'", targetEnv) as Array<{ super: boolean; bypass: boolean }>;
  if (!role[0] || role[0].super || role[0].bypass) {
    throw new Error('Restore RLS probe requires an existing non-superuser, non-BYPASSRLS authenticated role.');
  }
  const setupEnv = { ...targetEnv, PGOPTIONS: `${targetEnv.PGOPTIONS || ''} -c session_replication_role=replica`.trim() };
  const workspaceData = (workspace: string) => JSON.stringify({ workspaceId: workspace, uid: user, roles: { [user]: 'owner' }, members: [user], currency: 'USD' });
  const transactionData = (workspace: string) => JSON.stringify({ workspaceId: workspace, date: '2026-01-01', status: 'completed', lines: [], totalAmountCents: 0 });
  // These rows live only in the disposable database, which the caller drops.
  // Do not create a probe role or grant a cluster-wide membership for RLS.
  await runPsql(`insert into public.workspaces (id, data) values
    (${sqlLiteral(workspaceA)}, ${sqlLiteral(workspaceData(workspaceA))}::jsonb),
    (${sqlLiteral(workspaceB)}, ${sqlLiteral(workspaceData(workspaceB))}::jsonb);
  insert into public.transactions (id, data) values
    (${sqlLiteral(`lf_restore_tx_a_${suffix}`)}, ${sqlLiteral(transactionData(workspaceA))}::jsonb),
    (${sqlLiteral(`lf_restore_tx_b_${suffix}`)}, ${sqlLiteral(transactionData(workspaceB))}::jsonb);`, setupEnv);
  const claims = JSON.stringify({ sub: user, role: 'authenticated', aal: 'aal2' });
  const output = await runPsql(`set role authenticated;
    select set_config('request.jwt.claims', ${sqlLiteral(claims)}, false);
    select coalesce(json_agg(json_build_object('workspace_id', workspace_id, 'count', count) order by workspace_id), '[]'::json) from (
      select workspace_id, count(*)::text as count from public.transactions
      where workspace_id in (${sqlLiteral(workspaceA)}, ${sqlLiteral(workspaceB)}) group by workspace_id
    ) visible;`, targetEnv);
  const visible = await parseLastJson(output) as Array<{ workspace_id: string; count: string }>;
  if (visible.length !== 1 || visible[0].workspace_id !== workspaceA || visible[0].count !== '1') {
    throw new Error('Restore verification failed: wrong-workspace RLS probe did not isolate the rows.');
  }
}

function storedParts(object: StoredObject): { bucket: string; path: string } {
  if (!object.bucket || !object.path) throw new Error('Storage manifest object is missing its bucket or path.');
  return { bucket: object.bucket, path: object.path };
}

function objectEvidence(objects: StoredObject[]): unknown[] {
  return objects.map(object => ({
    bucket: object.bucket,
    path: object.path,
    sha256: object.sha256,
    bytes: object.bytes,
    metadata: object.metadata ?? null,
    updatedAt: object.updated_at || object.updatedAt || null,
  }));
}

function storageBucketId(bucket: StorageBucketRow): string {
  const id = String(bucket.id || bucket.name || '');
  if (!/^[A-Za-z0-9_.-]+$/.test(id) || id === '.' || id === '..') throw new Error('Unsafe Storage bucket id in restore manifest.');
  return id;
}

async function restoreStorage(manifest: BackupManifest, storageRoot: string, target: SupabaseStorage, work: string, createdBuckets: Set<string>): Promise<number> {
  const existing = await target.listBuckets();
  if (existing.length) throw new Error('Restore Storage target must be empty; refusing to touch an existing bucket.');
  const bucketIds = new Set<string>();
  for (const bucket of manifest.storage.buckets) {
    const id = storageBucketId(bucket);
    if (bucketIds.has(id)) throw new Error(`Duplicate Storage bucket ${id} in restore manifest.`);
    bucketIds.add(id);
  }
  const objectKeys = new Set<string>();
  for (const object of manifest.storage.objects) {
    const { bucket, path } = storedParts(object);
    if (!bucketIds.has(bucket)) throw new Error(`Storage object ${bucket}/${path} names a bucket absent from the manifest.`);
    safeStoragePath(storageRoot, bucket, path);
    const key = JSON.stringify([bucket, path]);
    if (objectKeys.has(key)) throw new Error(`Duplicate Storage object ${bucket}/${path} in restore manifest.`);
    objectKeys.add(key);
  }
  for (const bucket of manifest.storage.buckets) {
    const id = storageBucketId(bucket);
    const created = await target.ensureBucket(bucket);
    if (!created) throw new Error(`Storage bucket ${id} appeared concurrently; refusing to reuse it.`);
    createdBuckets.add(id);
  }
  for (const object of manifest.storage.objects) {
    const { bucket, path } = storedParts(object);
    const source = safeStoragePath(storageRoot, bucket, path);
    const metadata = object.metadata && typeof object.metadata === 'object' ? object.metadata as Record<string, unknown> : {};
    const contentType = typeof metadata.mimetype === 'string' ? metadata.mimetype : 'application/octet-stream';
    await target.upload(bucket, path, source, contentType);
  }
  const bucketsAfter = await target.listBuckets();
  assertSameJson(bucketsAfter.map(storageBucketSettings), manifest.storage.buckets.map(storageBucketSettings), 'restored Storage bucket settings');
  const verifyRoot = join(work, 'storage-verify');
  for (const object of manifest.storage.objects) {
    const { bucket, path } = storedParts(object);
    const destination = safeStoragePath(verifyRoot, bucket, path);
    await mkdir(join(destination, '..'), { recursive: true, mode: 0o700 });
    const downloaded = await target.download(bucket, path, destination);
    if (downloaded.sha256 !== object.sha256 || downloaded.bytes !== object.bytes) throw new Error(`Restored Storage checksum mismatch for ${bucket}/${path}.`);
  }
  for (const bucket of manifest.storage.buckets) {
    const id = storageBucketId(bucket);
    const listed = await target.listObjects(id);
    const expected = manifest.storage.objects.filter(object => storedParts(object).bucket === id).map(object => storedParts(object).path).sort((a, b) => a.localeCompare(b));
    const actual = listed.map(object => String(object.name || '')).sort((a, b) => a.localeCompare(b));
    assertSameJson(actual, expected, `restored Storage object list for ${id}`);
  }
  return manifest.storage.objects.length;
}

async function cleanupStorage(target: SupabaseStorage, createdBuckets: Set<string>): Promise<void> {
  const buckets = await target.listBuckets();
  const byId = new Map(buckets.map(bucket => [storageBucketId(bucket), bucket]));
  const unexpected = buckets.map(storageBucketId).filter(id => !createdBuckets.has(id)).sort((a, b) => a.localeCompare(b));
  let failure: unknown;
  for (const id of createdBuckets) {
    const bucket = byId.get(id);
    if (!bucket) continue;
    try {
      const objects = await target.listObjects(id);
      if (objects.length) await target.removeObjects(id, objects.map(object => String(object.name || '')));
      await target.deleteBucket(id);
    } catch (error) {
      failure ||= error;
    }
  }
  if (unexpected.length) {
    failure ||= new Error(`Restore Storage cleanup found unexpected bucket(s): ${unexpected.join(', ')}. They were left untouched; remove them manually only after confirming ownership.`);
  }
  if (failure) throw failure;
  const remaining = await target.listBuckets();
  if (remaining.length) throw new Error(`Restore Storage cleanup left bucket(s): ${remaining.map(storageBucketId).join(', ')}.`);
}

export async function runDriveRestore(options: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}): Promise<RestoreReport> {
  const env = options.env || process.env;
  if (env.RESTORE_ALLOW_DISPOSABLE !== RESTORE_CONFIRMATION) throw new Error(`Set RESTORE_ALLOW_DISPOSABLE=${RESTORE_CONFIRMATION} explicitly; restore is refused by default.`);
  const backupId = env.BACKUP_ID || '';
  if (!isValidBackupId(backupId)) throw new Error('BACKUP_ID must be a valid Drive backup id.');
  const identityFile = await validateIdentityFile(env.AGE_IDENTITY_FILE);
  const adminUrl = validateRestoreAdminUrl(env.RESTORE_ADMIN_DATABASE_URL, env.BACKUP_DATABASE_URL);
  const targetStorageUrl = validateTargetStorageUrl(env.RESTORE_STORAGE_URL, env.SUPABASE_URL);
  const monthlySetting = (env.BACKUP_MONTHLY ?? 'daily').trim().toLowerCase();
  if (!['daily', 'monthly', 'true', 'false', 'auto', 'always', 'never'].includes(monthlySetting)) {
    throw new Error('BACKUP_MONTHLY must select daily or monthly for restore; invalid values are refused.');
  }
  const monthly = ['monthly', 'true', 'always'].includes(monthlySetting);
  const work = await mkdtemp(join(tmpdir(), 'ledgerflow-drive-restore-'));
  let targetName = '';
  let created = false;
  let adminEnv: NodeJS.ProcessEnv | undefined;
  let targetStorage: SupabaseStorage | undefined;
  const createdStorageBuckets = new Set<string>();
  let storageDrillStarted = false;
  let failure: unknown;
  let report: Omit<RestoreReport, 'targetDatabaseDropped'> | undefined;
  try {
    const downloaded = await downloadAndDecrypt(env, work, backupId, monthly, identityFile);
    const storage = await extractStorage(downloaded.storageArchive, work);
    assertSameJson(storage.manifest.buckets, downloaded.manifest.storage.buckets, 'Storage archive bucket metadata');
    assertSameJson(objectEvidence(storage.manifest.objects), objectEvidence(downloaded.manifest.storage.objects), 'Storage archive object evidence');
    targetStorage = new SupabaseStorage(targetStorageUrl, env.RESTORE_STORAGE_SERVICE_ROLE_KEY || '', options.fetchImpl);
    if ((await targetStorage.listBuckets()).length) throw new Error('Restore Storage target must be empty before the drill.');
    storageDrillStarted = true;
    adminEnv = postgresEnvironment(adminUrl.toString(), env);
    const adminRole = await queryJson("select coalesce(json_agg(json_build_object('super', rolsuper)), '[]'::json) from pg_roles where rolname = current_user", adminEnv) as Array<{ super: boolean }>;
    if (adminRole[0]?.super !== true) throw new Error('The loopback restore administration role must be a local superuser for an isolated trigger-disabled restore.');
    targetName = `ledgerflow_restore_${randomBytes(8).toString('hex')}`;
    const adminDatabase = decodeURIComponent(adminUrl.pathname.slice(1));
    await runCommand('createdb', ['--maintenance-db', adminDatabase, targetName], { env: adminEnv, timeoutMs: 120_000 });
    created = true;
    const targetEnv: NodeJS.ProcessEnv = { ...adminEnv, PGDATABASE: targetName };
    await prepareRoles(downloaded.manifest, targetEnv);
    const restoreEnv = { ...targetEnv, PGOPTIONS: `${targetEnv.PGOPTIONS || ''} -c session_replication_role=replica`.trim() };
    await runCommand('pg_restore', ['--exit-on-error', '--single-transaction', '--no-owner', '--dbname', targetName, downloaded.databaseDump], { env: restoreEnv, timeoutMs: 6 * 60 * 60 * 1000 });
    const database = await verifyDatabase(downloaded.manifest, targetEnv, work);
    await verifyWorkspaceIsolation(targetEnv);
    const storageObjects = await restoreStorage(downloaded.manifest, storage.root, targetStorage, work, createdStorageBuckets);
    report = {
      ok: true,
      mode: 'google-drive-restore',
      pitrEnabled: false,
      restoreVerified: true,
      backupId,
      databaseDataSha256: database.dataSha256,
      users: database.users,
      auditRecords: database.auditRecords,
      attachments: database.attachments,
      financialTotalsVerified: true,
      financialTotalsBalanced: true,
      workspaceIsolationVerified: true,
      permissionsVerified: false,
      scopedPermissionsVerified: true,
      storageObjectsVerified: storageObjects,
    };
  } catch (error) {
    failure = error;
  } finally {
    if (targetStorage && storageDrillStarted) {
      try { await cleanupStorage(targetStorage, createdStorageBuckets); } catch (error) { failure ||= new Error(`Disposable Storage cleanup failed: ${backupErrorMessage(error, env)}`); }
    }
    if (created && adminEnv) {
      try { await runCommand('dropdb', ['--maintenance-db', decodeURIComponent(adminUrl.pathname.slice(1)), '--if-exists', '--force', targetName], { env: adminEnv, timeoutMs: 120_000 }); }
      catch (error) { failure ||= new Error(`Disposable database cleanup failed; remove only ${targetName} manually: ${backupErrorMessage(error, env)}`); }
    }
    await rm(work, { recursive: true, force: true });
  }
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  if (!report) throw new Error('Restore did not produce a report.');
  // The database drop succeeded if execution reached this point. Keep the
  // report truthful without exposing the random database name or credentials.
  return { ...report, targetDatabaseDropped: true };
}

export async function runDriveRestoreCli(): Promise<number> {
  try {
    const report = await runDriveRestore();
    console.log(JSON.stringify(report));
    return 0;
  } catch (error) {
    console.error(JSON.stringify({ ok: false, mode: 'google-drive-restore', pitrEnabled: false, restoreVerified: false, reason: backupErrorMessage(error, process.env) }));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void runDriveRestoreCli().then(code => { process.exitCode = code; });
}
