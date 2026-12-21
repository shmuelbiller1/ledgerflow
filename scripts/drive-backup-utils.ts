/** Shared subprocess, environment, and redaction primitives for Drive backup/restore. */
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const MAX_COMMAND_OUTPUT = 64 * 1024 * 1024;
export const MAX_ERROR_OUTPUT = 4096;

// Do not let an inherited PATH choose which executable a backup runs. Tests
// can explicitly supply one directory for fake tools; production callers do not.
const FIXED_TOOL_DIRECTORIES = ['/usr/local/bin', '/usr/bin', '/bin', '/opt/homebrew/bin'] as const;
const FIXED_TOOL_PATH = FIXED_TOOL_DIRECTORIES.join(':');

function checkedToolDirectory(directory: string | undefined): string | undefined {
  if (directory === undefined) return undefined;
  if (!isAbsolute(directory) || hasControlCharacters(directory) || directory.includes(':')) {
    throw new Error('The fixture tool directory must be one absolute, control-character-free directory.');
  }
  return directory;
}

export function withSafeToolPath(env: NodeJS.ProcessEnv, toolDirectory?: string): NodeJS.ProcessEnv {
  const fixtureDirectory = checkedToolDirectory(toolDirectory);
  return { ...env, PATH: fixtureDirectory ? `${fixtureDirectory}:${FIXED_TOOL_PATH}` : FIXED_TOOL_PATH };
}

export function resolveExecutable(command: string, toolDirectory?: string): string {
  if (isAbsolute(command)) {
    try {
      accessSync(command, constants.X_OK);
      return command;
    } catch {
      throw new Error(`Executable is not available: ${command}`);
    }
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(command)) throw new Error(`Invalid executable name: ${command}`);
  const fixtureDirectory = checkedToolDirectory(toolDirectory);
  const directories = fixtureDirectory ? [fixtureDirectory, ...FIXED_TOOL_DIRECTORIES] : FIXED_TOOL_DIRECTORIES;
  for (const directory of directories) {
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next fixed location.
    }
  }
  throw new Error(`${command} is not installed in a fixed executable directory.`);
}

const SECRET_ENV_KEYS = [
  'BACKUP_DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'RCLONE_DRIVE_CONFIG',
  'RCLONE_DRIVE_TOKEN',
  'RCLONE_DRIVE_CLIENT_SECRET',
  'BACKUP_ALERT_WEBHOOK_URL',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_MANAGEMENT_API_BASE',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_DB_PASSWORD',
  'RESTORE_ADMIN_DATABASE_URL',
  'RESTORE_STORAGE_URL',
  'RESTORE_STORAGE_SERVICE_ROLE_KEY',
  'PGPASSWORD',
] as const;

export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  /** Explicit fake-tool directory for credential-free tests only. */
  toolDirectory?: string;
}

export function commandError(command: string, code: number | null, stderr: string): Error {
  const detail = stderr.trim().slice(0, MAX_ERROR_OUTPUT);
  return new Error(`${command} exited with status ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`);
}

/** Run a fixed executable with an argument array; never invoke a shell with secrets. */
export function runCommand(command: string, args: readonly string[], options: RunOptions = {}): Promise<CommandResult> {
  return new Promise((resolvePromise, reject) => {
    let executable: string;
    try {
      executable = resolveExecutable(command, options.toolDirectory);
    } catch (error) {
      reject(error);
      return;
    }
    const child = spawn(executable, [...args], {
      env: withSafeToolPath(options.env || process.env, options.toolDirectory),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 30 * 60_000;
    const timer = timeoutMs > 0 ? setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs) : null;
    const finish = (error?: Error, result?: CommandResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else if (result) resolvePromise(result);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_COMMAND_OUTPUT) stdout += chunk.toString('utf8').slice(0, MAX_COMMAND_OUTPUT - stdout.length);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_ERROR_OUTPUT) stderr += chunk.toString('utf8').slice(0, MAX_ERROR_OUTPUT - stderr.length);
    });
    child.on('error', error => finish(new Error(`Could not start ${command}: ${error.message}`)));
    child.on('close', code => {
      if (code === 0) finish(undefined, { stdout, stderr });
      else finish(commandError(command, code, stderr));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
  });
}

export function redact(message: string, env: NodeJS.ProcessEnv = process.env): string {
  let safe = message;
  for (const key of SECRET_ENV_KEYS) {
    const value = env[key];
    if (!value) continue;
    for (const variant of new Set([value, encodeURIComponent(value)])) {
      if (variant.length > 0) safe = safe.split(variant).join('[redacted]');
    }
  }
  // Provider errors can contain credentials independently of this process's
  // environment. Redact the common shapes as well as exact environment values.
  safe = safe.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted database URL]');
  safe = safe.replace(/\bhttps?:\/\/[^\s]+/gi, '[redacted URL]');
  safe = safe.replace(/\bsbp_[A-Za-z0-9_-]+/g, '[redacted]');
  safe = safe.replace(/\bAGE-SECRET-KEY-1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+/gi, '[redacted]');
  safe = safe.replace(/\bage1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}/gi, '[redacted]');
  safe = safe.replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');
  safe = safe.replace(/(["']?\b(?:password|passwd|client_secret|access_token|refresh_token|api_key|apikey|service_role_key|authorization)\b["']?\s*[:=]\s*["']?)[^"'\s,;}]+/gi, '$1[redacted]');
  return safe.slice(0, 1600);
}

export function backupErrorMessage(error: unknown, env: NodeJS.ProcessEnv = process.env): string {
  return redact(error instanceof Error ? error.message : String(error), env);
}

export function isDriveQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /quota|storage (?:is )?(?:full|exceeded)|insufficient (?:storage|space)|out of space|\b507\b|upload (?:daily )?limit/i.test(message);
}

const TOOL_ENV_KEYS = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SYSTEMROOT', 'WINDIR',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
] as const;

/** Pass only the environment external tools need; never forward backup secrets. */
export function toolEnvironment(
  base: NodeJS.ProcessEnv = process.env,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of TOOL_ENV_KEYS) if (base[key] !== undefined) env[key] = base[key];
  return { ...env, ...extra };
}


export function psqlArgs(): string[] {
  return ['--no-psqlrc', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'];
}
