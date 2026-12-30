import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { SecurityService } from '../../services/securityService';
import { ALL_STOPPED, automationStopped, booksAtRest } from '../../lib/scheduledWork';
import { ANY_EMAIL, replaceEmails } from '../../lib/replaceEmails';

/**
 * F-24 queue operations. PostgreSQL uses one short transaction per claim with
 * `FOR UPDATE SKIP LOCKED`; the in-memory test database uses one serializable transaction.
 *
 * Two-level idempotency: a unique scoped key `(workspaceId, kind, idempotencyKey)` plus
 * `payloadHash`, and leases fenced by `leaseToken`. A worker that lost its lease gets no row back
 * from a heartbeat or completion and stops before writing another chunk.
 */

export type BackgroundJobStatus = 'queued' | 'running' | 'succeeded' | 'failed_retryable' | 'dead_letter' | 'cancelled';

export interface BackgroundJobProgress {
  phase?: string;
  processed?: number;
  total?: number;
  prepared?: number;
  skippedDuplicates?: number;
  failed?: number;
  checkpointRow?: number;
  steps?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BackgroundJobRecord {
  id: string;
  workspaceId: string;
  kind: string;
  status: BackgroundJobStatus;
  idempotencyKey: string;
  payloadHash: string;
  payload: Record<string, unknown>;
  actorUid: string;
  attempt: number;
  maxAttempts: number;
  nextRunAt: string;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  workerId?: string | null;
  progress: BackgroundJobProgress;
  lastError?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  cancelRequestedAt?: string | null;
  retainUntil?: string | null;
  resultSummary?: Record<string, unknown> | null;
}

export class BackgroundJobConflict extends Error {
  readonly status = 409;
  readonly code = 'IDEMPOTENCY_CONFLICT';
  constructor(message = 'That request key was already used with different input.') {
    super(message);
    this.name = 'BackgroundJobConflict';
  }
}

/** Work the nightly round started, not a person: it waits while the owner stopped automatic work. */
export const NIGHT_KEY = 'scheduled:';
export const startedByNight = (job: Pick<BackgroundJobRecord, 'idempotencyKey'>) => job.idempotencyKey.startsWith(NIGHT_KEY);

export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_LEASE_SECONDS = 120;
const RETRY_BASE_MS = 2_000;
// Bounded early retries: all five default attempts fit inside one serverless drain (see #1470 D09).
const RETRY_CAP_MS = 8_000;

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort((a, b) => a.localeCompare(b))) {
      if (input[key] !== undefined) out[key] = canonicalJson(input[key]);
    }
    return out;
  }
  return value;
}

export function backgroundJobPayloadHash(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalJson(payload))).digest('hex');
}

export function backgroundJobDocId(workspaceId: string, kind: string, idempotencyKey: string): string {
  const hash = crypto.createHash('sha256').update(`${workspaceId.trim()}\u001f${kind}\u001f${idempotencyKey.trim()}`).digest('hex').slice(0, 40);
  return `bgjob_${hash}`;
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

function isLivePg(db: Firestore): boolean {
  if (db.sandboxId) return false;
  const candidate = db as unknown as { tableSource?: unknown; pool?: { query?: unknown } };
  return typeof candidate.tableSource === 'function' && typeof candidate.pool?.query === 'function';
}

function asJob(data: unknown): BackgroundJobRecord | null {
  if (!data || typeof data !== 'object') return null;
  return data as BackgroundJobRecord;
}

export function redactJobError(error: unknown): { code: string; message: string } {
  const raw = error as { code?: unknown; name?: unknown; message?: unknown } | undefined;
  const code = String(raw?.code || raw?.name || 'JOB_FAILED').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 60);
  const scrubbed = SecurityService.scrubPII(String(raw?.message || error || 'The job failed.'))
    .replace(/Bearer\s+\S+/gi, 'Bearer [masked]');
  const message = replaceEmails(scrubbed, ANY_EMAIL, () => '[email]').slice(0, 300);
  return { code, message };
}

