/** Storage metadata, safe paths, data fingerprints, and archive verification. */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { hasControlCharacters, runCommand, toolEnvironment } from './drive-backup-utils';
import { DRIVE_BACKUP_FORMAT_VERSION, canonicalJson } from './drive-backup-format';
import type { StorageBucketRow, StorageObjectRow } from './supabase-storage';

const HEX64 = /^[0-9a-f]{64}$/;

export function storageObjectKey(bucket: string, path: string): string {
  return `${bucket}\u0000${path}`;
}

export function storageObjectParts(row: StorageObjectRow, apiBucket?: string): { bucket: string; path: string } {
  const bucket = String(row.bucket_id || row.bucketId || apiBucket || '');
  const path = String(row.name || row.path || '');
  if (!bucket || !path) throw new Error('Storage metadata contains an object without a bucket or path.');
  return { bucket, path };
}

export function storageSize(row: StorageObjectRow): number | null {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const raw = metadata.size ?? row.size;
  if (raw === undefined || raw === null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Storage object has invalid size metadata; backup refused.');
  return value;
}

function comparableTimestamp(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value);
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : text;
}

export function storageBucketSettings(row: StorageBucketRow): Record<string, unknown> {
  const rawLimit = row.file_size_limit;
  const limit = rawLimit === null || rawLimit === undefined || rawLimit === '' ? null : Number(rawLimit);
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error('Storage bucket has an invalid file size limit.');
  const mimeTypes = row.allowed_mime_types === null || row.allowed_mime_types === undefined
    ? null
    : [...row.allowed_mime_types].sort((a, b) => a.localeCompare(b));
  return {
    id: String(row.id || row.name || ''),
    name: String(row.name || row.id || ''),
    public: row.public === true,
    file_size_limit: limit,
    allowed_mime_types: mimeTypes,
    versioning_status: typeof row.versioning_status === 'string' ? row.versioning_status : null,
  };
}

export function compareStorageBuckets(database: StorageBucketRow[], api: StorageBucketRow[]): void {
  const dbMap = new Map<string, StorageBucketRow>();
  const apiMap = new Map<string, StorageBucketRow>();
  for (const row of database) {
    const id = String(row.id || row.name || '');
    if (!id || dbMap.has(id)) throw new Error('Duplicate or missing Storage bucket in database metadata.');
    dbMap.set(id, row);
  }
  for (const row of api) {
    const id = String(row.id || row.name || '');
    if (!id || apiMap.has(id)) throw new Error('Duplicate or missing Storage bucket returned by API.');
    apiMap.set(id, row);
  }
  if (dbMap.size !== apiMap.size || [...dbMap.keys()].some(key => !apiMap.has(key)) || [...apiMap.keys()].some(key => !dbMap.has(key))) {
    throw new Error('Storage bucket lists differ between Postgres and the API; partial backup refused.');
  }
  for (const [id, dbRow] of dbMap) {
    if (canonicalJson(storageBucketSettings(dbRow)) !== canonicalJson(storageBucketSettings(apiMap.get(id)!))) {
      throw new Error(`Storage bucket settings changed while capturing ${id}.`);
    }
  }
}

