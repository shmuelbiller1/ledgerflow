/** Supabase Storage access shared by encrypted backup and disposable restore. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hasControlCharacters } from './drive-backup-utils';

export interface StorageObjectRow {
  id?: string | null;
  bucket_id?: string;
  bucketId?: string;
  name?: string;
  path?: string;
  metadata?: Record<string, unknown> | null;
  updated_at?: string | null;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface StorageBucketRow {
  id?: string;
  name?: string;
  public?: boolean;
  file_size_limit?: number | string | null;
  allowed_mime_types?: string[] | null;
  [key: string]: unknown;
}

function loopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

function validBucket(bucket: string): void {
  if (!/^[A-Za-z0-9_.-]+$/.test(bucket) || bucket === '.' || bucket === '..') {
    throw new Error('Unsafe Supabase Storage bucket id.');
  }
}

function validObjectPath(path: string): void {
  if (!path || path.startsWith('/') || path.includes('\\') || hasControlCharacters(path)) {
    throw new Error('Unsafe Supabase Storage object path.');
  }
  if (path.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Unsafe Supabase Storage object path.');
  }
}

/**
 * Uses the installed SDK rather than hand-building private-object URLs. The
 * service-role key is kept server-side and is never written to backup output.
 */
export class SupabaseStorage {
  private readonly client: SupabaseClient;
  private readonly baseUrl: string;
  private readonly key: string;
  private readonly fetchImpl: typeof fetch;