export function isPermanentFailure(error: unknown): boolean {
  const raw = error as { code?: unknown; status?: unknown; statusCode?: unknown; name?: unknown; message?: unknown } | undefined;
  const code = String(raw?.code || '').toUpperCase();
  const status = Number(raw?.status ?? raw?.statusCode ?? 0);
  if (raw?.name === 'PostingInputError' || raw?.name === 'StoredFileRefused' || raw?.name === 'BackgroundJobConflict') return true;
  if (['POSTINGINPUTERROR', 'PERIOD_LOCKED', 'ROLE_REVOKED', 'INVALID_INPUT', 'NOT_FOUND', 'SOURCE_NOT_ALLOWED', 'CONNECTION_DISCONNECTED', 'CONNECTION_UNAVAILABLE', 'CONNECTION_REAUTH_REQUIRED', 'LINK_TARGET_NOT_FOUND', 'NOT_A_FILE', 'NOT_UPLOADER', 'AI_BUDGET_EXPIRED'].includes(code)) return true;
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409 || status === 422) return true;
  const message = String(raw?.message || '');
  return /missing source document|role revoked|not a member|closed period|period.*locked|invalid input|not in the selected workspace|not in this workspace/i.test(message);
}

function retryDelayMs(attempt: number): number {
  return Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt)) + crypto.randomInt(0, 1000);
}

export async function getBackgroundJob(db: Firestore, jobId: string): Promise<BackgroundJobRecord | null> {
  const snap = await db.collection('backgroundJobs').doc(jobId).get();
  return asJob(snap.data());
}

export async function findBackgroundJobByKey(
  db: Firestore,
  input: { workspaceId: string; kind: string; idempotencyKey: string },
): Promise<BackgroundJobRecord | null> {
  return getBackgroundJob(db, backgroundJobDocId(input.workspaceId, input.kind, input.idempotencyKey));
}

export async function enqueueBackgroundJob(
  db: Firestore,
  input: {
    workspaceId: string;
    kind: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    actorUid: string;
    maxAttempts?: number;
    now?: Date;
    /** Create the owning record in the same transaction; a throw rolls the job row back too. */
    onCreate?: (tx: Transaction, job: BackgroundJobRecord) => Promise<void> | void;
  },
): Promise<{ job: BackgroundJobRecord; created: boolean }> {
  if (db.sandboxId) throw new Error('Background jobs require the live database');
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const payloadHash = backgroundJobPayloadHash(input.payload);
  const id = backgroundJobDocId(input.workspaceId, input.kind, input.idempotencyKey);
  const maxAttempts = Math.max(1, Math.min(10, Math.trunc(input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)));

  return db.runTransaction(async tx => {
    const ref = db.collection('backgroundJobs').doc(id);
    const snap = await tx.get(ref);
    const existing = asJob(snap.data());
    if (existing) {
      if (existing.workspaceId === input.workspaceId && existing.kind === input.kind && existing.payloadHash === payloadHash) {
        return { job: existing, created: false };
      }
      throw new BackgroundJobConflict();
    }
    const job: BackgroundJobRecord = {
      id,
      workspaceId: input.workspaceId,
      kind: input.kind,
      status: 'queued',
      idempotencyKey: input.idempotencyKey,
      payloadHash,
      payload: input.payload,
      actorUid: input.actorUid,
      attempt: 0,
      maxAttempts,
      nextRunAt: nowIso,
      leaseToken: null,
      leaseExpiresAt: null,
      workerId: null,
      progress: { phase: 'queued', processed: 0, total: 0, prepared: 0, skippedDuplicates: 0, failed: 0, steps: {} },
      lastError: null,
      lastErrorCode: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      completedAt: null,
      cancelRequestedAt: null,
      retainUntil: null,
      resultSummary: null,
    };
    if (input.onCreate) await input.onCreate(tx, job);
    tx.set(ref, job);
    return { job, created: true };
  });
}

