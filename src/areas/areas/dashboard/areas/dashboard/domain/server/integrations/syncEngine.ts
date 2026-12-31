import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { RequestUser } from '../auth/requestUser';
import type { Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import { fingerprintIngestInput, ingestExternalRecordViaCommand, type IngestExternalRecordInput } from './commandIngestion';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { automationStopped, booksAtRest } from '../../lib/scheduledWork';
import {
  getIntegrationCredentials,
  markConnectionReauthRequired,
  rotateIntegrationCredentials,
  type IntegrationConnectionRecord,
  type IntegrationCredentialMaterial,
  type IntegrationProvider,
  type PublicIntegrationConnection,
} from './connectionVault';
import { findExternalEntityLink, type ExternalEntityLinkRecord, type ExternalLinkEntityType } from './externalLinks';
import {
  completeIntegrationSyncRun,
  quarantineSyncException,
  startIntegrationSyncRun,
  syncExceptionDocId,
  type IntegrationSyncRunRecord,
  type SyncExceptionReasonCode,
  type SyncExceptionRecord,
} from './syncQuarantine';

const SYNC_LEASE_MS = 5 * 60 * 1000;

export interface ExternalSyncItem {
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
  commandName: string;
  input: Record<string, unknown>;
  onExistingLink?: (existing: ExternalEntityLinkRecord) => { commandName: string; input: Record<string, unknown> };
  diagnosticPayload?: Record<string, unknown>;
  /**
   * The adapter already knows this record cannot be booked as it is (H2: a Stripe balance in another
   * currency than the books', with no rate to convert it): it is quarantined with this reason and its
   * command never runs. A retry asks the adapter again (`fetchEntity`), which rebuilds it from the saved diagnostic payload.
   */
  refusal?: { reasonCode: SyncExceptionReasonCode; message: string; /** The reason alone, without what to do about it. */ detail?: string };
}

export interface IntegrationSyncPage {
  records: ExternalSyncItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface IntegrationSyncAdapter {
  pullPage(params: {
    db: Firestore;
    connection: PublicIntegrationConnection;
    credentials: IntegrationCredentialMaterial;
    cursor: string | null;
    pageSize: number;
    /** The books' currency (upper case), or '' when the workspace never set one. */
    bookCurrency?: string;
    /** True during a preview: writes nothing, so an adapter may show records that depend on earlier records of the same pass. */
    dryRun?: boolean;
    /** Per-preview-call memory for adapters: created and dropped with one preview, never kept in module state. */
    previewContext?: Map<string, unknown>;
  }): Promise<IntegrationSyncPage>;
  fetchEntity?(params: {
    db: Firestore;
    connection: PublicIntegrationConnection;
    credentials: IntegrationCredentialMaterial;
    entityType: ExternalLinkEntityType;
    externalId: string;
    exception?: SyncExceptionRecord;
    /** The books' currency (upper case), or '' when the workspace never set one. */
    bookCurrency?: string;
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

export function hasIntegrationSyncAdapter(provider: IntegrationProvider): boolean {
  return syncAdapters.has(provider);
}

export function registerIntegrationSyncAdapter(
  provider: IntegrationProvider,
  adapter: IntegrationSyncAdapter,
): () => void {
  const prev = syncAdapters.get(provider);
  syncAdapters.set(provider, adapter);
  return () => {
    if (syncAdapters.get(provider) === adapter) {
      if (prev) syncAdapters.set(provider, prev);
      else syncAdapters.delete(provider);
    }
  };
}

async function hasLiveConnectionsTable(db: Firestore): Promise<boolean> {
  return (
    !db.sandboxId &&
    typeof (db as unknown as { pool?: { query?: unknown } }).pool?.query === 'function' &&
    (db as unknown as { poolInstance?: unknown }).poolInstance !== null &&
    (await db.tables()).has('integrationConnections')
  );
}

async function claimConnectionSyncLease(db: Firestore, wsId: string, connId: string, now: Date): Promise<string | null> {
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - SYNC_LEASE_MS).toISOString();
  const token = `synclease_${crypto.randomUUID().replace(/-/g, '')}`;

  if (await hasLiveConnectionsTable(db)) {
    const { rows } = await db.pool.query<{ id: string }>(
      `update ${db.tableSource('integrationConnections')}
          set data = data || jsonb_build_object('syncLeaseToken', $3::text, 'syncLeaseStartedAt', $4::text, 'updatedAt', $4::text),
              updated_at = now()
        where id = $1 and data->>'workspaceId' = $2 and data->>'status' in ('connected', 'error')
          and (data->>'syncLeaseToken' is null or coalesce(data->>'syncLeaseStartedAt', '') <= $5)
        returning id`,
      [connId, wsId, token, nowIso, cutoffIso],
    );
    return rows.length > 0 ? token : null;
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(connId);
    const cur = (await tx.get(ref)).data() as LeasedConnectionRecord | undefined;
    if (!cur || cur.workspaceId !== wsId || (cur.status !== 'connected' && cur.status !== 'error')) return null;
    if (cur.syncLeaseToken && cur.syncLeaseStartedAt && cur.syncLeaseStartedAt > cutoffIso) return null;
    tx.set(ref, { ...cur, syncLeaseToken: token, syncLeaseStartedAt: nowIso, updatedAt: nowIso });
    return token;
  });
}

async function releaseConnectionSyncLease(db: Firestore, wsId: string, connId: string, token: string, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  if (await hasLiveConnectionsTable(db)) {
    await db.pool.query(
      `update ${db.tableSource('integrationConnections')}
          set data = (data - 'syncLeaseToken' - 'syncLeaseStartedAt') || jsonb_build_object('updatedAt', $4::text),
              updated_at = now()
        where id = $1 and data->>'workspaceId' = $2 and data->>'syncLeaseToken' = $3`,
      [connId, wsId, token, nowIso],
    );
    return;
  }

  await db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(connId);
    const cur = (await tx.get(ref)).data() as LeasedConnectionRecord | undefined;
    if (!cur || cur.workspaceId !== wsId || cur.syncLeaseToken !== token) return;
    const rest = { ...cur };
    delete rest.syncLeaseToken;
    delete rest.syncLeaseStartedAt;
    tx.set(ref, { ...rest, updatedAt: nowIso });
  });
}

/**
 * An item its adapter refused: quarantined with the adapter's reason, its command never run.
 * - An exception for it that a person already ignored or resolved stays closed (the item is listed
 *   again on later syncs; reopening it would undo their decision).
 * - An item already booked earlier (it has a link) is not booked again; the exception says so, so
 *   nobody records it a second time by hand.
 */
async function quarantineRefusedItem(
  db: Firestore,
  wsId: string,
  connId: string,
  provider: IntegrationProvider,
  item: ExternalSyncItem,
  refusal: NonNullable<ExternalSyncItem['refusal']>,
  now: () => Date,
) {
  const exceptionId = syncExceptionDocId({ workspaceId: wsId, connectionId: connId, entityType: item.entityType, externalId: item.externalId, reasonCode: refusal.reasonCode });
  const prior = (await db.collection('syncExceptions').doc(exceptionId).get()).data() as SyncExceptionRecord | undefined;
  if (prior && prior.workspaceId === wsId && prior.status !== 'open') {
    return { status: 'skipped_closed' as const, exception: prior };
  }
  const link = await findExternalEntityLink(db, { workspaceId: wsId, provider, connectionId: connId, entityType: item.entityType, externalId: item.externalId });
  const message = link
    ? `${refusal.detail ?? refusal.message} It was already booked earlier, as entry ${link.internalId}: correct that entry instead of recording it again, then mark this item resolved.`
    : refusal.message;
  const exception = await quarantineSyncException(db, {
    workspaceId: wsId,
    connectionId: connId,
    provider,
    entityType: item.entityType,
    externalId: item.externalId,
    reasonCode: refusal.reasonCode,
    message,
    payload: item.diagnosticPayload,
    retryTarget: null,
    now,
    keepClosed: true,
  });
  // closed by a person between the read above and this write: it stays closed
  if (exception.status !== 'open') return { status: 'skipped_closed' as const, exception };
  return {
    status: 'quarantined' as const,
    exception,
    refusal: { ok: false as const, status: 422, command: item.commandName, code: refusal.reasonCode, message },
  };
}

export type RunConnectionSyncOutcome =
  | { kind: 'completed'; run: IntegrationSyncRunRecord }
  | { kind: 'busy' }
  | { kind: 'reauth_required'; connection: PublicIntegrationConnection }
  | { kind: 'no_adapter' };

function isOAuthReauthError(err: unknown): boolean {
  if ((err as { status?: unknown })?.status === 401) return true;
  const code = String((err as { code?: unknown })?.code ?? '');
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid_grant|token[_ -]?expired|reauth[_ -]?required|revoked[_ -]?token|oauth.*unauthorized/i.test(`${code} ${msg}`);
}

async function refreshIfExpired(
  db: Firestore,
  wsId: string,
  connId: string,
  decrypted: Awaited<ReturnType<typeof getIntegrationCredentials>>,
  adapter: IntegrationSyncAdapter | undefined,
  reauthReason: string,
  nowFn: () => Date,
): Promise<
  | { ok: true; connection: PublicIntegrationConnection; credentials: IntegrationCredentialMaterial }
  | { ok: false; connection: PublicIntegrationConnection }
> {
  if (!decrypted.expired) return { ok: true, connection: decrypted.connection, credentials: decrypted.credentials };
  let refreshed: IntegrationCredentialMaterial | null = null;
  if (adapter?.refreshCredentials) {
    try {
      refreshed = await adapter.refreshCredentials({ connection: decrypted.connection, credentials: decrypted.credentials });
    } catch (err) {
      // Only a refused/revoked grant needs the person. A timeout, 5xx or network error is temporary:
      // let the sync run fail and be retried later instead of marking the connection reauth_required.
      if (!isOAuthReauthError(err)) throw err;
      refreshed = null;
    }
  }
  if (!refreshed) {
    const connection = await markConnectionReauthRequired(db, wsId, connId, reauthReason, nowFn);
    return { ok: false, connection };
  }
  const connection = await rotateIntegrationCredentials(db, wsId, connId, refreshed, nowFn);
  return { ok: true, connection, credentials: refreshed };
}

/**
 * Owner review on #1428: a person's "ignored" decision (recorded by hand, or not to be booked) is about the
 * record, not about one refusal reason. A later sync or retry of the same record, refused for another reason
 * or not refused at all, does not import it while any exception for it stays ignored.
 */
async function ignoredDecision(db: Firestore, wsId: string, connId: string, item: ExternalSyncItem): Promise<SyncExceptionRecord | null> {
  const snap = await db.collection('syncExceptions')
    .where('workspaceId', '==', wsId)
    .where('connectionId', '==', connId)
    .where('entityType', '==', item.entityType)
    .where('externalId', '==', item.externalId)
    .where('status', '==', 'ignored')
    .limit(1)
    .get();
  return (snap.docs[0]?.data() as SyncExceptionRecord | undefined) ?? null;
}

async function forwardIngest(
  db: Firestore,
  wsId: string,
  connId: string,
  provider: IntegrationProvider,
  actorUser: RequestUser,
  item: ExternalSyncItem,
  registry: IngestExternalRecordInput['registry'],
  runnerDependencies: IngestExternalRecordInput['runnerDependencies'],
  now: () => Date,
) {
  const ignored = await ignoredDecision(db, wsId, connId, item);
  if (ignored) return { status: 'skipped_closed' as const, exception: ignored };
  if (item.refusal) return quarantineRefusedItem(db, wsId, connId, provider, item, item.refusal, now);
  return ingestExternalRecordViaCommand({
    db,
    workspaceId: wsId,
    actorUser,
    connectionId: connId,
    provider,
    entityType: item.entityType,
    externalId: item.externalId,
    externalVersion: item.externalVersion,
    contentHash: item.contentHash,
    commandName: item.commandName,
    input: item.input,
    onExistingLink: item.onExistingLink,
    diagnosticPayload: item.diagnosticPayload,
    registry,
    runnerDependencies,
    now,
  });
}

export interface SyncPreviewRecord {
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion: string | null;
  contentHash: string | null;
  commandName: string;
  input: Record<string, unknown>;
  action: 'import' | 'update' | 'skip_unchanged' | 'skip_closed' | 'quarantine';
  existingInternalId?: string;
  ignoredExceptionId?: string;
  reasonCode?: SyncExceptionReasonCode;
  message?: string;
}

export interface PreviewIntegrationConnectionSyncOutcome {
  kind: 'preview';
  connectionId: string;
  provider: IntegrationProvider;
  cursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  pages: number;
  records: SyncPreviewRecord[];
  summary: { import: number; update: number; skipUnchanged: number; skipClosed: number; quarantine: number };
}

/** Whole attachments and mail bodies do not belong in a preview, which is also kept as the answer of the command. */
const PREVIEW_TEXT_MAX = 500;
function forPreview(value: unknown): unknown {
  if (typeof value === 'string') return value.length > PREVIEW_TEXT_MAX ? `[text of ${value.length} characters]` : value;
  if (Array.isArray(value)) return value.map(forPreview);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, forPreview(row)]));
  return value;
}