export function compareStorageLists(database: StorageObjectRow[], api: StorageObjectRow[]): void {
  const dbMap = new Map<string, StorageObjectRow>();
  const apiMap = new Map<string, StorageObjectRow>();
  for (const row of database) {
    const { bucket, path } = storageObjectParts(row);
    const key = storageObjectKey(bucket, path);
    if (dbMap.has(key)) throw new Error('Duplicate object in Storage database metadata.');
    dbMap.set(key, row);
  }
  for (const row of api) {
    const { bucket, path } = storageObjectParts(row);
    const key = storageObjectKey(bucket, path);
    if (apiMap.has(key)) throw new Error('Duplicate object returned by Storage API.');
    apiMap.set(key, row);
  }
  if (dbMap.size !== apiMap.size || [...dbMap.keys()].some(key => !apiMap.has(key)) || [...apiMap.keys()].some(key => !dbMap.has(key))) {
    throw new Error(`Storage API and database object lists differ (database=${dbMap.size}, api=${apiMap.size}); partial backup refused.`);
  }
  for (const [key, dbRow] of dbMap) {
    const apiRow = apiMap.get(key)!;
    const dbUpdated = comparableTimestamp(dbRow.updated_at || dbRow.updatedAt);
    const apiUpdated = comparableTimestamp(apiRow.updated_at || apiRow.updatedAt);
    if (dbUpdated !== apiUpdated) throw new Error('Storage object timestamp changed while the backup was being captured.');
    const dbSize = storageSize(dbRow);
    const apiSize = storageSize(apiRow);
    if (dbSize !== apiSize && (dbSize !== null || apiSize !== null)) throw new Error('Storage object size changed while the backup was being captured.');
    if (dbRow.id && apiRow.id && String(dbRow.id) !== String(apiRow.id)) throw new Error('Storage object identity changed while the backup was being captured.');
    const dbMetadata = dbRow.metadata === undefined ? null : dbRow.metadata;
    const apiMetadata = apiRow.metadata === undefined ? null : apiRow.metadata;
    if (canonicalJson(dbMetadata) !== canonicalJson(apiMetadata)) {
      throw new Error(`Storage object metadata changed while the backup was being captured for ${key}.`);
    }
  }
}

export function safeStoragePath(root: string, bucket: string, path: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(bucket) || bucket === '.' || bucket === '..' || !path || path.startsWith('/') || hasControlCharacters(path) || path.includes('\\')) {
    throw new Error('Unsafe Storage object name; backup refused.');
  }
  const segments = path.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) throw new Error('Unsafe Storage object path; backup refused.');
  const destination = resolve(root, 'objects', bucket, ...segments);
  const base = resolve(root, 'objects', bucket);
  if (!destination.startsWith(`${base}/`)) throw new Error('Storage object escapes its backup directory.');
  return destination;
}

export async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer;
    hash.update(buffer);
    bytes += buffer.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * Hash every COPY row with its table/column header and every sequence value.
 * External C-locale sorting makes the fingerprint independent of physical row
 * order while preserving duplicates and table association. Different sequences
 * may be reordered, but updates to the same sequence retain their order. Other
 * non-COPY data statements retain their order relative to COPY blocks.
 * Temporary files stay inside the caller's private work directory.
 */
function sequenceIdentity(line: string): string | null {
  const match = /^SELECT pg_catalog\.setval\('((?:[^']|'')*)'/.exec(line.trimStart());
  return match ? match[1].replaceAll("''", "'") : null;
}