/** Mark expired leases at their attempt cap as dead letters before a claim pass; a pass for one company leaves the others alone. */
export async function recoverExpiredBackgroundJobs(db: Firestore, now = new Date(), workspaceId?: string): Promise<number> {
  const nowIso = now.toISOString();
  if (isLivePg(db)) {
    const res = await db.pool.query(
      `update ${db.tableSource('backgroundJobs')}
          set data = data || jsonb_build_object(
            'status', 'dead_letter',
            'lastErrorCode', 'LEASE_EXPIRED',
            'lastError', 'The worker stopped after the last allowed attempt.',
            'leaseToken', null,
            'leaseExpiresAt', null,
            'updatedAt', $2::text,
            'completedAt', $2::text,
            'retainUntil', $3::text
          ), updated_at = now()
        where status = 'running' and lease_expires_at <= $1 and attempt >= max_attempts${workspaceId ? ' and workspace_id = $4' : ''}`,
      [nowIso, nowIso, addDays(nowIso, 90), ...(workspaceId ? [workspaceId] : [])],
    );
    return res.rowCount ?? 0;
  }
  const running = workspaceId
    ? db.collection('backgroundJobs').where('workspaceId', '==', workspaceId).where('status', '==', 'running')
    : db.collection('backgroundJobs').where('status', '==', 'running');
  const snap = await running.get();
  let recovered = 0;
  for (const doc of snap.docs) {
    const job = asJob(doc.data());
    if (!job || (workspaceId && job.workspaceId !== workspaceId) || !job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) > now.getTime() || job.attempt < job.maxAttempts) continue;
    await doc.ref.update({
      ...job,
      status: 'dead_letter',
      lastErrorCode: 'LEASE_EXPIRED',
      lastError: 'The worker stopped after the last allowed attempt.',
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: nowIso,
      completedAt: nowIso,
      retainUntil: addDays(nowIso, 90),
    });
    recovered++;
  }
  return recovered;
}