const previewInput = (input: Record<string, unknown>) => forPreview(input) as Record<string, unknown>;

/**
 * #1470 D06: map provider records to commands and inputs without booking, quarantining, leasing,
 * refreshing credentials or saving a cursor. A preview reads the same adapter, mapping and link
 * rules as a live sync, so people can inspect what would happen before any write.
 */
export type IntegrationSyncPreviewOutcome =
  | PreviewIntegrationConnectionSyncOutcome
  | { kind: 'renewal_required'; connection: PublicIntegrationConnection; message: string }
  | { kind: 'reauth_required'; connection: PublicIntegrationConnection }
  | { kind: 'no_adapter' };

export async function previewIntegrationConnectionSync(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    maxPages?: number;
    pageSize?: number;
    now?: () => Date;
  },
): Promise<IntegrationSyncPreviewOutcome> {
  if (db.sandboxId) throw new Error('previewIntegrationConnectionSync requires the live database');
  const nowFn = input.now ?? (() => new Date());
  const decrypted = await getIntegrationCredentials(db, input.workspaceId, input.connectionId, nowFn());
  const adapter = syncAdapters.get(decrypted.connection.provider);
  if (!adapter) return { kind: 'no_adapter' };
  if (decrypted.expired) {
    return adapter.refreshCredentials
      ? { kind: 'renewal_required', connection: decrypted.connection, message: 'The access token has expired; a live sync will renew it.' }
      : { kind: 'reauth_required', connection: decrypted.connection };
  }
  const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
  const bookCurrency = bookCurrencyFrom(wsSnap.data()) ?? '';
  const maxPages = Math.max(1, Math.min(input.maxPages ?? 3, 10));
  const pageSize = Math.max(1, Math.min(input.pageSize ?? 50, 200));
  const records: SyncPreviewRecord[] = [];
  const summary = { import: 0, update: 0, skipUnchanged: 0, skipClosed: 0, quarantine: 0 };
  let cursor = decrypted.connection.syncCursor;
  let pages = 0;
  let hasMore = false;
  // One preview call owns this memory; it is dropped when the call returns, so no server keeps stale entries.
  const previewContext = new Map<string, unknown>();
  for (let p = 0; p < maxPages; p++) {
    let page: Awaited<ReturnType<IntegrationSyncAdapter['pullPage']>>;
    try {
      page = await adapter.pullPage({ db, connection: decrypted.connection, credentials: decrypted.credentials, cursor, pageSize, bookCurrency, dryRun: true, previewContext });
    } catch (err) {
      if (isOAuthReauthError(err)) return { kind: 'reauth_required', connection: decrypted.connection };
      throw err;
    }
    pages++;
    for (const item of page.records) {
      const entityKey = {
        workspaceId: input.workspaceId, provider: decrypted.connection.provider, connectionId: input.connectionId,
        entityType: item.entityType, externalId: item.externalId,
      };
      const contentHash = item.contentHash ?? fingerprintIngestInput(item.input);
      const base = {
        entityType: item.entityType, externalId: item.externalId,
        externalVersion: item.externalVersion ?? null, contentHash,
        commandName: item.commandName, input: previewInput(item.input),
      };
      const ignored = await ignoredDecision(db, input.workspaceId, input.connectionId, item);
      if (ignored) {
        records.push({ ...base, action: 'skip_closed', ignoredExceptionId: ignored.id });
        summary.skipClosed++;
        continue;
      }
      if (item.refusal) {
        records.push({ ...base, action: 'quarantine', reasonCode: item.refusal.reasonCode, message: item.refusal.message });
        summary.quarantine++;
        continue;
      }
      const existing = await findExternalEntityLink(db, entityKey);
      if (existing) {
        const sameVer = item.externalVersion !== undefined && item.externalVersion !== null && existing.externalVersion === item.externalVersion;
        if (sameVer || (existing.contentHash !== null && existing.contentHash === contentHash)) {
          records.push({ ...base, action: 'skip_unchanged', existingInternalId: existing.internalId, commandName: item.commandName });
          summary.skipUnchanged++;
          continue;
        }
        if (!item.onExistingLink) {
          records.push({
            ...base, action: 'quarantine', existingInternalId: existing.internalId, reasonCode: 'VALIDATION_REFUSED',
            message: `External ${item.entityType} ${item.externalId} is already linked to ${existing.internalId}, and no update strategy (onExistingLink) was provided`,
          });
          summary.quarantine++;
          continue;
        }
        const target = item.onExistingLink(existing);
        records.push({ ...base, action: 'update', existingInternalId: existing.internalId, commandName: target.commandName, input: previewInput(target.input) });
        summary.update++;
        continue;
      }
      records.push({ ...base, action: 'import' });
      summary.import++;
    }
    if (page.nextCursor !== null) cursor = page.nextCursor;
    hasMore = page.hasMore;
    if (!page.hasMore) break;
  }
  return {
    kind: 'preview', connectionId: input.connectionId, provider: decrypted.connection.provider,
    cursor: decrypted.connection.syncCursor, nextCursor: hasMore ? cursor : null, hasMore, pages, records, summary,
  };
}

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
  if (db.sandboxId) throw new Error('runIntegrationConnectionSync requires the live database');
  const nowFn = input.now ?? (() => new Date());
  const lease = await claimConnectionSyncLease(db, input.workspaceId, input.connectionId, nowFn());
  if (!lease) return { kind: 'busy' };

  try {
    const decrypted = await getIntegrationCredentials(db, input.workspaceId, input.connectionId, nowFn());
    const adapter = syncAdapters.get(decrypted.connection.provider);
    if (!adapter) return { kind: 'no_adapter' };

    const auth = await refreshIfExpired(
      db,
      input.workspaceId,
      input.connectionId,
      decrypted,
      adapter,
      'Integration credentials have expired; reconnect to resume syncing.',
      nowFn,
    );
    if (!auth.ok) return { kind: 'reauth_required', connection: auth.connection };

    const wsSnap = await db.collection('workspaces').doc(input.workspaceId).get();
    const bookCurrency = bookCurrencyFrom(wsSnap.data()) ?? '';
    const actorUser: RequestUser = input.actorUser ?? {
      uid: String(wsSnap.data()?.uid ?? auth.connection.createdBy ?? 'system'),
      email_verified: true,
    };
    const run = await startIntegrationSyncRun(db, { workspaceId: input.workspaceId, connectionId: input.connectionId, now: nowFn });

    let cursor = auth.connection.syncCursor;
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let quarantinedCount = 0;
    const maxPages = Math.max(1, Math.min(input.maxPages ?? 10, 50));
    const pageSize = Math.max(1, Math.min(input.pageSize ?? 50, 200));

    try {
      for (let p = 0; p < maxPages; p++) {
        const page = await adapter.pullPage({ db, connection: auth.connection, credentials: auth.credentials, cursor, pageSize, bookCurrency });
        for (const item of page.records) {
          const res = await forwardIngest(
            db,
            input.workspaceId,
            input.connectionId,
            auth.connection.provider,
            actorUser,
            item,
            input.registry,
            input.runnerDependencies,
            nowFn,
          );
          if (res.status === 'imported') importedCount++;
          else if (res.status === 'updated') updatedCount++;
          else if (res.status === 'skipped_unchanged' || res.status === 'skipped_closed') skippedCount++;
          else if (res.status === 'quarantined') quarantinedCount++;
        }
        if (page.nextCursor !== null) cursor = page.nextCursor;
        if (!page.hasMore) break;
      }

      return {
        kind: 'completed',
        run: await completeIntegrationSyncRun(db, {
          workspaceId: input.workspaceId,
          runId: run.id,
          status: quarantinedCount > 0 ? 'partial' : 'succeeded',
          nextCursor: cursor,
          importedCount,
          updatedCount,
          skippedCount,
          quarantinedCount,
          now: nowFn,
        }),
      };
    } catch (err) {
      const errorSummary = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
      const failed = await completeIntegrationSyncRun(db, {
        workspaceId: input.workspaceId,
        runId: run.id,
        status: 'failed',
        importedCount,
        updatedCount,
        skippedCount,
        quarantinedCount,
        errorSummary,
        now: nowFn,
      });
      if (isOAuthReauthError(err)) {
        const connection = await markConnectionReauthRequired(
          db,
          input.workspaceId,
          input.connectionId,
          errorSummary || 'Integration authorization revoked; reconnect to resume syncing.',
          nowFn,
        );
        return { kind: 'reauth_required', connection };
      }
      return { kind: 'completed', run: failed };
    }
  } finally {
    await releaseConnectionSyncLease(db, input.workspaceId, input.connectionId, lease, nowFn());
  }
}

