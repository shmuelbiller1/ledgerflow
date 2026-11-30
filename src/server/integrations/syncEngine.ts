import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { RequestUser } from '../auth/requestUser';
import type { Firestore } from '../db/firestore';
import {
  ingestExternalRecordViaCommand,
  type IngestExternalRecordInput,
} from './commandIngestion';
import {
  getIntegrationCredentials,
  markConnectionReauthRequired,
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
  syncAdapters.set(provider, adapter);
  return () => {
    if (syncAdapters.get(provider) === adapter) {
      syncAdapters.delete(provider);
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

/**
 * Executes a leased incremental sync run for one workspace integration connection (#1073 §3 INT-1).
 *
 * - Claims an atomic per-connection lease (`syncLeaseToken`) so concurrent cron/manual workers never collide.
 * - Verifies credential expiry (attempting adapter refresh or transitioning to `'reauth_required'`).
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
      credentials = refreshed;
    }

    const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
    const wsOwnerUid = String(wsSnap.data()?.uid ?? decrypted.connection.createdBy ?? 'system');
    const actorUser: RequestUser = input.actorUser ?? {
      uid: wsOwnerUid,
      email_verified: true,
    };

    const run = await startIntegrationSyncRun(db, {
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      now: nowFn,
    });

    let cursor = decrypted.connection.syncCursor;
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let quarantinedCount = 0;
    const maxPages = Math.max(1, Math.min(input.maxPages ?? DEFAULT_MAX_PAGES, 50));
    const pageSize = Math.max(1, Math.min(input.pageSize ?? DEFAULT_PAGE_SIZE, 200));

    try {
      for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        const page = await adapter.pullPage({
          connection: decrypted.connection,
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
            provider: decrypted.connection.provider,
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

export interface IntegrationSweepSummary {
  scanned: number;
  synced: number;
  busy: number;
  reauthRequired: number;
  skippedNoAdapter: number;
}

export async function sweepScheduledIntegrationSyncs(
  db: Firestore,
  options: { limit?: number; now?: () => Date } = {},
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
  };
  const existingTables = await db.tables();
  if (!existingTables.has('integrationConnections')) {
    return summary;
  }

  const capped = Math.max(1, Math.min(options.limit ?? 100, 500));
  const snap = await db.collection('integrationConnections')
    .where('status', '==', 'connected')
    .limit(capped)
    .get();

  for (const doc of snap.docs) {
    const conn = doc.data() as IntegrationConnectionRecord;
    if (!conn.workspaceId || !conn.id) continue;
    summary.scanned++;
    const outcome = await runIntegrationConnectionSync(db, {
      workspaceId: conn.workspaceId,
      connectionId: conn.id,
      now: options.now,
    });
    if (outcome.kind === 'completed') summary.synced++;
    else if (outcome.kind === 'busy') summary.busy++;
    else if (outcome.kind === 'reauth_required') summary.reauthRequired++;
    else if (outcome.kind === 'no_adapter') summary.skippedNoAdapter++;
  }

  return summary;
}
