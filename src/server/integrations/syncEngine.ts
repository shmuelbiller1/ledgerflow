import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { RequestUser } from '../auth/requestUser';
import type { Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import {
  ingestExternalRecordViaCommand,
  type IngestExternalRecordInput,
} from './commandIngestion';
import {
  getIntegrationCredentials,
  markConnectionReauthRequired,
  rotateIntegrationCredentials,
  type IntegrationConnectionRecord,
  type IntegrationCredentialMaterial,
  type IntegrationProvider,
  type PublicIntegrationConnection,
} from './connectionVault';
import type { ExternalEntityLinkRecord, ExternalLinkEntityType } from './externalLinks';
import {
  completeIntegrationSyncRun,
  startIntegrationSyncRun,
  type IntegrationSyncRunRecord,
  type SyncExceptionReasonCode,
  type SyncExceptionRecord,
} from './syncQuarantine';

const SYNC_CONNECTION_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_PAGE_SIZE = 50;

export interface ExternalSyncItem {
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
  commandName: string;
  input: Record<string, unknown>;
  onExistingLink?: (existing: ExternalEntityLinkRecord) => {
    commandName: string;
    input: Record<string, unknown>;
  };
  diagnosticPayload?: Record<string, unknown>;
}

export interface IntegrationSyncPage {
  records: ExternalSyncItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface IntegrationSyncAdapter {
  pullPage(params: {
    connection: PublicIntegrationConnection;
    credentials: IntegrationCredentialMaterial;
    cursor: string | null;
    pageSize: number;
  }): Promise<IntegrationSyncPage>;
  fetchEntity?(params: {
    connection: PublicIntegrationConnection;
    credentials: IntegrationCredentialMaterial;
    entityType: ExternalLinkEntityType;
    externalId: string;
  }): Promise<ExternalSyncItem | null>;
  refreshCredentials?(params: {
    connection: PublicIntegrationConnection;
    credentials: IntegrationCredentialMaterial;
  }): Promise<IntegrationCredentialMaterial | null>;
}

interface LeasedConnectionRecord extends IntegrationConnectionRecord {
  syncLeaseToken?: string | null;
  syncLeaseStartedAt?: string | null;
}

const syncAdapters = new Map<IntegrationProvider, IntegrationSyncAdapter>();

export function registerIntegrationSyncAdapter(
  provider: IntegrationProvider,
  adapter: IntegrationSyncAdapter,
): () => void {
  const previous = syncAdapters.get(provider);
  syncAdapters.set(provider, adapter);
  return () => {
    if (syncAdapters.get(provider) === adapter) {
      if (previous) syncAdapters.set(provider, previous);
      else syncAdapters.delete(provider);
    }
  };
}

function isLivePostgresSyncDb(db: Firestore): boolean {
  return !db.sandboxId && typeof (db as unknown as { pool?: { query?: unknown } }).pool?.query === 'function';
}

async function claimConnectionSyncLease(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  now: Date,
): Promise<string | null> {
  const nowIso = now.toISOString();
  const staleCutoffIso = new Date(now.getTime() - SYNC_CONNECTION_LEASE_MS).toISOString();
  const leaseToken = `synclease_${crypto.randomUUID().replace(/-/g, '')}`;

  if (isLivePostgresSyncDb(db)) {
    const existingTables = await db.tables();
    if (existingTables.has('integrationConnections') && (db as unknown as { poolInstance?: unknown }).poolInstance !== null) {
      const { rows } = await db.pool.query<{ id: string }>(
        `update ${db.tableSource('integrationConnections')}
            set data = data || jsonb_build_object(
                  'syncLeaseToken', $3::text,
                  'syncLeaseStartedAt', $4::text,
                  'updatedAt', $4::text
                ),
                updated_at = now()
          where id = $1
            and data->>'workspaceId' = $2
            and data->>'status' in ('connected', 'error')
            and (
              data->>'syncLeaseToken' is null
              or coalesce(data->>'syncLeaseStartedAt', '') <= $5
            )
          returning id`,
        [connectionId, workspaceId, leaseToken, nowIso, staleCutoffIso],
      );
      return rows.length > 0 ? leaseToken : null;
    }
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(connectionId);
    const snap = await tx.get(ref);
    const current = snap.data() as LeasedConnectionRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) return null;
    if (current.status !== 'connected' && current.status !== 'error') return null;
    const stale = !current.syncLeaseStartedAt || current.syncLeaseStartedAt <= staleCutoffIso;
    if (current.syncLeaseToken && !stale) return null;
    tx.set(ref, {
      ...current,
      syncLeaseToken: leaseToken,
      syncLeaseStartedAt: nowIso,
      updatedAt: nowIso,
    });
    return leaseToken;
  });
}

