/** Google Drive/rclone configuration, encrypted upload, and retention helpers. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { backupErrorMessage, commandError, hasControlCharacters, MAX_ERROR_OUTPUT, resolveExecutable, runCommand, toolEnvironment, withSafeToolPath } from './drive-backup-utils';
import {
  DAILY_RETENTION,
  MONTHLY_RETENTION,
  backupPeriod,
  evaluateDriveListing,
  planRetention,
  type DriveEvaluationResult,
  type DriveFileEntry,
  type DriveRoot,
  type PayloadKind,
  type RetentionCandidate,
} from './drive-backup-format';

export interface PreparedFile {
  kind: PayloadKind | 'complete';
  plainPath: string;
  encryptedPath: string;
  name: string;
  plainSha256: string;
  encryptedSha256: string;
  bytes: number;
}

interface RcloneSection {
  name: string;
  text: string;
  values: Map<string, string>;
}

function parseRcloneSections(config: string): RcloneSection[] {
  const sections: RcloneSection[] = [];
  let current: RcloneSection | undefined;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (section) {
      current = { name: section[1], text: '', values: new Map() };
      sections.push(current);
      current.text += `${line}\n`;
      continue;
    }
    if (!current) continue;
    current.text += `${line}\n`;
    const trimmed = line.trim();
    const equals = trimmed.indexOf('=');
    if (equals <= 0) continue;
    const key = trimmed.slice(0, equals).trim();
    if (!/^[A-Za-z0-9_]+$/.test(key)) continue;
    current.values.set(key, trimmed.slice(equals + 1).trim());
  }
  return sections;
}

function validateDriveSection(section: RcloneSection): void {
  if (section.values.get('type') !== 'drive') throw new Error('The Drive rclone remote must have type = drive.');
  if (!section.values.get('client_id') || !section.values.get('client_secret')) {
    throw new Error('A dedicated Google OAuth client id and client secret are required; the rclone shared client is not accepted.');
  }
  const allowedScope = 'https://www.googleapis.com/auth/drive.file';
  const parseScopes = (value: string): string[] => value.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
  const configScopes = parseScopes(section.values.get('scope') || '');
  if (configScopes.length !== 1 || !['drive.file', allowedScope].includes(configScopes[0])) {
    throw new Error('Drive authorization must use only the least-privilege drive.file scope; full Drive and drive.readonly are not accepted.');
  }
  let token: Record<string, unknown>;
  try { token = JSON.parse(section.values.get('token') || '') as Record<string, unknown>; } catch {
    throw new Error('Drive rclone token must be OAuth token JSON with a refresh_token.');
  }
  if (typeof token.refresh_token !== 'string' || !token.refresh_token) {
    throw new Error('Drive OAuth token has no refresh_token; authorize a long-lived token instead of an access-only or seven-day token.');
  }
  if (typeof token.scope !== 'string' || !token.scope) {
    throw new Error('Drive OAuth token has no scope; authorize again so the least-privilege scope can be verified.');
  }
  const tokenScopes = parseScopes(token.scope);
  if (tokenScopes.length !== 1 || !['drive.file', allowedScope].includes(tokenScopes[0])) {
    throw new Error('The authorized token does not contain only drive.file scope; authorize it again with the least-privilege scope.');
  }
}

function safeDriveFolder(value: string | undefined): string {
  let folder = (value || 'LedgerFlow backups').trim();
  let start = 0;
  while (folder[start] === '/') start++;
  let end = folder.length;
  while (end > start && folder[end - 1] === '/') end--;
  folder = folder.slice(start, end);
  if (!folder || hasControlCharacters(folder) || folder.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('BACKUP_FOLDER must be a non-empty Drive folder path without dot segments or control characters.');
  }
  return folder;
}

/**
 * Google's token endpoint (and the OAuth Playground) answers with `expires_in`, but rclone reads only
 * `expiry`. Without it rclone treats the one-hour access token as never expiring and the nightly upload
 * fails after an hour, so a token without `expiry` is marked as already expired: rclone then renews it from
 * the refresh token on first use. Anything that is not JSON is passed on for `validateDriveSection` to refuse.
 */