export type RetryQuarantinedExceptionOutcome =
  | { ok: true; internalId: string; ingestStatus: 'imported' | 'updated' | 'skipped_unchanged' }
  | { ok: false; status: number; code: string | SyncExceptionReasonCode; message: string };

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
  if (db.sandboxId) throw new Error('retryQuarantinedSyncException requires the live database');
  const nowFn = input.now ?? (() => new Date());
  const exc = (await db.collection('syncExceptions').doc(input.exceptionId).get()).data() as SyncExceptionRecord | undefined;
  if (!exc || exc.workspaceId !== input.workspaceId) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Sync exception not found in this workspace.' };
  }
  if (exc.status !== 'open') {
    return { ok: false, status: 409, code: 'ALREADY_RESOLVED', message: `Sync exception ${exc.id} is already ${exc.status}.` };
  }

  const lease = await claimConnectionSyncLease(db, input.workspaceId, exc.connectionId, nowFn());
  if (!lease) {
    return { ok: false, status: 409, code: 'SYNC_IN_PROGRESS', message: 'A sync is currently in progress for this connection; retry once it finishes.' };
  }

  try {
    let decrypted: Awaited<ReturnType<typeof getIntegrationCredentials>>;
    try {
      decrypted = await getIntegrationCredentials(db, input.workspaceId, exc.connectionId, nowFn());
    } catch (err) {
      return { ok: false, status: 409, code: 'CONNECTION_UNAVAILABLE', message: err instanceof Error ? err.message : 'Integration connection unavailable.' };
    }

    const adapter = syncAdapters.get(decrypted.connection.provider);
    const auth = await refreshIfExpired(
      db,
      input.workspaceId,
      exc.connectionId,
      decrypted,
      adapter,
      'Integration credentials have expired; reconnect before retrying quarantined records.',
      nowFn,
    );
    if (!auth.ok) {
      return { ok: false, status: 409, code: 'REAUTH_REQUIRED', message: 'Integration credentials have expired; reconnect the account before retrying.' };
    }

    let item: ExternalSyncItem | null = null;
    if (adapter?.fetchEntity) {
      try {
        const bookCurrency = bookCurrencyFrom((await db.collection('workspaces').doc(input.workspaceId).get()).data()) ?? '';
        item = await adapter.fetchEntity({
          db,
          connection: auth.connection,
          credentials: auth.credentials,
          entityType: exc.entityType,
          externalId: exc.externalId,
          exception: exc,
          bookCurrency,
        });
      } catch (err) {
        const status = (err as { status?: unknown })?.status;
        const code = (err as { code?: unknown })?.code;
        if (status === 422 && typeof code === 'string' && code) {
          return { ok: false, status: 422, code, message: err instanceof Error ? err.message : 'Unable to retry quarantined record.' };
        }
        throw err;
      }
    }
    if (!item && exc.retryTarget) {
      const t = exc.retryTarget;
      const isUpdate = t.isExistingLinkUpdate === true || /\.update$/i.test(t.commandName);
      item = {
        entityType: exc.entityType,
        externalId: exc.externalId,
        externalVersion: t.externalVersion ?? null,
        contentHash: t.contentHash ?? null,
        commandName: t.commandName,
        input: t.input,
        ...(isUpdate ? { onExistingLink: link => ({ commandName: t.commandName, input: 'id' in t.input ? t.input : { id: link.internalId, ...t.input } }) } : {}),
        diagnosticPayload: exc.sanitizedPayload,
      };
    }
    if (!item) {
      return { ok: false, status: 409, code: 'RETRY_UNAVAILABLE', message: 'No adapter fetch or stored retry command is available for this quarantined record.' };
    }

    const res = await forwardIngest(
      db,
      input.workspaceId,
      exc.connectionId,
      auth.connection.provider,
      input.actorUser,
      item,
      input.registry,
      input.runnerDependencies,
      nowFn,
    );
    if (res.status === 'quarantined') return { ok: false, status: 422, code: res.exception.reasonCode, message: res.refusal.message };
    if (res.status === 'skipped_closed') return { ok: false, status: 409, code: 'ALREADY_RESOLVED', message: `Sync exception ${res.exception.id} is already ${res.exception.status}.` };
    return { ok: true, internalId: res.internalId, ingestStatus: res.status };
  } finally {
    await releaseConnectionSyncLease(db, input.workspaceId, exc.connectionId, lease, nowFn());
  }
}