async function releaseConnectionSyncLease(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  leaseToken: string,
  now: Date,
): Promise<void> {
  const nowIso = now.toISOString();
  if (isLivePostgresSyncDb(db)) {
    const existingTables = await db.tables();
    if (existingTables.has('integrationConnections') && (db as unknown as { poolInstance?: unknown }).poolInstance !== null) {
      await db.pool.query(
        `update ${db.tableSource('integrationConnections')}
            set data = (data - 'syncLeaseToken' - 'syncLeaseStartedAt') || jsonb_build_object('updatedAt', $4::text),
                updated_at = now()
          where id = $1
            and data->>'workspaceId' = $2
            and data->>'syncLeaseToken' = $3`,
        [connectionId, workspaceId, leaseToken, nowIso],
      );
      return;
    }
  }

  await db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(connectionId);
    const snap = await tx.get(ref);
    const current = snap.data() as LeasedConnectionRecord | undefined;
    if (!current || current.workspaceId !== workspaceId || current.syncLeaseToken !== leaseToken) return;
    const rest = { ...current };
    delete rest.syncLeaseToken;
    delete rest.syncLeaseStartedAt;
    tx.set(ref, { ...rest, updatedAt: nowIso });
  });
}

export type RunConnectionSyncOutcome =
  | { kind: 'completed'; run: IntegrationSyncRunRecord }
  | { kind: 'busy' }
  | { kind: 'reauth_required'; connection: PublicIntegrationConnection }
  | { kind: 'no_adapter' };

function isOAuthReauthError(err: unknown): boolean {
  const status = typeof (err as { status?: unknown })?.status === 'number'
    ? (err as { status: number }).status
    : undefined;
  if (status === 401) return true;
  const code = String((err as { code?: unknown })?.code ?? '');
  const message = err instanceof Error ? err.message : String(err);
  return /invalid_grant|token[_ -]?expired|reauth[_ -]?required|revoked[_ -]?token|oauth.*unauthorized/i.test(
    `${code} ${message}`,
  );
}

/**
 * Executes a leased incremental sync run for one workspace integration connection (#1073 §3 INT-1).
 *
 * - Claims an atomic per-connection lease (`syncLeaseToken`) so concurrent cron/manual workers never collide.
 * - Verifies credential expiry (attempting adapter refresh, persisting rotated credentials, or transitioning to `'reauth_required'`).
 * - Pulls bounded cursor pages and routes every record exclusively through `ingestExternalRecordViaCommand`.
 * - Advances `syncCursor` via CAS only when the run completes with `'succeeded'` or `'partial'`.
 */