export function rcloneToken(raw: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
  const token = { ...(parsed as Record<string, unknown>) };
  if (typeof token.expiry !== 'string' || !token.expiry) token.expiry = '1970-01-01T00:00:00Z';
  if (typeof token.token_type !== 'string' || !token.token_type) token.token_type = 'Bearer';
  delete token.expires_in;
  return JSON.stringify(token);
}

function renderRcloneSection(name: string, values: Map<string, string>): string {
  for (const [key, value] of values) {
    if (/[\r\n]/.test(value)) throw new Error(`Drive setting ${key} must be a single line.`);
  }
  return [`[${name}]`, ...[...values].map(([key, value]) => `${key} = ${value}`)].join('\n');
}

export async function rcloneEnvironment(env: NodeJS.ProcessEnv, configPath: string): Promise<{ env: NodeJS.ProcessEnv; remote: string }> {
  const folder = safeDriveFolder(env.BACKUP_FOLDER);
  let section: RcloneSection | undefined;
  if (env.RCLONE_DRIVE_CONFIG) {
    const sections = parseRcloneSections(env.RCLONE_DRIVE_CONFIG);
    const requestedName = env.RCLONE_REMOTE_NAME || 'gdrive';
    section = sections.find(item => item.name === requestedName)
      || (!env.RCLONE_REMOTE_NAME && sections.length === 1 ? sections[0] : undefined);
    if (!section) throw new Error(`RCLONE_DRIVE_CONFIG must contain a [${requestedName}] Drive remote.`);
  } else {
    const token = env.RCLONE_DRIVE_TOKEN || '';
    const clientId = env.RCLONE_DRIVE_CLIENT_ID || '';
    const clientSecret = env.RCLONE_DRIVE_CLIENT_SECRET || '';
    if (!token || !clientId || !clientSecret) throw new Error('Set RCLONE_DRIVE_CONFIG, or the dedicated client id, client secret, and refresh-token JSON.');
    const values = new Map([
      ['type', 'drive'], ['client_id', clientId], ['client_secret', clientSecret],
      ['scope', 'drive.file'], ['token', rcloneToken(token)], ['use_trash', 'false'],
    ]);
    // The config file is written from `text`: render the remote, or rclone finds no [gdrive] at all.
    section = { name: 'gdrive', text: renderRcloneSection('gdrive', values), values };
  }
  if (!section) throw new Error('Drive rclone configuration is missing.');
  validateDriveSection(section);
  const lines = section.text.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith(';') && !line.trim().startsWith('#'));
  const config = `${lines.join('\n')}\n`;
  await writeFile(configPath, config, { mode: 0o600, flag: 'wx' });
  return {
    env: toolEnvironment(env, {
      RCLONE_CONFIG: configPath,
      RCLONE_CACHE_DIR: join(dirname(configPath), 'rclone-cache'),
      RCLONE_TMP_DIR: dirname(configPath),
    }),
    remote: `${section.name}:${folder}`,
  };
}

export async function remoteSha256(remote: string, env: NodeJS.ProcessEnv, toolDirectory?: string): Promise<string> {
  const executable = resolveExecutable('rclone', toolDirectory);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, ['cat', remote], { env: withSafeToolPath(env, toolDirectory), stdio: ['ignore', 'pipe', 'pipe'] });
    const hash = createHash('sha256');
    let errors = '';
    let settled = false;
    const finish = (error?: Error, value?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else if (value) resolvePromise(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('rclone cat timed out after 30 minutes'));
    }, 30 * 60_000);
    child.stdout.on('data', (chunk: Buffer) => hash.update(chunk));
    child.stderr.on('data', (chunk: Buffer) => { if (errors.length < MAX_ERROR_OUTPUT) errors += chunk.toString('utf8').slice(0, MAX_ERROR_OUTPUT - errors.length); });
    child.on('error', error => finish(new Error(`Could not start rclone: ${error.message}`)));
    child.on('close', code => {
      if (code === 0) finish(undefined, hash.digest('hex'));
      else finish(commandError('rclone cat', code, errors));
    });
  });
}

