/**
 * On-Drive format for an encrypted LedgerFlow backup.
 *
 * Layout (relative to the configured Drive folder):
 *   daily/YYYY-MM-DD/<backupId>/<four encrypted files>
 *   monthly/YYYY-MM/<backupId>/<the same four encrypted files>
 *
 * Payload and completion names contain SHA-256 hashes of the encrypted bytes.
 * The completion receipt binds all three payload hashes. Remote verification can
 * therefore check ciphertext without the owner's age private identity; only a
 * separate restore drill can prove decryption and recovery.
 */
import { createHash, randomBytes } from 'node:crypto';

export const DRIVE_BACKUP_MODE = 'google-drive' as const;
export const DRIVE_BACKUP_FORMAT_VERSION = 1 as const;
export const DEFAULT_MAX_BACKUP_AGE_HOURS = 26;
export const DAILY_RETENTION = 30;
export const MONTHLY_RETENTION = 13;

// Required application/managed schemas, not exclusions. pg_dump has no schema
// exclusions, so future application schemas are included automatically.
export const REQUIRED_SCHEMAS = [
  'public',
  'private',
  'sandbox',
  'sandbox_read',
  'assistant',
  'auth',
  'storage',
] as const;

export const REQUIRED_TABLES = [
  'public.workspaces',
  'public.members',
  'public.auditLogs',
  'public.transactions',
  'public.journalEntries',
  'public.transaction_lines',
  'auth.users',
  'storage.buckets',
  'storage.objects',
] as const;

export type PayloadKind = 'database' | 'storage' | 'manifest';
export type BackupFileKind = PayloadKind | 'complete';
export const PAYLOAD_KINDS: readonly PayloadKind[] = ['database', 'storage', 'manifest'];

export interface DriveFileEntry {
  path: string;
  /** Actual SHA-256 of the encrypted remote bytes, when verification has run. */
  sha256?: string;
}

export interface DriveCandidateFile {
  kind: BackupFileKind;
  path: string;
  name: string;
  expectedSha256: string;
}

export interface DriveCandidate {
  period: string;
  id: string;
  createdAt: string;
  files: DriveCandidateFile[];
  receipt: string;
}

export interface DriveEvaluationResult {
  ok: boolean;
  mode: typeof DRIVE_BACKUP_MODE;
  pitrEnabled: false;
  walgEnabled: false;
  restoreVerified: false;
  latestBackupAt: string | null;
  latestBackupAgeHours: number | null;
  completedBackupCount: number;
  checksumVerified: boolean;
  backupId: string | null;
  monthlyBackupId?: string | null;
  monthlyChecksumVerified?: boolean;
  reason: string;
  candidate?: DriveCandidate;
  issues: string[];
}

export type DriveRoot = 'daily' | 'monthly';

export interface DriveEvaluationOptions {
  nowMs?: number;
  maxAgeHours?: number;
  /** Production verification leaves this true; false is for structural tests only. */
  requireChecksums?: boolean;
  /** Monthly copies are intentionally old; future timestamps are still rejected. */
  requireFreshness?: boolean;
  /** Entries are relative to this root; an explicit/nested root prefix is invalid. */
  root?: DriveRoot;
}

export interface DriveGroupInspection {
  period: string;
  id: string;
  createdMs: number;
  candidate?: DriveCandidate;
  issues: string[];
}

export interface DriveListingInspection {
  groups: DriveGroupInspection[];
  candidates: DriveCandidate[];
  issues: string[];
  /** Malformed paths that cannot be assigned safely to any backup folder. */
  globalIssues: string[];
}

export interface RetentionCandidate {
  period: string;
  id: string;
  createdMs: number;
}

export interface RetentionPlan {
  keep: RetentionCandidate[];
  remove: RetentionCandidate[];
  warnings: string[];
  refused: boolean;
  reason?: string;
}