export async function runIntegrationConnectionSync(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    actorUser?: RequestUser;
    maxPages?: number;
    pageSize?: number;
    registry?: IngestExternalRecordInput['registry'];
    runnerDependencies?: IngestExternalRecordInput['runnerDependencies'];
    now?: () => Date;
  },
): Promise<RunConnectionSyncOutcome> {
  if (db.sandboxId) {
    throw new Error('runIntegrationConnectionSync requires the live database');
  }
  const nowFn = input.now ?? (() => new Date());
  const leaseToken = await claimConnectionSyncLease(db, input.workspaceId, input.connectionId, nowFn());
  if (!leaseToken) {
    return { kind: 'busy' };
  }

  try {
    const decrypted = await getIntegrationCredentials(db, input.workspaceId, input.connectionId);
    const adapter = syncAdapters.get(decrypted.connection.provider);
    if (!adapter) {
      return { kind: 'no_adapter' };
    }

    let credentials = decrypted.credentials;
    let activeConnection = decrypted.connection;
    if (decrypted.expired) {
      const refreshed = adapter.refreshCredentials
        ? await adapter.refreshCredentials({ connection: decrypted.connection, credentials }).catch(() => null)
        : null;
      if (!refreshed) {
        const updatedConn = await markConnectionReauthRequired(
          db,
          input.workspaceId,
          input.connectionId,
          'Integration credentials have expired; reconnect to resume syncing.',
          nowFn,
        );
        return { kind: 'reauth_required', connection: updatedConn };
      }
      activeConnection = await rotateIntegrationCredentials(
        db,
        input.workspaceId,
        input.connectionId,
        refreshed,
        nowFn,
      );
      credentials = refreshed;
    }

    const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
    const wsOwnerUid = String(wsSnap.data()?.uid ?? activeConnection.createdBy ?? 'system');
    const actorUser: RequestUser = input.actorUser ?? {
      uid: wsOwnerUid,
      email_verified: true,
    };

    const run = await startIntegrationSyncRun(db, {
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      now: nowFn,
    });

    let cursor = activeConnection.syncCursor;
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let quarantinedCount = 0;
    const maxPages = Math.max(1, Math.min(input.maxPages ?? DEFAULT_MAX_PAGES, 50));
    const pageSize = Math.max(1, Math.min(input.pageSize ?? DEFAULT_PAGE_SIZE, 200));

    try {
      for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        const page = await adapter.pullPage({
          connection: activeConnection,
          credentials,
          cursor,
          pageSize,
        });

        for (const item of page.records) {
          const res = await ingestExternalRecordViaCommand({
            db,
            workspaceId: input.workspaceId,
            actorUser,
            connectionId: input.connectionId,
            provider: activeConnection.provider,
            entityType: item.entityType,
            externalId: item.externalId,
            externalVersion: item.externalVersion,
            contentHash: item.contentHash,
            commandName: item.commandName,
            input: item.input,
            onExistingLink: item.onExistingLink,
            diagnosticPayload: item.diagnosticPayload,
            registry: input.registry,
            runnerDependencies: input.runnerDependencies,
            now: nowFn,
          });
          if (res.status === 'imported') importedCount++;
          else if (res.status === 'updated') updatedCount++;
          else if (res.status === 'skipped_unchanged') skippedCount++;
          else if (res.status === 'quarantined') quarantinedCount++;
        }

        if (page.nextCursor !== null) {
          cursor = page.nextCursor;
        }
        if (!page.hasMore) break;
      }

      const completed = await completeIntegrationSyncRun(db, {
        workspaceId: input.workspaceId,
        runId: run.id,
        status: quarantinedCount > 0 ? 'partial' : 'succeeded',
        nextCursor: cursor,
        importedCount,
        updatedCount,
        skippedCount,
        quarantinedCount,
        now: nowFn,
      });
      return { kind: 'completed', run: completed };
    } catch (err) {
      const safeErr = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (isOAuthReauthError(err)) {
        await completeIntegrationSyncRun(db, {
          workspaceId: input.workspaceId,
          runId: run.id,
          status: 'failed',
          importedCount,
          updatedCount,
          skippedCount,
          quarantinedCount,
          errorSummary: safeErr,
          now: nowFn,
        });
        const updatedConn = await markConnectionReauthRequired(
          db,
          input.workspaceId,
          input.connectionId,
          safeErr || 'Integration authorization revoked; reconnect to resume syncing.',
          nowFn,
        );
        return { kind: 'reauth_required', connection: updatedConn };
      }
      const failed = await completeIntegrationSyncRun(db, {
        workspaceId: input.workspaceId,
        runId: run.id,
        status: 'failed',
        importedCount,
        updatedCount,
        skippedCount,
        quarantinedCount,
        errorSummary: safeErr,
        now: nowFn,
      });
      return { kind: 'completed', run: failed };
    }
  } finally {
    await releaseConnectionSyncLease(db, input.workspaceId, input.connectionId, leaseToken, nowFn());
  }
}

