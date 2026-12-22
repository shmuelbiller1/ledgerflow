import { guardEffect } from '../services/sandboxEffects';
import { StorageClient } from '@supabase/storage-js';
import { supabaseUrl } from '../auth/supabaseAuth';
import { trimEndChar } from '../../lib/textShape';

export class StorageNotConfiguredError extends Error {
  constructor() {
    super('File storage is not configured (SUPABASE_SERVICE_ROLE_KEY is not set)');
    this.name = 'StorageNotConfiguredError';
  }
}

let cachedClient: StorageClient | null = null;
let cachedEndpoint = '';
let cachedKey = '';

export function buildStorageAuthHeaders(key: string): Record<string, string> {
  if (key.startsWith('sb_publishable_') || key.startsWith('sb_secret_')) {
    return { apikey: key };
  }
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

export function resolveStorageEndpoint(baseUrl: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL('storage/v1', normalizedBase).href;
}

function storageClient(customFetch?: typeof fetch): StorageClient {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new StorageNotConfiguredError();
  const endpoint = resolveStorageEndpoint(supabaseUrl());
  if (customFetch) {
    return new StorageClient(endpoint, buildStorageAuthHeaders(key), customFetch);
  }
  if (!cachedClient || cachedEndpoint !== endpoint || cachedKey !== key) {
    cachedClient = new StorageClient(endpoint, buildStorageAuthHeaders(key));
    cachedEndpoint = endpoint;
    cachedKey = key;
  }
  return cachedClient;
}

export function storageBucket(): string {
  return process.env.SUPABASE_STORAGE_BUCKET || 'workspace-files';
}

async function listFiles(client: StorageClient, bucket: string, prefix: string): Promise<string[]> {
  const files: string[] = [];
  const folders = [trimEndChar(prefix, '/')];
  while (folders.length > 0) {
    const folder = folders.pop() as string;
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.from(bucket).list(folder, { limit: 1000, offset });
      if (error) {
        if (/not found/i.test(error.message)) return files;
        throw error;
      }
      for (const entry of data || []) {
        const path = `${folder}/${entry.name}`;
        if (entry.id) files.push(path);
        else folders.push(path);
      }
      if (!data || data.length < 1000) break;
    }
  }
  return files;
}

export async function deleteFilesWithPrefix(
  prefix: string,
  customFetch?: typeof fetch,
): Promise<number> {
  guardEffect({ kind: 'storage', action: 'delete-prefix' });
  const client = storageClient(customFetch);
  const bucket = storageBucket();
  const files = await listFiles(client, bucket, prefix);
  for (let i = 0; i < files.length; i += 1000) {
    const { error } = await client.from(bucket).remove(files.slice(i, i + 1000));
    if (error) throw error;
  }
  return files.length;
}