export async function listRemoteFiles(remote: string, env: NodeJS.ProcessEnv, allowMissing = false, toolDirectory?: string): Promise<string[]> {
  try {
    const result = await runCommand('rclone', ['lsf', '--recursive', '--files-only', remote], { env, timeoutMs: 120_000, toolDirectory });
    return result.stdout.split('\n').map(line => line.trim()).filter(Boolean);
  } catch (error) {
    if (allowMissing && /not found|does not exist|no such file/i.test(backupErrorMessage(error, env))) return [];
    throw error;
  }
}

async function makeFolderIfAbsent(remote: string, period: string, id: string, env: NodeJS.ProcessEnv): Promise<string> {
  const parent = `${remote}/${period}`;
  await runCommand('rclone', ['mkdir', parent], { env });
  const existing = await runCommand('rclone', ['lsf', '--dirs-only', parent], { env });
  const names = existing.stdout.split('\n').map(line => line.trim().replace(/\/$/, '')).filter(Boolean);
  if (names.includes(id)) throw new Error(`Refusing to overwrite existing backup folder ${id}.`);
  const folder = `${parent}/${id}`;
  await runCommand('rclone', ['mkdir', folder], { env });
  return folder;
}

async function uploadAndHash(local: string, remote: string, expected: string, env: NodeJS.ProcessEnv): Promise<void> {
  // Never overwrite an existing object, even if two runners race to create the
  // same backup id. A pre-existing different object fails the hash check.
  await runCommand('rclone', ['copyto', '--ignore-existing', '--retries', '1', '--low-level-retries', '1', local, remote], { env, timeoutMs: 30 * 60_000 });
  const actual = await remoteSha256(remote, env);
  if (actual !== expected) throw new Error(`Remote checksum mismatch after uploading ${remote.split('/').pop()}.`);
}

async function verifyRemoteFolder(remote: string, period: string, id: string, createdMs: number, env: NodeJS.ProcessEnv): Promise<DriveEvaluationResult> {
  const folder = `${remote}/${period}/${id}`;
  const names = await listRemoteFiles(folder, env);
  const entries: DriveFileEntry[] = [];
  for (const name of names) {
    const path = `${period}/${id}/${name}`;
    entries.push({ path, sha256: await remoteSha256(`${folder}/${name}`, env) });
  }
  const root = /^\d{4}-\d{2}$/.test(period) ? 'monthly' : 'daily';
  return evaluateDriveListing(entries, { nowMs: createdMs + 1000, maxAgeHours: 26, root });
}

export async function uploadCopy(
  remote: string,
  period: string,
  id: string,
  files: PreparedFile[],
  createdMs: number,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const folder = await makeFolderIfAbsent(remote, period, id, env);
  for (const file of files.filter(item => item.kind !== 'complete')) {
    await uploadAndHash(file.encryptedPath, `${folder}/${file.name}`, file.encryptedSha256, env);
  }
  const complete = files.find(item => item.kind === 'complete');
  if (!complete) throw new Error('No encrypted completion receipt was prepared.');
  // The receipt is deliberately last: its presence means all payloads passed
  // local and remote checks, not merely that some bytes arrived.
  await uploadAndHash(complete.encryptedPath, `${folder}/${complete.name}`, complete.encryptedSha256, env);
  const verification = await verifyRemoteFolder(remote, period, id, createdMs, env);
  if (!verification.ok) throw new Error(`Google Drive verification failed for ${id}: ${verification.reason}`);
}