export type RetryQuarantinedExceptionOutcome =
  | {
      ok: true;
      internalId: string;
      ingestStatus: 'imported' | 'updated' | 'skipped_unchanged';
    }
  | {
      ok: false;
      status: number;
      code: string | SyncExceptionReasonCode;
      message: string;
    };

/**
 * Re-ingests the specific quarantined external entity (`adapter.fetchEntity` if registered, falling
 * back to `exception.retryTarget`) before allowing `integration.retryexception` to mark the
 * quarantine item resolved. If the connection is busy, needs re-auth, lacks a retry source, or the
 * command still refuses validation/period lock, the exception stays `'open'`.
 */
export async function retryQuarantinedSyncException(
  db: Firestore,
  input: {
    workspaceId: string;
    exceptionId: string;
    actorUser: RequestUser;
    registry?: IngestExternalRecordInput['registry'];
    runnerDependencies?: IngestExternalRecordInput['runnerDependencies'];
    now?: () => Date;
  },
): Promise<RetryQuarantinedExceptionOutcome> {
  if (db.sandboxId) {
    throw new Error('retryQuarantinedSyncException requires the live database');
  }
  const nowFn = input.now ?? (() => new Date());
  const excSnap = await db.collection('syncExceptions').doc(input.exceptionId).get();
  const exc = excSnap.data() as SyncExceptionRecord | undefined;
  if (!exc || exc.workspaceId !== input.workspaceId) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Sync exception not found in this workspace.' };
  }
  if (exc.status !== 'open') {
    return { ok: false, status: 409, code: 'ALREADY_RESOLVED', message: `Sync exception ${exc.id} is already ${exc.status}.` };
  }

  const leaseToken = await claimConnectionSyncLease(db, input.workspaceId, exc.connectionId, nowFn());
  if (!leaseToken) {
    return {
      ok: false,
      status: 409,
      code: 'SYNC_IN_PROGRESS',
      message: 'A sync is currently in progress for this connection; retry once it finishes.',
    };
  }

  try {
    let decrypted: Awaited<ReturnType<typeof getIntegrationCredentials>>;
    try {
      decrypted = await getIntegrationCredentials(db, input.workspaceId, exc.connectionId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Integration connection unavailable.';
      return { ok: false, status: 409, code: 'CONNECTION_UNAVAILABLE', message: msg };
    }

    const adapter = syncAdapters.get(decrypted.connection.provider);
    let credentials = decrypted.credentials;
    let activeConnection = decrypted.connection;
    if (decrypted.expired) {
      const refreshed = adapter?.refreshCredentials
        ? await adapter.refreshCredentials({ connection: decrypted.connection, credentials }).catch(() => null)
        : null;
      if (!refreshed) {
        await markConnectionReauthRequired(
          db,
          input.workspaceId,
          exc.connectionId,
          'Integration credentials have expired; reconnect before retrying quarantined records.',
          nowFn,
        );
        return {
          ok: false,
          status: 409,
          code: 'REAUTH_REQUIRED',
          message: 'Integration credentials have expired; reconnect the account before retrying.',
        };
      }
      activeConnection = await rotateIntegrationCredentials(db, input.workspaceId, exc.connectionId, refreshed, nowFn);
      credentials = refreshed;
    }

    let item: ExternalSyncItem | null = null;
    if (adapter?.fetchEntity) {
      item = await adapter.fetchEntity({
        connection: activeConnection,
        credentials,
        entityType: exc.entityType,
        externalId: exc.externalId,
      });
    } else if (exc.retryTarget) {
      const savedTarget = exc.retryTarget;
      const isUpdateRetry = savedTarget.isExistingLinkUpdate === true || /\.update$/i.test(savedTarget.commandName);
      item = {
        entityType: exc.entityType,
        externalId: exc.externalId,
        externalVersion: savedTarget.externalVersion ?? null,
        contentHash: savedTarget.contentHash ?? null,
        commandName: savedTarget.commandName,
        input: savedTarget.input,
        ...(isUpdateRetry
          ? {
              onExistingLink: link => ({
                commandName: savedTarget.commandName,
                input: 'id' in savedTarget.input ? savedTarget.input : { id: link.internalId, ...savedTarget.input },
              }),
            }
          : {}),
        diagnosticPayload: exc.sanitizedPayload,
      };
    }

    if (!item) {
      return {
        ok: false,
        status: 409,
        code: 'RETRY_UNAVAILABLE',
        message: 'No adapter fetch or stored retry command is available for this quarantined record.',
      };
    }

    const res = await ingestExternalRecordViaCommand({
      db,
      workspaceId: input.workspaceId,
      actorUser: input.actorUser,
      connectionId: exc.connectionId,
      provider: activeConnection.provider,
      entityType: item.entityType,
      externalId: item.externalId,
      externalVersion: item.externalVersion,
      contentHash: item.contentHash,
      commandName: item.commandName,
      input: item.input,
      onExistingLink: item.onExistingLink,
      diagnosticPayload: item.diagnosticPayload,
      registry: input.registry,
      runnerDependencies: input.runnerDependencies,
      now: nowFn,
    });

    if (res.status === 'quarantined') {
      return {
        ok: false,
        status: 422,
        code: res.exception.reasonCode,
        message: res.refusal.message,
      };
    }

    return {
      ok: true,
      internalId: res.internalId,
      ingestStatus: res.status,
    };
  } finally {
    await releaseConnectionSyncLease(db, input.workspaceId, exc.connectionId, leaseToken, nowFn());
  }
}