export async function claimBackgroundJobs(
  db: Firestore,
  input: { workerId: string; limit?: number; now?: Date; leaseSeconds?: number; kind?: string; workspaceId?: string },
): Promise<BackgroundJobRecord[]> {
  if (db.sandboxId) throw new Error('Background jobs require the live database');
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseSeconds = Math.max(5, Math.min(600, Math.trunc(input.leaseSeconds ?? DEFAULT_LEASE_SECONDS)));
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
  const limit = Math.max(1, Math.min(25, Math.trunc(input.limit ?? 1)));
  const tokenFor = () => `joblease_${crypto.randomUUID().replace(/-/g, '')}`;

  if (isLivePg(db)) {
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      const conditions = [
        `(((status in ('queued', 'failed_retryable')) and next_run_at <= $1)
           or (status = 'running' and lease_expires_at <= $1 and attempt < max_attempts))`,
        // a stopped owner pauses only the nightly round's own jobs; books at rest claim nothing at
        // all (`pausedByOwner` still re-checks after a claim, for a workspace frozen mid-run)
        `not exists (select 1 from ${db.tableSource('workspaces')} books
           where books.id = ${db.tableSource('backgroundJobs')}.workspace_id and (
             (starts_with(${db.tableSource('backgroundJobs')}.data->>'idempotencyKey', $2) and books.data#>>$3 = 'true')
             or coalesce(books.data->>'deletedAt', '') not in ('', 'null')
             or books.data->>'status' = 'pending_deletion'
             or coalesce(books.data->>'movedTo', '') not in ('', 'null')
             or books.data->>'concurrentUserLimit' = '0'))`,
      ];
      const params: unknown[] = [nowIso, NIGHT_KEY, ['scheduledWorkflows', ALL_STOPPED, 'enabled']];
      if (input.kind) {
        params.push(input.kind);
        conditions.push(`kind = $${params.length}`);
      }
      if (input.workspaceId) {
        params.push(input.workspaceId);
        conditions.push(`workspace_id = $${params.length}`);
      }
      params.push(limit);
      const selected = await client.query<{ id: string; data: BackgroundJobRecord }>(
        `select id, data from ${db.tableSource('backgroundJobs')}
          where ${conditions.join(' and ')}
          order by next_run_at asc nulls first, created_at asc
          limit $${params.length}
          for update skip locked`,
        params,
      );
      const claimed: BackgroundJobRecord[] = [];
      for (const row of selected.rows) {
        const current = asJob(row.data);
        if (!current) continue;
        const updated: BackgroundJobRecord = {
          ...current,
          status: 'running',
          attempt: current.attempt + 1,
          leaseToken: tokenFor(),
          leaseExpiresAt,
          workerId: input.workerId,
          startedAt: current.startedAt || nowIso,
          updatedAt: nowIso,
          lastError: null,
          lastErrorCode: null,
        };
        await client.query(
          `update ${db.tableSource('backgroundJobs')} set data = $2::jsonb, updated_at = now() where id = $1`,
          [row.id, JSON.stringify(updated)],
        );
        claimed.push(updated);
      }
      await client.query('commit');
      return claimed;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // In-memory test database: one serializable transaction; Firestore requires reads before writes.
  return db.runTransaction(async tx => {
    const snap = await db.collection('backgroundJobs').get();
    const workspaces = (await db.collection('workspaces').get()).docs.map(doc => ({ ...doc.data(), id: doc.id }));
    const workspaceById = new Map(workspaces.map(ws => [String(ws.id), ws]));
    const candidates = snap.docs
      .map(doc => ({ ref: doc.ref, job: asJob(doc.data()) }))
      .filter((entry): entry is { ref: typeof entry.ref; job: BackgroundJobRecord } => Boolean(entry.job))
      .filter(({ job }) => {
        const ws = workspaceById.get(job.workspaceId);
        if (booksAtRest(ws)) return false;
        if (startedByNight(job) && automationStopped(ws)) return false;
        return true;
      })
      .filter(({ job }) => (!input.kind || job.kind === input.kind) && (!input.workspaceId || job.workspaceId === input.workspaceId))
      .filter(({ job }) => (
        ((job.status === 'queued' || job.status === 'failed_retryable') && Date.parse(job.nextRunAt) <= now.getTime())
        || (job.status === 'running' && Boolean(job.leaseExpiresAt) && Date.parse(job.leaseExpiresAt!) <= now.getTime() && job.attempt < job.maxAttempts)
      ))
      .sort((a, b) => a.job.nextRunAt.localeCompare(b.job.nextRunAt) || a.job.createdAt.localeCompare(b.job.createdAt))
      .slice(0, limit);
    const reads = await Promise.all(candidates.map(entry => tx.get(entry.ref)));
    const claimed: BackgroundJobRecord[] = [];
    for (let index = 0; index < candidates.length; index++) {
      const fresh = asJob(reads[index].data());
      if (!fresh) continue;
      const updated: BackgroundJobRecord = {
        ...fresh,
        status: 'running',
        attempt: fresh.attempt + 1,
        leaseToken: tokenFor(),
        leaseExpiresAt,
        workerId: input.workerId,
        startedAt: fresh.startedAt || nowIso,
        updatedAt: nowIso,
        lastError: null,
        lastErrorCode: null,
      };
      tx.set(candidates[index].ref, updated);
      claimed.push(updated);
    }
    return claimed;
  });
}

export interface HeartbeatResult {
  ok: boolean;
  job: BackgroundJobRecord | null;
  cancelled?: boolean;
}

/** Extend the lease and save progress only while this worker still owns the lease token. */
export async function heartbeatBackgroundJob(
  db: Firestore,
  input: { jobId: string; leaseToken: string; progress?: BackgroundJobProgress; now?: Date; leaseSeconds?: number },
): Promise<HeartbeatResult> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + Math.max(5, Math.min(600, input.leaseSeconds ?? DEFAULT_LEASE_SECONDS)) * 1000).toISOString();
  const progress = input.progress ? JSON.parse(JSON.stringify(input.progress)) : undefined;

  if (isLivePg(db)) {
    const res = await db.pool.query<{ data: BackgroundJobRecord }>(
      `update ${db.tableSource('backgroundJobs')}
          set data = data || jsonb_build_object('leaseExpiresAt', $3::text, 'updatedAt', $4::text)
                     || case when $5::jsonb is null then '{}'::jsonb else jsonb_build_object('progress', $5::jsonb) end,
              updated_at = now()
        where id = $1 and lease_token = $2 and status = 'running'
        returning data`,
      [input.jobId, input.leaseToken, leaseExpiresAt, nowIso, progress ? JSON.stringify(progress) : null],
    );
    if (res.rows.length > 0) return { ok: true, job: asJob(res.rows[0].data) };
    const current = await getBackgroundJob(db, input.jobId);
    return { ok: false, job: current, cancelled: current?.status === 'cancelled' };
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('backgroundJobs').doc(input.jobId);
    const current = asJob((await tx.get(ref)).data());
    if (!current || current.status !== 'running' || current.leaseToken !== input.leaseToken) {
      return { ok: false, job: current, cancelled: current?.status === 'cancelled' };
    }
    const updated: BackgroundJobRecord = {
      ...current,
      leaseExpiresAt,
      updatedAt: nowIso,
      ...(progress ? { progress } : {}),
    };
    tx.set(ref, updated);
    return { ok: true, job: updated };
  });
}