const HEX64 = /^[0-9a-f]{64}$/;
const ID_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([a-f0-9]{12})$/;
const DAILY_PERIOD = /^\d{4}-\d{2}-\d{2}$/;
const MONTHLY_PERIOD = /^\d{4}-\d{2}$/;
const EXTENSION: Record<PayloadKind, string> = {
  database: 'dump',
  storage: 'tar',
  manifest: 'json',
};

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Compare strings by UTF-16 code unit, without depending on the host locale. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable JSON used only for the receipt's cryptographic binding. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Receipt numbers must be finite.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort(compareCodeUnits).map(key => {
      if (record[key] === undefined) throw new Error('Receipt object contains undefined values.');
      return `${JSON.stringify(key)}:${canonicalJson(record[key])}`;
    }).join(',')}}`;
  }
  throw new Error('Receipt contains a value that is not JSON.');
}

export function backupIdToMs(id: string): number | null {
  const match = ID_PATTERN.exec(id);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  // Date.parse normalizes some invalid dates; do not accept those names.
  if (new Date(ms).toISOString().replace('.000Z', 'Z') !== iso) return null;
  return ms;
}

export function isValidBackupId(id: string): boolean {
  return backupIdToMs(id) !== null;
}

export function createBackupId(now = new Date(), random = randomBytes(6).toString('hex')): string {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid backup timestamp.');
  if (!/^[a-f0-9]{12}$/.test(random)) throw new Error('Backup random suffix must be 12 lowercase hex characters.');
  const iso = now.toISOString();
  const stamp = iso.replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{3}Z$/, '$1$2$3T$4$5$6Z');
  const id = `${stamp}-${random}`;
  if (!isValidBackupId(id)) throw new Error('Could not create a valid backup id.');
  return id;
}

export function backupPeriod(id: string, monthly = false): string {
  const ms = backupIdToMs(id);
  if (ms === null) throw new Error('Invalid backup id.');
  const iso = new Date(ms).toISOString();
  return monthly ? iso.slice(0, 7) : iso.slice(0, 10);
}

export function payloadName(kind: PayloadKind, id: string, encryptedSha256: string): string {
  if (!isValidBackupId(id)) throw new Error('Invalid backup id.');
  if (!HEX64.test(encryptedSha256)) throw new Error('Payload checksum must be 64 lowercase hex characters.');
  return `${kind}-${id}-${encryptedSha256}.${EXTENSION[kind]}.age`;
}

export function computeReceipt(id: string, hashes: Record<PayloadKind, string>): string {
  if (!isValidBackupId(id)) throw new Error('Invalid backup id.');
  for (const kind of PAYLOAD_KINDS) {
    if (!HEX64.test(hashes[kind])) throw new Error(`Invalid ${kind} checksum.`);
  }
  return sha256Hex(canonicalJson({
    formatVersion: DRIVE_BACKUP_FORMAT_VERSION,
    backupId: id,
    database: hashes.database,
    storage: hashes.storage,
    manifest: hashes.manifest,
  }));
}

export function completeName(id: string, receipt: string, encryptedSha256: string): string {
  if (!isValidBackupId(id) || !HEX64.test(receipt) || !HEX64.test(encryptedSha256)) {
    throw new Error('Invalid completion receipt name.');
  }
  return `complete-${id}-${receipt}-${encryptedSha256}.json.age`;
}

export function parsePayloadName(name: string): { kind: PayloadKind; id: string; sha256: string } | null {
  const match = /^(database|storage|manifest)-(.+)-([0-9a-f]{64})\.(dump|tar|json)\.age$/.exec(name);
  if (!match) return null;
  const kind = match[1] as PayloadKind;
  const id = match[2];
  const sha256 = match[3];
  if (!isValidBackupId(id) || match[4] !== EXTENSION[kind]) return null;
  return { kind, id, sha256 };
}

export function parseCompleteName(name: string): { id: string; receipt: string; sha256: string } | null {
  const match = /^complete-(.+)-([0-9a-f]{64})-([0-9a-f]{64})\.json\.age$/.exec(name);
  if (!match || !isValidBackupId(match[1])) return null;
  return { id: match[1], receipt: match[2], sha256: match[3] };
}

export interface ParsedDrivePath {
  period: string;
  id: string;
  name: string;
  root?: 'daily' | 'monthly';
  file: ReturnType<typeof parsePayloadName> | ReturnType<typeof parseCompleteName>;
}

interface NormalizedDrivePath {
  root?: 'daily' | 'monthly';
  period: string;
  id: string;
  name: string;
  parts: string[];
}

function normalizeDrivePath(path: string): NormalizedDrivePath | null {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.includes('\\') || path.startsWith('/')) return null;
  const clean = path.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
  if (!clean) return null;
  const rawParts = clean.split('/');
  let root: 'daily' | 'monthly' | undefined;
  if (rawParts[0] === 'daily' || rawParts[0] === 'monthly') root = rawParts.shift() as 'daily' | 'monthly';
  // A malformed path can still be associated with its folder for fail-closed
  // inspection. Keep the first two segments when they are present.
  if (rawParts.length < 2) return null;
  const [period = '', id = ''] = rawParts;
  const name = rawParts.slice(2).join('/');
  if (!period || !id || rawParts.some(part => !part || part === '.' || part === '..')) return null;
  return { root, period, id, name, parts: rawParts };
}

/** Parse a path relative to daily/monthly, or an explicitly rooted path. */
export function parseDrivePath(path: string): ParsedDrivePath | null {
  const normalized = normalizeDrivePath(path);
  if (!normalized || normalized.parts.length !== 3) return null;
  const { root, period, id, name } = normalized;
  if (!DAILY_PERIOD.test(period) && !MONTHLY_PERIOD.test(period)) return null;
  const file = parsePayloadName(name) || parseCompleteName(name);
  if (!file || file.id !== id) return null;
  if (root && ((DAILY_PERIOD.test(period) && root !== 'daily') || (MONTHLY_PERIOD.test(period) && root !== 'monthly'))) return null;
  return { period, id, name, root, file };
}

function ageHoursFor(createdMs: number, nowMs: number): number {
  return (nowMs - createdMs) / 3_600_000;
}

interface Group {
  period: string;
  id: string;
  createdMs: number;
  monthly: boolean;
  payloads: Map<PayloadKind, DriveFileEntry[]>;
  complete: DriveFileEntry[];
  invalid: boolean;
  issues: string[];
}

function groupLabel(group: Pick<Group, 'period' | 'id'>): string {
  return `${group.period}/${group.id}`;
}

function makeGroup(period: string, id: string): Group | null {
  const createdMs = backupIdToMs(id);
  if (createdMs === null) return null;
  const monthly = MONTHLY_PERIOD.test(period) && !DAILY_PERIOD.test(period);
  const daily = DAILY_PERIOD.test(period);
  if (!monthly && !daily) return null;
  const expected = backupPeriod(id, monthly);
  const group: Group = { period, id, createdMs, monthly, payloads: new Map(), complete: [], invalid: period !== expected, issues: [] };
  if (period !== expected) group.issues.push(`Period ${period} does not match backup id ${id}.`);
  return group;
}

function collectGroup(entries: readonly DriveFileEntry[], group: Group): void {
  for (const entry of entries) {
    const normalized = normalizeDrivePath(entry.path);
    if (!normalized || normalized.period !== group.period || normalized.id !== group.id || normalized.parts.length !== 3) {
      group.invalid = true;
      group.issues.push(`Malformed or mismatched file path in ${groupLabel(group)}.`);
      continue;
    }
    const expectedRoot = group.monthly ? 'monthly' : 'daily';
    if (normalized.root && normalized.root !== expectedRoot) {
      group.invalid = true;
      group.issues.push(`Wrong daily/monthly root in ${entry.path}.`);
      continue;
    }
    const name = normalized.name;
    const payload = parsePayloadName(name);
    const complete = parseCompleteName(name);
    if (!payload && !complete) {
      group.invalid = true;
      group.issues.push(`Unknown file ${name} in ${groupLabel(group)}.`);
      continue;
    }
    if ((payload && payload.id !== group.id) || (complete && complete.id !== group.id)) {
      group.invalid = true;
      group.issues.push(`File id does not match folder in ${groupLabel(group)}.`);
      continue;
    }
    if (payload) {
      const list = group.payloads.get(payload.kind) || [];
      list.push(entry);
      group.payloads.set(payload.kind, list);
    } else {
      group.complete.push(entry);
    }
  }
}

function candidateForGroup(group: Group): { candidate?: DriveCandidate; issues: string[] } {
  const issues = [...group.issues];
  for (const kind of PAYLOAD_KINDS) {
    const count = group.payloads.get(kind)?.length || 0;
    if (count !== 1) {
      group.invalid = true;
      issues.push(`Expected one ${kind} payload in ${groupLabel(group)}, found ${count}.`);
    }
  }
  if (group.complete.length !== 1) {
    group.invalid = true;
    issues.push(`Expected one completion receipt in ${groupLabel(group)}, found ${group.complete.length}.`);
  }
  if (group.invalid || issues.length > 0) return { issues };
  const files: DriveCandidateFile[] = [];
  const hashes = {} as Record<PayloadKind, string>;
  for (const kind of PAYLOAD_KINDS) {
    const entry = group.payloads.get(kind)![0];
    const parsed = parsePayloadName(entry.path.split('/').pop()!)!;
    hashes[kind] = parsed.sha256;
    files.push({ kind, path: entry.path, name: entry.path.split('/').pop()!, expectedSha256: parsed.sha256 });
  }
  const completeEntry = group.complete[0];
  const complete = parseCompleteName(completeEntry.path.split('/').pop()!)!;
  const receipt = computeReceipt(group.id, hashes);
  if (complete.receipt !== receipt) {
    return { issues: [`Completion receipt does not bind the payload hashes in ${groupLabel(group)}.`] };
  }
  files.push({ kind: 'complete', path: completeEntry.path, name: completeEntry.path.split('/').pop()!, expectedSha256: complete.sha256 });
  return {
    candidate: {
      period: group.period,
      id: group.id,
      createdAt: new Date(group.createdMs).toISOString(),
      files,
      receipt,
    },
    issues: [],
  };
}

function failure(
  reason: string,
  issues: string[],
  completedBackupCount: number,
  candidate?: DriveCandidate,
  latestBackupAt: string | null = null,
  latestBackupAgeHours: number | null = null,
  checksumVerified = false,
): DriveEvaluationResult {
  return {
    ok: false,
    mode: DRIVE_BACKUP_MODE,
    pitrEnabled: false,
    walgEnabled: false,
    restoreVerified: false,
    latestBackupAt,
    latestBackupAgeHours,
    completedBackupCount,
    checksumVerified,
    backupId: candidate?.id || null,
    reason,
    candidate,
    issues,
  };
}

/**
 * Inspect every listing entry. Unknown, nested, malformed, duplicate, partial,
 * and wrong-root files are never silently ignored. Retention uses the valid
 * candidates from this same inspection and leaves every invalid folder alone.
 */
export function inspectDriveListing(
  entries: readonly DriveFileEntry[],
  options: { root?: DriveRoot } = {},
): DriveListingInspection {
  const groups = new Map<string, { group: Group; entries: DriveFileEntry[] }>();
  const globalIssues: string[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry.path !== 'string') {
      globalIssues.push('Malformed Drive listing entry.');
      continue;
    }
    const normalized = normalizeDrivePath(entry.path);
    if (!normalized) {
      globalIssues.push(`Malformed Drive path: ${entry.path}.`);
      continue;
    }
    const { period, id } = normalized;
    if (options.root) {
      const expectedPeriod = options.root === 'daily' ? DAILY_PERIOD : MONTHLY_PERIOD;
      // Remote rclone listings are relative to the selected root. A root prefix
      // here would therefore be a nested directory, not the root itself.
      if (normalized.root || !expectedPeriod.test(period)) {
        globalIssues.push(`Path ${entry.path} is not relative to the ${options.root} backup root.`);
        continue;
      }
    }
    const group = makeGroup(period, id);
    if (!group) {
      globalIssues.push(`Invalid backup folder in ${entry.path}.`);
      continue;
    }
    const key = `${period}/${id}`;
    const existing = groups.get(key);
    if (existing) existing.entries.push(entry);
    else groups.set(key, { group, entries: [entry] });
  }

  const inspected: DriveGroupInspection[] = [];
  const candidates: DriveCandidate[] = [];
  const issues = [...globalIssues];
  for (const { group, entries: groupEntries } of groups.values()) {
    collectGroup(groupEntries, group);
    const result = candidateForGroup(group);
    if (result.candidate) candidates.push(result.candidate);
    issues.push(...result.issues);
    inspected.push({ period: group.period, id: group.id, createdMs: group.createdMs, candidate: result.candidate, issues: result.issues });
  }
  inspected.sort((a, b) => b.createdMs - a.createdMs || compareCodeUnits(b.period, a.period) || compareCodeUnits(b.id, a.id));
  candidates.sort((a, b) => backupIdToMs(b.id)! - backupIdToMs(a.id)! || compareCodeUnits(b.id, a.id));
  return { groups: inspected, candidates, issues, globalIssues };
}

/**
 * Evaluate a recursive daily (or monthly) rclone listing. Any malformed or
 * partial backup folder fails closed. Remote hashes are required for the newest
 * candidate in production mode.
 */
export function evaluateDriveListing(
  entries: readonly DriveFileEntry[],
  options: DriveEvaluationOptions = {},
): DriveEvaluationResult {
  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) {
    return failure('Invalid verification timestamp; refusing to evaluate backup freshness.', ['nowMs must be finite.'], 0);
  }
  const configuredMaxAge = options.maxAgeHours ?? DEFAULT_MAX_BACKUP_AGE_HOURS;
  if (!Number.isFinite(configuredMaxAge) || configuredMaxAge <= 0) {
    return failure('Invalid maximum backup age; refusing to fall back to a different freshness window.', ['maxAgeHours must be finite and greater than zero.'], 0);
  }
  const maxAgeHours = configuredMaxAge;
  const requireChecksums = options.requireChecksums !== false;
  const requireFreshness = options.requireFreshness !== false;
  const inspection = inspectDriveListing(entries, { root: options.root });
  const groups = inspection.groups;

  if (groups.length === 0 && inspection.issues.length > 0) {
    return failure(`Google Drive backup listing contains malformed or incomplete folders: ${inspection.issues[0]}`, inspection.issues, 0);
  }
  if (groups.length === 0) {
    return failure('No Google Drive backup folders were found.', inspection.issues, 0);
  }

  const newest = groups[0];
  const latestBackupAt = new Date(newest.createdMs).toISOString();
  const ageHours = ageHoursFor(newest.createdMs, nowMs);
  const latestBackupAgeHours = Number(ageHours.toFixed(2));
  const candidate = newest.candidate;
  const completedBackupCount = inspection.candidates.length;

  if (inspection.issues.length > 0) {
    return failure(`Google Drive backup listing contains malformed or incomplete folders: ${inspection.issues[0]}`, inspection.issues, completedBackupCount, candidate, latestBackupAt, latestBackupAgeHours);
  }
  if (!candidate) {
    return failure(`Google Drive backup ${newest.id} is incomplete.`, inspection.issues, completedBackupCount, undefined, latestBackupAt, latestBackupAgeHours);
  }
  if (ageHours < -1) {
    return failure(`Google Drive backup ${newest.id} has a timestamp too far in the future; check the clock. Supabase PITR is not enabled.`, inspection.issues, completedBackupCount, candidate, latestBackupAt, latestBackupAgeHours);
  }
  if (requireFreshness && ageHours > maxAgeHours) {
    return failure(`Latest complete Google Drive backup is ${ageHours.toFixed(2)}h old, exceeding the ${maxAgeHours}h threshold. Supabase PITR is not enabled.`, inspection.issues, completedBackupCount, candidate, latestBackupAt, latestBackupAgeHours);
  }

  let checksumVerified = false;
  if (requireChecksums) {
    const byPath = new Map(entries.map(entry => [entry.path, entry]));
    for (const file of candidate.files) {
      const entry = byPath.get(file.path);
      if (!entry?.sha256 || !HEX64.test(entry.sha256)) {
        return failure(`Remote SHA-256 verification has not completed for ${file.name}.`, inspection.issues, completedBackupCount, candidate, latestBackupAt, latestBackupAgeHours);
      }
      if (entry.sha256 !== file.expectedSha256) {
        return failure(`Remote SHA-256 checksum mismatch for ${file.name}.`, inspection.issues, completedBackupCount, candidate, latestBackupAt, latestBackupAgeHours, false);
      }
    }
    checksumVerified = true;
  }

  return {
    ok: true,
    mode: DRIVE_BACKUP_MODE,
    pitrEnabled: false,
    walgEnabled: false,
    restoreVerified: false,
    latestBackupAt,
    latestBackupAgeHours,
    completedBackupCount,
    checksumVerified,
    backupId: newest.id,
    reason: checksumVerified
      ? `Fresh complete Google Drive backup ${newest.id}; every remote SHA-256 checksum matches. Supabase PITR is not enabled or implied.`
      : `Google Drive backup ${newest.id} is structurally complete and fresh, but remote checksum verification has not run. Supabase PITR is not enabled.`,
    candidate,
    issues: inspection.issues,
  };
}

/** Select only structurally complete, receipt-bound groups for retention. */
export function retentionCandidates(entries: readonly DriveFileEntry[], monthly = false, root?: DriveRoot): RetentionCandidate[] {
  const inspection = inspectDriveListing(entries, { root });
  return inspection.candidates
    .filter(candidate => MONTHLY_PERIOD.test(candidate.period) === monthly)
    .map(candidate => ({ period: candidate.period, id: candidate.id, createdMs: backupIdToMs(candidate.id)! }))
    .sort((a, b) => b.createdMs - a.createdMs || compareCodeUnits(b.id, a.id));
}

/**
 * Plan retention without deleting malformed/partial/unknown folders. The current
 * verified backup must be in the retained set; otherwise pruning is refused.
 */
export function planRetention(
  entries: readonly DriveFileEntry[],
  monthly: boolean,
  currentId: string,
  keep = monthly ? MONTHLY_RETENTION : DAILY_RETENTION,
  root?: DriveRoot,
): RetentionPlan {
  const inspection = inspectDriveListing(entries, { root });
  const candidates = retentionCandidates(entries, monthly, root);
  const retained = candidates.slice(0, keep);
  const current = retained.find(candidate => candidate.id === currentId);
  const warnings = inspection.groups
    .filter(group => !group.candidate)
    .map(group => `${group.period}/${group.id}: ${group.issues[0] || 'incomplete folder'}`);
  if (inspection.globalIssues.length > 0) {
    return {
      keep: retained,
      remove: [],
      warnings,
      refused: true,
      reason: 'Retention refused because the listing contains malformed paths outside a recognizable backup folder.',
    };
  }
  if (!current) {
    return {
      keep: retained,
      remove: [],
      warnings,
      refused: true,
      reason: 'The new verified backup is not in the retained set; another run may be active.',
    };
  }
  return {
    keep: retained,
    remove: candidates.slice(keep).filter(candidate => candidate.id !== currentId),
    warnings,
    refused: false,
  };
}

/** A monthly copy is due once a daily backup exists in the current UTC month. */
export function monthlyBackupDue(nowMs: number, dailyCandidate?: DriveCandidate): boolean {
  const now = new Date(nowMs);
  if (!Number.isFinite(now.getTime())) return false;
  const currentMonth = now.toISOString().slice(0, 7);
  return now.getUTCDate() === 1 || dailyCandidate?.createdAt.slice(0, 7) === currentMonth;
}

export function monthlyCandidateMatches(candidate: DriveCandidate | undefined, nowMs: number): boolean {
  const now = new Date(nowMs);
  if (!candidate || !Number.isFinite(now.getTime())) return false;
  const currentMonth = now.toISOString().slice(0, 7);
  return candidate.period === currentMonth && backupPeriod(candidate.id, true) === currentMonth;
}