export interface IntegrationSweepSummary {
  scanned: number;
  synced: number;
  busy: number;
  reauthRequired: number;
  skippedNoAdapter: number;
  failed?: number;
}

export async function sweepScheduledIntegrationSyncs(
  db: Firestore,
  options: { batchSize?: number; maxConnections?: number; now?: () => Date } = {},
): Promise<IntegrationSweepSummary> {
  if (db.sandboxId) {
    throw new Error('sweepScheduledIntegrationSyncs requires the live database');
  }
  const summary: IntegrationSweepSummary = {
    scanned: 0,
    synced: 0,
    busy: 0,
    reauthRequired: 0,
    skippedNoAdapter: 0,
    failed: 0,
  };
  const existingTables = await db.tables();
  if (!existingTables.has('integrationConnections')) {
    return summary;
  }

  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 500));
  const maxConnections = options.maxConnections !== undefined
    ? Math.max(1, options.maxConnections)
    : Number.POSITIVE_INFINITY;

  let cursorId = '';
  while (summary.scanned < maxConnections) {
    const remaining = maxConnections - summary.scanned;
    const pageLimit = Math.min(batchSize, Number.isFinite(remaining) ? remaining : batchSize);
    let query = db.collection('integrationConnections').where('status', '==', 'connected');
    if (cursorId) {
      query = query.where('id', '>', cursorId);
    }
    const snap = await query.orderBy('id', 'asc').limit(pageLimit).get();
    if (snap.docs.length === 0) break;

    for (const doc of snap.docs) {
      const conn = doc.data() as IntegrationConnectionRecord;
      cursorId = conn.id || doc.id;
      if (!conn.workspaceId || !conn.id) continue;
      summary.scanned++;
      try {
        const outcome = await runIntegrationConnectionSync(db, {
          workspaceId: conn.workspaceId,
          connectionId: conn.id,
          now: options.now,
        });
        if (outcome.kind === 'completed') summary.synced++;
        else if (outcome.kind === 'busy') summary.busy++;
        else if (outcome.kind === 'reauth_required') summary.reauthRequired++;
        else if (outcome.kind === 'no_adapter') summary.skippedNoAdapter++;
      } catch (err) {
        summary.failed = (summary.failed ?? 0) + 1;
        logger.error('scheduled integration sync failed for connection', {
          workspaceId: conn.workspaceId,
          connectionId: conn.id,
          provider: conn.provider,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (snap.docs.length < pageLimit) break;
  }

  return summary;
}