  constructor(supabaseUrl: string, serviceRoleKey: string, fetchImpl: typeof fetch = fetch) {
    let url: URL;
    try { url = new URL(supabaseUrl); } catch { throw new Error('SUPABASE_URL must be a valid URL.'); }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname))) {
      throw new Error('SUPABASE_URL must use HTTPS (loopback HTTP is only for a local test).');
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error('SUPABASE_URL must not contain embedded credentials, a query, or a fragment.');
    }
    if (!serviceRoleKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for a complete Storage backup.');
    this.baseUrl = `${supabaseUrl.replace(/\/$/, '')}/storage/v1`;
    this.key = serviceRoleKey;
    this.fetchImpl = fetchImpl;
    this.client = createClient(supabaseUrl.replace(/\/$/, ''), serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetchImpl },
    });
  }

  private failure(operation: string, error: unknown): Error {
    const status = error && typeof error === 'object' && 'status' in error ? String((error as { status: unknown }).status) : '';
    return new Error(`Supabase Storage ${operation} failed${status ? ` (HTTP ${status})` : ''}; backup or restore refused.`);
  }

  async listBuckets(): Promise<StorageBucketRow[]> {
    const { data, error } = await this.client.storage.listBuckets();
    if (error) throw this.failure('bucket listing', error);
    if (!Array.isArray(data)) throw new Error('Supabase Storage returned a malformed bucket list.');
    return data as unknown as StorageBucketRow[];
  }

  async listObjects(bucket: string): Promise<StorageObjectRow[]> {
    validBucket(bucket);
    const files: StorageObjectRow[] = [];
    const visited = new Set<string>();
    const walk = async (prefix: string): Promise<void> => {
      if (visited.has(prefix)) throw new Error('Storage folder recursion loop detected.');
      visited.add(prefix);
      let offset = 0;
      const limit = 1000;
      for (;;) {
        const { data, error } = await this.client.storage.from(bucket).list(prefix, {
          limit,
          offset,
          sortBy: { column: 'name', order: 'asc' },
        });
        if (error) throw this.failure(`object listing for ${bucket}`, error);
        if (!Array.isArray(data)) throw new Error('Supabase Storage returned a malformed object list.');
        if (data.length === 0) break;
        for (const item of data) {
          const name = String(item.name || '');
          if (!name || name.includes('\0')) throw new Error('Storage object list contains an unsafe name.');
          const fullPath = prefix ? `${prefix}/${name}` : name;
          // The pinned FileObject contract uses null id/metadata for folders.
          if (item.id === null || (item.id === undefined && item.metadata === null)) {
            validObjectPath(fullPath);
            await walk(fullPath);
          } else {
            validObjectPath(fullPath);
            files.push({ ...item, bucket_id: bucket, name: fullPath } as StorageObjectRow);
          }
        }
        if (data.length < limit) break;
        offset += data.length;
        if (offset > 1_000_000) throw new Error('Storage object pagination limit exceeded.');
      }
    };
    await walk('');
    return files;
  }

  private async openDownload(bucket: string, path: string): Promise<Readable> {
    validBucket(bucket);
    validObjectPath(path);
    const { data, error } = await this.client.storage.from(bucket).download(path).asStream();
    if (error) throw this.failure(`download of ${bucket}/${path}`, error);
    if (!data) throw new Error('Supabase Storage returned an empty download stream.');
    return Readable.fromWeb(data as unknown as WebReadableStream);
  }

  async download(bucket: string, path: string, destination: string): Promise<{ sha256: string; bytes: number }> {
    const source = await this.openDownload(bucket, path);
    const hash = createHash('sha256');
    let bytes = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback(null, chunk);
      },
    });
    await pipeline(source, meter, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    return { sha256: hash.digest('hex'), bytes };
  }

  /** Hash a second read without retaining another full copy on disk. */
  async hashDownload(bucket: string, path: string): Promise<{ sha256: string; bytes: number }> {
    const source = await this.openDownload(bucket, path);
    const hash = createHash('sha256');
    let bytes = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback();
      },
    });
    const sink = new Writable({
      write(_chunk, _encoding, callback) { callback(); },
    });
    await pipeline(source, meter, sink);
    return { sha256: hash.digest('hex'), bytes };
  }

  async upload(bucket: string, path: string, source: string, contentType = 'application/octet-stream'): Promise<void> {
    validBucket(bucket);
    validObjectPath(path);
    const body = Readable.toWeb(createReadStream(source)) as unknown as WebReadableStream;
    const { error } = await this.client.storage.from(bucket).upload(path, body as never, { contentType, upsert: false });
    if (error) throw this.failure(`upload of ${bucket}/${path} to the disposable target`, error);
  }

  async removeObjects(bucket: string, paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    validBucket(bucket);
    for (const path of paths) validObjectPath(path);
    const { error } = await this.client.storage.from(bucket).remove(paths);
    if (error) throw this.failure(`cleanup of objects in ${bucket}`, error);
  }

  async deleteBucket(bucket: string): Promise<void> {
    validBucket(bucket);
    const { error } = await this.client.storage.deleteBucket(bucket);
    if (error) throw this.failure(`cleanup of disposable bucket ${bucket}`, error);
  }

  /** Create a bucket without accepting or reusing an existing target. */
  async createBucket(bucket: StorageBucketRow): Promise<void> {
    const id = String(bucket.id || bucket.name || '');
    validBucket(id);
    // The SDK's createBucket/updateBucket helpers force name = id. The
    // documented REST route preserves a distinct display name as well.
    const rawLimit = bucket.file_size_limit;
    const fileSizeLimit = rawLimit === null || rawLimit === undefined || rawLimit === '' ? null : Number(rawLimit);
    if (fileSizeLimit !== null && (!Number.isSafeInteger(fileSizeLimit) || fileSizeLimit < 0)) {
      throw new Error(`Storage bucket ${id} has an invalid file size limit.`);
    }
    const response = await this.fetchImpl(`${this.baseUrl}/bucket`, {
      method: 'POST',
      headers: {
        apikey: this.key,
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        id,
        name: String(bucket.name || id),
        public: bucket.public === true,
        file_size_limit: fileSizeLimit,
        allowed_mime_types: bucket.allowed_mime_types ?? null,
        ...(typeof bucket.versioning_status === 'string' ? { versioning_status: bucket.versioning_status } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Could not create disposable Storage bucket ${id} (HTTP ${response.status}).`);
    }
    await response.body?.cancel().catch(() => undefined);
  }

  /** Returns true only when this call created the bucket. */
  async ensureBucket(bucket: StorageBucketRow): Promise<boolean> {
    const id = String(bucket.id || bucket.name || '');
    const existing = await this.listBuckets();
    if (existing.some(item => String(item.id || item.name) === id)) return false;
    await this.createBucket(bucket);
    return true;
  }
}