export async function completeBackgroundJob(
  db: Firestore,
  input: { jobId: string; leaseToken: string; progress?: BackgroundJobProgress; resultSummary?: Record<string, unknown>; now?: Date },
): Promise<{ ok: boolean; job: BackgroundJobRecord | null }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  if (isLivePg(db)) {
    const res = await db.pool.query<{ data: BackgroundJobRecord }>(
      `update ${db.tableSource('backgroundJobs')}
          set data = data || jsonb_build_object(
                'status', 'succeeded',
                'progress', coalesce($4::jsonb, data->'progress'),
                'resultSummary', coalesce($5::jsonb, '{}'::jsonb),
                'leaseToken', null,
                'leaseExpiresAt', null,
                'lastError', null,
                'lastErrorCode', null,
                'updatedAt', $2::text,
                'completedAt', $2::text,
                'retainUntil', $3::text
              ), updated_at = now()
        where id = $1 and lease_token = $6 and status = 'running'
        returning data`,
      [input.jobId, nowIso, addDays(nowIso, 30), input.progress ? JSON.stringify(input.progress) : null, input.resultSummary ? JSON.stringify(input.resultSummary) : null, input.leaseToken],
    );
    return res.rows.length > 0 ? { ok: true, job: asJob(res.rows[0].data) } : { ok: false, job: await getBackgroundJob(db, input.jobId) };
  }
  return db.runTransaction(async tx => {
    const ref = db.collection('backgroundJobs').doc(input.jobId);
    const current = asJob((await tx.get(ref)).data());
    if (!current || current.status !== 'running' || current.leaseToken !== input.leaseToken) return { ok: false, job: current };
    const updated: BackgroundJobRecord = {
      ...current,
      status: 'succeeded',
      progress: input.progress ?? current.progress,
      resultSummary: input.resultSummary ?? {},
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: null,
      lastErrorCode: null,
      updatedAt: nowIso,
      completedAt: nowIso,
      retainUntil: addDays(nowIso, 30),
    };
    tx.set(ref, updated);
    return { ok: true, job: updated };
  });
}

export async function failBackgroundJob(
  db: Firestore,
  input: { jobId: string; leaseToken: string; error: unknown; progress?: BackgroundJobProgress; now?: Date; forceDeadLetter?: boolean },
): Promise<{ ok: boolean; job: BackgroundJobRecord | null; deadLettered?: boolean }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const redacted = redactJobError(input.error);
  const permanent = Boolean(input.forceDeadLetter) || isPermanentFailure(input.error);

  if (isLivePg(db)) {
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      const selected = await client.query<{ data: BackgroundJobRecord }>(
        `select data from ${db.tableSource('backgroundJobs')} where id = $1 and lease_token = $2 and status = 'running' for update`,
        [input.jobId, input.leaseToken],
      );
      if (selected.rows.length === 0) {
        await client.query('rollback');
        return { ok: false, job: await getBackgroundJob(db, input.jobId) };
      }
      const current = asJob(selected.rows[0].data)!;
      const dead = permanent || current.attempt >= current.maxAttempts;
      const nextRunAt = new Date(now.getTime() + retryDelayMs(current.attempt)).toISOString();
      const updated: BackgroundJobRecord = {
        ...current,
        status: dead ? 'dead_letter' : 'failed_retryable',
        progress: input.progress ?? current.progress,
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: redacted.message,
        lastErrorCode: redacted.code,
        nextRunAt: dead ? current.nextRunAt : nextRunAt,
        updatedAt: nowIso,
        ...(dead ? { completedAt: nowIso, retainUntil: addDays(nowIso, 90) } : {}),
      };
      await client.query(`update ${db.tableSource('backgroundJobs')} set data = $2::jsonb, updated_at = now() where id = $1`, [input.jobId, JSON.stringify(updated)]);
      await client.query('commit');
      return { ok: true, job: updated, deadLettered: dead };
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  return db.runTransaction(async tx => {
    const ref = db.collection('backgroundJobs').doc(input.jobId);
    const current = asJob((await tx.get(ref)).data());
    if (!current || current.status !== 'running' || current.leaseToken !== input.leaseToken) return { ok: false, job: current };
    const dead = permanent || current.attempt >= current.maxAttempts;
    const nextRunAt = new Date(now.getTime() + retryDelayMs(current.attempt)).toISOString();
    const updated: BackgroundJobRecord = {
      ...current,
      status: dead ? 'dead_letter' : 'failed_retryable',
      progress: input.progress ?? current.progress,
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: redacted.message,
      lastErrorCode: redacted.code,
      nextRunAt: dead ? current.nextRunAt : nextRunAt,
      updatedAt: nowIso,
      ...(dead ? { completedAt: nowIso, retainUntil: addDays(nowIso, 90) } : {}),
    };
    tx.set(ref, updated);
    return { ok: true, job: updated, deadLettered: dead };
  });
}