export async function canonicalDataFingerprint(inputPath: string, workDir: string, env: NodeJS.ProcessEnv = process.env): Promise<{ sha256: string; bytes: number }> {
  const suffix = randomBytes(6).toString('hex');
  const transformed = join(workDir, `data-transformed-${suffix}.txt`);
  const sorted = join(workDir, `data-sorted-${suffix}.txt`);
  try {
    const output = createWriteStream(transformed, { flags: 'wx', mode: 0o600 });
    const lines = createInterface({ input: createReadStream(inputPath), crlfDelay: Infinity });
    let copy: { header: string; index: number } | null = null;
    let itemSequence = 0;
    const sequenceIndexes = new Map<string, number>();
    const nextIndex = (): number => itemSequence++;
    const writeLine = async (line: string): Promise<void> => {
      if (!output.write(`${line}\n`)) await once(output, 'drain');
    };
    const itemPrefix = (index: number): string => `I${String(index).padStart(20, '0')}`;
    const isRestrictCommand = (line: string): boolean => {
      if (!line.startsWith(String.fromCharCode(92))) return false;
      return /^(?:un)?restrict [A-Za-z0-9]+$/.test(line.slice(1));
    };
    for await (const line of lines) {
      if (copy) {
        if (line === '\\.') {
          copy = null;
          continue;
        }
        if (/^COPY .+ FROM stdin;$/.test(line)) throw new Error('Nested COPY block in plain data dump; fingerprint refused.');
        // The item index preserves the order of COPY blocks relative to other
        // statements; sorting within a block makes physical row order irrelevant.
        await writeLine(`${itemPrefix(copy.index)}\tR\t${line}`);
        continue;
      }
      if (/^COPY .+ FROM stdin;$/.test(line)) {
        const index = nextIndex();
        copy = { header: line, index };
        await writeLine(`${itemPrefix(index)}\tH\t${line}`);
      } else if (line === '\\.') {
        throw new Error('Unexpected COPY terminator in plain data dump; fingerprint refused.');
      } else if (isRestrictCommand(line)) {
        // pg_dump 17.6+ chooses a fresh key for these psql-only lines.
        continue;
      } else if (!line.trim() || line.trimStart().startsWith('--') || line.trimStart().startsWith('SET ')) {
        continue;
      } else if (line.trimStart().startsWith('SELECT pg_catalog.setval')) {
        const identity = sequenceIdentity(line);
        if (identity === null) {
          // Do not discard a malformed sequence statement; retain it as an
          // ordered non-COPY item so the fingerprint cannot hide a change.
          const index = nextIndex();
          await writeLine(`${itemPrefix(index)}\tA\t${line}`);
        } else {
          // Different sequences can be reordered freely, but multiple updates
          // to one sequence retain their original order and duplicates.
          const group = createHash('sha256').update(identity).digest('hex');
          const index = sequenceIndexes.get(identity) || 0;
          sequenceIndexes.set(identity, index + 1);
          await writeLine(`S${group}\t${String(index).padStart(20, '0')}\t${line.trimStart()}`);
        }
      } else {
        // Preserve all other data statements, notably large-object commands,
        // including their order relative to COPY blocks.
        const index = nextIndex();
        await writeLine(`${itemPrefix(index)}\tA\t${line}`);
      }
    }
    if (copy) throw new Error('Unterminated COPY block in plain data dump; fingerprint refused.');
    await new Promise<void>((resolvePromise, reject) => {
      output.once('error', reject);
      output.end(resolvePromise);
    });
    await runCommand('sort', ['-o', sorted, transformed], {
      env: toolEnvironment(env, { LC_ALL: 'C', TMPDIR: workDir }),
      timeoutMs: 6 * 60 * 60 * 1000,
    });
    return await hashFile(sorted);
  } finally {
    await rm(transformed, { force: true });
    await rm(sorted, { force: true });
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}

export async function makeStorageArchive(
  root: string,
  archive: string,
  buckets: StorageBucketRow[],
  objects: Array<StorageObjectRow & { sha256: string; bytes: number }>,
): Promise<void> {
  const manifest = {
    formatVersion: DRIVE_BACKUP_FORMAT_VERSION,
    buckets,
    objects: objects.map(object => {
      const { bucket_id, name, sha256, bytes, ...metadata } = object;
      return { ...metadata, bucket: bucket_id, path: name, sha256, bytes };
    }),
  };
  const manifestPath = join(root, 'storage-manifest.json');
  await writeJson(manifestPath, manifest);
  const manifestHash = await hashFile(manifestPath);
  const files = [] as Array<{ path: string; sha256: string; bytes: number }>;
  for (const object of objects) {
    const { bucket_id, name } = object;
    files.push({ path: posix.join('objects', String(bucket_id), String(name)), sha256: object.sha256, bytes: object.bytes });
  }
  files.push({ path: 'storage-manifest.json', sha256: manifestHash.sha256, bytes: manifestHash.bytes });
  files.sort((a, b) => a.path.localeCompare(b.path));
  await writeJson(join(root, 'checksums.json'), { formatVersion: DRIVE_BACKUP_FORMAT_VERSION, files });
  const checksumLines = files.map(file => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  await writeFile(join(root, 'checksums.sha256'), checksumLines, { mode: 0o600, flag: 'wx' });
  await runCommand('tar', ['-cf', archive, '-C', root, '.'], { env: toolEnvironment() });
  await verifyStorageArchive(archive, root);
}

export async function regularFiles(root: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = prefix ? posix.join(prefix, entry.name) : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Storage archive contains a symbolic link: ${path}.`);
    if (entry.isDirectory()) files.push(...await regularFiles(root, path));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`Storage archive contains a non-regular file: ${path}.`);
  }
  return files.sort((a, b) => a.localeCompare(b));
}

export async function assertSafeTarArchive(archive: string): Promise<void> {
  const [listing, verbose] = await Promise.all([
    runCommand('tar', ['-tf', archive], { env: toolEnvironment() }),
    runCommand('tar', ['-tvf', archive], { env: toolEnvironment() }),
  ]);
  for (const line of verbose.stdout.split('\n')) {
    if (line.trim() && !['-', 'd'].includes(line[0])) throw new Error('Storage archive contains a link or special file.');
  }
  for (const line of listing.stdout.split('\n')) {
    let name = line.trim();
    if (name.startsWith('./')) name = name.slice(2);
    let end = name.length;
    while (end > 0 && name[end - 1] === '/') end--;
    name = name.slice(0, end);
    if (!name) continue;
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Unsafe path in Storage archive.');
    }
  }
}

export async function verifyStorageArchive(archive: string, originalRoot: string): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'ledgerflow-storage-verify-'));
  try {
    await assertSafeTarArchive(archive);
    await runCommand('tar', ['--no-same-owner', '--no-same-permissions', '-xf', archive, '-C', parent], { env: toolEnvironment() });
    const checksums = JSON.parse(await readFile(join(parent, 'checksums.json'), 'utf8')) as { files: Array<{ path: string; sha256: string; bytes: number }> };
    if (!Array.isArray(checksums.files) || checksums.files.length === 0) throw new Error('Storage archive has no file checksums.');
    const seen = new Set<string>();
    for (const file of checksums.files) {
      if (typeof file.path !== 'string' || !file.path || file.path.startsWith('/') || file.path.includes('\\') || hasControlCharacters(file.path) || file.path.split('/').some(part => !part || part === '.' || part === '..') || seen.has(file.path)) {
        throw new Error('Unsafe or duplicate Storage checksum path.');
      }
      if (typeof file.sha256 !== 'string' || !HEX64.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new Error('Invalid Storage checksum entry.');
      seen.add(file.path);
      const actual = await hashFile(join(parent, ...file.path.split('/')));
      if (actual.sha256 !== file.sha256 || actual.bytes !== file.bytes) throw new Error(`Storage archive checksum mismatch for ${file.path}.`);
    }
    const expectedFiles = new Set([...seen, 'checksums.json', 'checksums.sha256']);
    const actualFiles = await regularFiles(parent);
    if (actualFiles.length !== expectedFiles.size || actualFiles.some(path => !expectedFiles.has(path))) {
      throw new Error('Storage archive contains missing or unchecksummed files.');
    }
    const expectedChecksumText = `${checksums.files.map(file => `${file.sha256}  ${file.path}`).join('\n')}\n`;
    if (await readFile(join(parent, 'checksums.sha256'), 'utf8') !== expectedChecksumText) {
      throw new Error('Storage checksum text does not match checksums.json.');
    }
    const originalManifestPath = join(originalRoot, 'storage-manifest.json');
    const originalManifest = JSON.parse(await readFile(originalManifestPath, 'utf8')) as { objects: unknown[] };
    const archivedManifest = checksums.files.find(file => file.path === 'storage-manifest.json');
    const originalManifestHash = await hashFile(originalManifestPath);
    if (!archivedManifest || archivedManifest.sha256 !== originalManifestHash.sha256 || originalManifest.objects.length !== checksums.files.filter(file => file.path.startsWith('objects/')).length) {
      throw new Error('Storage archive object count or manifest does not match the original capture.');
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