export interface IntegrationSweepSummary {
  scanned: number;
  synced: number;
  busy: number;
  reauthRequired: number;
  skippedNoAdapter: number;
  /** left alone because the owner stopped automatic work */
  stopped: number;
  failed?: number;
}

export async function sweepScheduledIntegrationSyncs(
  db: Firestore,
  options: { batchSize?: number; maxConnections?: number; now?: () => Date } = {},
): Promise<IntegrationSweepSummary> {
  if (db.sandboxId) throw new Error('sweepScheduledIntegrationSyncs requires the live database');
  const summary: IntegrationSweepSummary = { scanned: 0, synced: 0, busy: 0, reauthRequired: 0, skippedNoAdapter: 0, stopped: 0, failed: 0 };
  if (!(await db.tables()).has('integrationConnections')) return summary;

  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 500));
  const maxConn = options.maxConnections !== undefined ? Math.max(1, options.maxConnections) : Number.POSITIVE_INFINITY;
  let cursorId = '';

  while (summary.scanned < maxConn) {
    const rem = maxConn - summary.scanned;
    const limit = Math.min(batchSize, Number.isFinite(rem) ? rem : batchSize);
    let q = db.collection('integrationConnections').where('status', '==', 'connected');
    if (cursorId) q = q.where('id', '>', cursorId);
    const snap = await q.orderBy('id', 'asc').limit(limit).get();
    if (snap.docs.length === 0) break;

    for (const doc of snap.docs) {
      const conn = doc.data() as IntegrationConnectionRecord;
      cursorId = conn.id || doc.id;
      if (!conn.workspaceId || !conn.id) continue;
      summary.scanned++;
      try {
        // only this nightly round waits while the owner stopped automatic work; a person can still collect by hand
        const workspace = (await db.collection('workspaces').doc(conn.workspaceId).get()).data();
        if (automationStopped(workspace) || booksAtRest(workspace)) { summary.stopped++; continue; }
        const out = await runIntegrationConnectionSync(db, { workspaceId: conn.workspaceId, connectionId: conn.id, now: options.now });
        if (out.kind === 'completed') summary.synced++;
        else if (out.kind === 'busy') summary.busy++;
        else if (out.kind === 'reauth_required') summary.reauthRequired++;
        else if (out.kind === 'no_adapter') summary.skippedNoAdapter++;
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
    if (snap.docs.length < limit) break;
  }
  return summary;
}