/** The cancelled row shape used by both the queue helper and the run cancellation transaction. */
export function cancelledBackgroundJobRecord(
  current: BackgroundJobRecord,
  input: { now?: Date; reason?: string } = {},
): BackgroundJobRecord {
  const nowIso = (input.now ?? new Date()).toISOString();
  return {
    ...current,
    status: 'cancelled',
    leaseToken: null,
    leaseExpiresAt: null,
    cancelRequestedAt: nowIso,
    lastErrorCode: 'CANCELLED',
    lastError: input.reason ? SecurityService.scrubPII(input.reason).slice(0, 300) : 'Cancelled by the person who started it.',
    updatedAt: nowIso,
    completedAt: nowIso,
    retainUntil: addDays(nowIso, 30),
  };
}

export async function cancelBackgroundJob(
  db: Firestore,
  input: { jobId: string; workspaceId: string; now?: Date; reason?: string },
): Promise<BackgroundJobRecord | null> {
  if (db.sandboxId) throw new Error('Background jobs require the live database');
  return db.runTransaction(async tx => {
    const ref = db.collection('backgroundJobs').doc(input.jobId);
    const current = asJob((await tx.get(ref)).data());
    if (!current || current.workspaceId !== input.workspaceId) return null;
    if (['succeeded', 'dead_letter', 'cancelled'].includes(current.status)) return current;
    const updated = cancelledBackgroundJobRecord(current, { now: input.now, reason: input.reason });
    tx.set(ref, updated);
    return updated;
  });
}

export async function listBackgroundJobs(
  db: Firestore,
  workspaceId: string,
  options: { limit?: number } = {},
): Promise<BackgroundJobRecord[]> {
  const capped = Math.max(1, Math.min(options.limit ?? 25, 100));
  const snap = await db.collection('backgroundJobs')
    .where('workspaceId', '==', workspaceId)
    .orderBy('updatedAt', 'desc')
    .limit(capped)
    .get();
  return snap.docs
    .map(doc => asJob(doc.data()))
    .filter((job): job is BackgroundJobRecord => Boolean(job))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Delete settled queue rows past their retainUntil; never touches books or audit rows. */
export async function pruneBackgroundJobs(db: Firestore, now = new Date(), limit = 100): Promise<number> {
  if (db.sandboxId) return 0;
  const nowIso = now.toISOString();
  const snap = await db.collection('backgroundJobs')
    .where('status', 'in', ['succeeded', 'cancelled', 'dead_letter'])
    .get();
  let removed = 0;
  for (const doc of snap.docs) {
    if (removed >= limit) break;
    const job = asJob(doc.data());
    if (!job?.retainUntil || Date.parse(job.retainUntil) > Date.parse(nowIso)) continue;
    await doc.ref.delete();
    removed++;
  }
  return removed;
}
