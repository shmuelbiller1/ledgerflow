import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { Firestore } from '../db/firestore';

export const INTEGRATION_PROVIDERS = [
  'stripe',
  'quickbooks',
  'xero',
  'shopify',
  'plaid',
  'gocardless',
  'gmail',
  'csv_import',
  'custom',
] as const;

export type IntegrationProvider = typeof INTEGRATION_PROVIDERS[number];
export type IntegrationConnectionStatus =
  | 'connected'
  | 'pending_auth'
  | 'reauth_required'
  | 'disconnected'
  | 'error';

export interface IntegrationCredentialMaterial {
  accessToken?: string;
  refreshToken?: string;
  apiKey?: string;
  webhookSecret?: string;
  expiresAt?: string | null;
  tokenType?: string;
  extra?: Record<string, string>;
}

export interface IntegrationConnectionRecord {
  id: string;
  workspaceId: string;
  provider: IntegrationProvider;
  displayName: string;
  externalAccountId: string | null;
  status: IntegrationConnectionStatus;
  scopes: string[];
  credentialsEncrypted: string | null;
  credentialLastFour: string | null;
  tokenExpiresAt: string | null;
  syncCursor: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicIntegrationConnection = Omit<IntegrationConnectionRecord, 'credentialsEncrypted'>;

function redactConnection(record: IntegrationConnectionRecord): PublicIntegrationConnection {
  const { credentialsEncrypted: _redacted, ...rest } = record;
  void _redacted;
  return rest;
}

function extractCredentialLastFour(credentials: IntegrationCredentialMaterial): string | null {
  const primary = credentials.accessToken || credentials.apiKey || credentials.refreshToken || credentials.webhookSecret;
  if (!primary || primary.length < 4) return null;
  return primary.slice(-4);
}

export function isCredentialExpired(
  credentials: Pick<IntegrationCredentialMaterial, 'expiresAt'>,
  options: { now?: Date; skewSeconds?: number } = {},
): boolean {
  if (!credentials.expiresAt) return false;
  const expiresMs = Date.parse(credentials.expiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  const nowMs = (options.now ?? new Date()).getTime();
  const skewMs = (options.skewSeconds ?? 60) * 1000;
  return nowMs + skewMs >= expiresMs;
}

export async function upsertIntegrationConnection(
  db: Firestore,
  input: {
    connectionId?: string;
    workspaceId: string;
    actorUid: string;
    provider: IntegrationProvider;
    displayName: string;
    externalAccountId?: string | null;
    status?: IntegrationConnectionStatus;
    scopes?: string[];
    credentials: IntegrationCredentialMaterial;
    metadata?: Record<string, string | number | boolean | null>;
    now?: () => Date;
    /**
     * A sign-in that is not connected (pending or ended) may be replaced by a new account at the provider: a
     * reconnect. The connection keeps its id, cursor and links. A connected one is never rebound. `onRebind`
     * hears the account id that was replaced (inside the transaction, so the last call is the one that stuck).
     */
    rebind?: { onRebind: (previousExternalAccountId: string | null) => void };
    /** A reconnected account reads from the start again, so an old cursor does not skip records. */
    resetSyncCursor?: boolean;
  },
): Promise<PublicIntegrationConnection> {
  if (!input.workspaceId.trim()) {
    throw Object.assign(new Error('workspaceId is required'), { status: 400, code: 'INVALID_INPUT' });
  }
  if (!input.displayName.trim()) {
    throw Object.assign(new Error('displayName is required'), { status: 400, code: 'INVALID_INPUT' });
  }

  const nowIso = (input.now?.() ?? new Date()).toISOString();
  const id = input.connectionId?.trim() || `intconn_${crypto.randomUUID().replace(/-/g, '')}`;
  const encryptedPayload = SecurityService.encryptSensitiveField(JSON.stringify(input.credentials));
  const lastFour = extractCredentialLastFour(input.credentials);

  const saved = await db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(id);
    const snap = await tx.get(ref);
    const existing = snap.data() as IntegrationConnectionRecord | undefined;
    if (existing && existing.workspaceId !== input.workspaceId) {
      throw Object.assign(new Error('Integration connection belongs to another workspace'), { status: 403, code: 'FORBIDDEN' });
    }
    if (existing && existing.provider !== input.provider) {
      throw Object.assign(
        new Error(`Cannot change provider of existing connection from ${existing.provider} to ${input.provider}`),
        { status: 409, code: 'CONNECTION_IDENTITY_MISMATCH' },
      );
    }
    const requestedExternalAccountId = input.externalAccountId !== undefined ? input.externalAccountId : undefined;
    const changesAccount =
      Boolean(existing?.externalAccountId) &&
      requestedExternalAccountId !== undefined &&
      requestedExternalAccountId !== existing?.externalAccountId;
    if (existing && changesAccount && input.rebind && existing.status === 'connected') {
      throw Object.assign(new Error('This connection is connected; disconnect it before signing in again'), { status: 409, code: 'ALREADY_CONNECTED' });
    }
    if (input.rebind) input.rebind.onRebind(changesAccount ? existing?.externalAccountId ?? null : null);
    if (
      existing
      && changesAccount
      && !input.rebind
    ) {
      throw Object.assign(
        new Error('Cannot rebind an existing integration connection to a different external account; create a new connection instead'),
        { status: 409, code: 'CONNECTION_IDENTITY_MISMATCH' },
      );
    }

    const mergedMeta =
      input.metadata !== undefined
        ? { ...(existing?.metadata ?? {}), ...input.metadata }
        : existing?.metadata;
    const next: IntegrationConnectionRecord = {
      id,
      workspaceId: input.workspaceId,
      provider: input.provider,
      displayName: input.displayName.trim().slice(0, 120),
      externalAccountId: input.externalAccountId ?? existing?.externalAccountId ?? null,
      status: input.status ?? 'connected',
      scopes: [...new Set(input.scopes ?? existing?.scopes ?? [])],
      credentialsEncrypted: encryptedPayload,
      credentialLastFour: lastFour,
      tokenExpiresAt: input.credentials.expiresAt ?? null,
      syncCursor: input.resetSyncCursor ? null : existing?.syncCursor ?? null,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
      lastError: null,
      ...(mergedMeta ? { metadata: mergedMeta } : {}),
      createdBy: existing?.createdBy ?? input.actorUid,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return next;
  });

  return redactConnection(saved);
}

/**
 * Server-only credential unsealing for connector jobs/handlers. Enforces strict workspace ownership
 * and refuses disconnected connections.
 */
export async function getIntegrationCredentials(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  /** the caller's clock, so a sync run judges token expiry by the same time it leases and stamps with */
  now?: Date,
): Promise<{
  connection: PublicIntegrationConnection;
  credentials: IntegrationCredentialMaterial;
  expired: boolean;
}> {
  const snap = await db.collection('integrationConnections').doc(connectionId).get();
  const record = snap.data() as IntegrationConnectionRecord | undefined;
  if (!record || record.workspaceId !== workspaceId) {
    throw Object.assign(new Error('Integration connection not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (record.status === 'disconnected' || !record.credentialsEncrypted) {
    throw Object.assign(new Error('Integration connection is disconnected'), { status: 409, code: 'CONNECTION_DISCONNECTED' });
  }
  const decryptedJson = SecurityService.decryptSensitiveField(record.credentialsEncrypted);
  const credentials = JSON.parse(decryptedJson) as IntegrationCredentialMaterial;
  return {
    connection: redactConnection(record),
    credentials,
    expired: isCredentialExpired(credentials, { now }),
  };
}

async function updateWorkspaceConnection(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  now: () => Date,
  patch: (record: IntegrationConnectionRecord, nowIso: string) => IntegrationConnectionRecord,
): Promise<PublicIntegrationConnection> {
  const nowIso = now().toISOString();
  const updated = await db.runTransaction(async tx => {
    const ref = db.collection('integrationConnections').doc(connectionId);
    const snap = await tx.get(ref);
    const record = snap.data() as IntegrationConnectionRecord | undefined;
    if (!record || record.workspaceId !== workspaceId) {
      throw Object.assign(new Error('Integration connection not found'), { status: 404, code: 'NOT_FOUND' });
    }
    const next = patch(record, nowIso);
    tx.set(ref, next);
    return next;
  });
  return redactConnection(updated);
}

export async function rotateIntegrationCredentials(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  credentials: IntegrationCredentialMaterial,
  now: () => Date = () => new Date(),
): Promise<PublicIntegrationConnection> {
  const encryptedPayload = SecurityService.encryptSensitiveField(JSON.stringify(credentials));
  const lastFour = extractCredentialLastFour(credentials);
  return updateWorkspaceConnection(db, workspaceId, connectionId, now, (record, nowIso) => ({
    ...record,
    status: 'connected',
    credentialsEncrypted: encryptedPayload,
    credentialLastFour: lastFour,
    tokenExpiresAt: credentials.expiresAt ?? null,
    lastError: null,
    updatedAt: nowIso,
  }));
}

export async function markConnectionReauthRequired(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  reason: string,
  now: () => Date = () => new Date(),
): Promise<PublicIntegrationConnection> {
  return updateWorkspaceConnection(db, workspaceId, connectionId, now, (record, nowIso) => ({
    ...record,
    status: 'reauth_required',
    lastError: SecurityService.scrubPII(reason).slice(0, 500),
    updatedAt: nowIso,
  }));
}

/**
 * Revokes and wipes stored encrypted credentials while keeping connection lineage so historical
 * `externalEntityLinks` and `integrationSyncRuns` remain auditable.
 */
export async function disconnectIntegrationConnection(
  db: Firestore,
  workspaceId: string,
  connectionId: string,
  now: () => Date = () => new Date(),
): Promise<PublicIntegrationConnection> {
  return updateWorkspaceConnection(db, workspaceId, connectionId, now, (record, nowIso) => ({
    ...record,
    status: 'disconnected',
    credentialsEncrypted: null,
    credentialLastFour: null,
    tokenExpiresAt: null,
    updatedAt: nowIso,
  }));
}

export async function listIntegrationConnections(
  db: Firestore,
  workspaceId: string,
): Promise<PublicIntegrationConnection[]> {
  const snap = await db.collection('integrationConnections').where('workspaceId', '==', workspaceId).get();
  return snap.docs
    .map(doc => doc.data() as IntegrationConnectionRecord)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(redactConnection);
}