async function verifyCandidateHashes(
  remoteRoot: string,
  rootName: DriveRoot,
  candidate: RetentionCandidate,
  env: NodeJS.ProcessEnv,
  toolDirectory?: string,
): Promise<void> {
  const folder = `${remoteRoot}/${candidate.period}/${candidate.id}`;
  const names = (await listRemoteFiles(folder, env, false, toolDirectory)).map(name => name.replace(/^(?:\.\/)+/, ''));
  const entries: DriveFileEntry[] = names.map(name => ({ path: `${candidate.period}/${candidate.id}/${name}` }));
  const options = {
    nowMs: candidate.createdMs + 1000,
    requireFreshness: false,
    requireChecksums: false,
    root: rootName,
  };
  const structural = evaluateDriveListing(entries, options);
  if (!structural.ok || !structural.candidate || structural.backupId !== candidate.id || structural.candidate.period !== candidate.period) {
    throw new Error(`Retention refused: ${candidate.period}/${candidate.id} is no longer complete and receipt-bound.`);
  }
  for (const file of structural.candidate.files) {
    const entry = entries.find(item => item.path === file.path);
    if (!entry) throw new Error(`Retention refused: ${file.name} disappeared before pruning.`);
    entry.sha256 = await remoteSha256(`${remoteRoot}/${file.path}`, env, toolDirectory);
  }
  const verified = evaluateDriveListing(entries, { ...options, requireChecksums: true });
  if (!verified.ok || verified.backupId !== candidate.id) {
    throw new Error(`Retention refused: remote checksum verification failed for ${candidate.period}/${candidate.id}: ${verified.reason}`);
  }
}

export async function pruneRetention(
  remote: string,
  monthly: boolean,
  currentId: string,
  env: NodeJS.ProcessEnv,
  toolDirectory?: string,
): Promise<{ removed: number; remaining: number; warnings: string[] }> {
  const root = `${remote}/${monthly ? 'monthly' : 'daily'}`;
  const currentPeriod = backupPeriod(currentId, monthly);
  const keep = monthly ? MONTHLY_RETENTION : DAILY_RETENTION;
  const rootName = monthly ? 'monthly' : 'daily';
  const readEntries = async (): Promise<DriveFileEntry[]> => (await listRemoteFiles(root, env, false, toolDirectory)).map(path => ({ path }));

  const before = await readEntries();
  const plan = planRetention(before, monthly, currentId, keep, rootName);
  if (plan.refused) throw new Error(`Retention refused: ${plan.reason}`);
  const current = plan.keep.find(candidate => candidate.id === currentId && candidate.period === currentPeriod);
  if (!current) throw new Error('Retention refused because the new verified backup folder is not complete.');
  // A receipt proves name binding, not that the remote bytes are intact.
  // Verify every group before starting a multi-folder prune, then verify again
  // immediately before each individual deletion.
  await verifyCandidateHashes(root, rootName, current, env, toolDirectory);
  for (const candidate of plan.remove) await verifyCandidateHashes(root, rootName, candidate, env, toolDirectory);

  let removed = 0;
  for (const candidate of plan.remove) {
    // Re-read immediately before every purge. A concurrent writer may have made
    // a folder partial; only a still-complete, still-selected folder is removed.
    const latest = planRetention(await readEntries(), monthly, currentId, keep, rootName);
    if (latest.refused || !latest.remove.some(item => item.id === candidate.id && item.period === candidate.period)) {
      throw new Error(`Retention stopped before removing ${candidate.period}/${candidate.id}; the folder changed.`);
    }
    await verifyCandidateHashes(root, rootName, candidate, env, toolDirectory);
    await runCommand('rclone', ['purge', `${root}/${candidate.period}/${candidate.id}`], { env, toolDirectory });
    removed++;
  }
  const afterPlan = planRetention(await readEntries(), monthly, currentId, keep, rootName);
  if (afterPlan.refused || afterPlan.keep.length > keep || !afterPlan.keep.some(candidate => candidate.id === currentId && candidate.period === currentPeriod)) {
    throw new Error('Retention verification failed after pruning; no success is reported.');
  }
  return { removed, remaining: afterPlan.keep.length, warnings: afterPlan.warnings };
}

export async function encryptFile(recipient: string, input: string, output: string, env: NodeJS.ProcessEnv): Promise<void> {
  await runCommand('age', ['--encrypt', '--recipient', recipient, '--output', output, input], { env });
  const info = await stat(output);
  if (!info.isFile() || info.size === 0) throw new Error('age produced an empty encrypted payload.');
}
