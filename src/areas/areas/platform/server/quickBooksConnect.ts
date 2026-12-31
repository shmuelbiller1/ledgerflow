/**
 * OPEN-1209 (BK-02): connecting one QuickBooks Online company to a workspace.
 *
 * The sign-in is Intuit's OAuth2 authorization-code flow. The `state` value carries the connection id
 * and a random nonce; only the nonce's SHA-256 hash and the hash of the browser-binding cookie are kept
 * (encrypted in the connection vault), the state expires after ten minutes, and both are consumed
 * before the code is exchanged, so a replayed or forged callback cannot attach a company to a workspace.
 *
 * Tokens are stored encrypted by the vault (`upsertIntegrationConnection`); the public connection
 * record never carries them. Refreshing an expired token is done by the sync adapter, and a
 * 401/`invalid_grant` makes the next sync ask the person to reconnect.
 */
import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';
import { guardEffect } from '../../../server/services/sandboxEffects';
import { SecurityService } from '../../../services/securityService';
import { getTrustedAppUrl } from '../../../server/utils/urlHelper';
import {
  disconnectIntegrationConnection,
  getIntegrationCredentials,
  listIntegrationConnections,
  upsertIntegrationConnection,
  type IntegrationConnectionRecord,
  type PublicIntegrationConnection,
} from '../../../server/integrations/connectionVault';
import {
  QUICKBOOKS_SCOPE,
  QuickBooksRequestError,
  getQuickBooksClient,
  isQuickBooksRealmId,
  quickBooksAuthorizeUrl,
  requireQuickBooksConfig,
  stateHash,
  tokenMaterial,
} from './quickBooksClient';

const STATE_TTL_MS = 10 * 60 * 1000;
const CONNECTION_ID = /^[A-Za-z0-9_]{1,100}$/;
const NONCE = /^[0-9a-f]{48}$/;

export interface StartQuickBooksConnectResult {
  connection: PublicIntegrationConnection;
  connectUrl: string;
  expiresAt: string;
}

/** The address QuickBooks sends the person back to must be this app (or localhost outside production). */
export function assertQuickBooksCallbackUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new QuickBooksRequestError('callbackUrl must be a valid URL.', 400, 'INVALID_INPUT');
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (local && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    if (process.env.NODE_ENV === 'production') throw new QuickBooksRequestError("callbackUrl must be on this app's address.", 400, 'INVALID_INPUT');
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') throw new QuickBooksRequestError('callbackUrl must use HTTPS.', 400, 'INVALID_INPUT');
  let trustedOrigin: string;
  try {
    trustedOrigin = new URL(getTrustedAppUrl()).origin;
  } catch {
    throw new QuickBooksRequestError("callbackUrl must be on this app's address.", 400, 'INVALID_INPUT');
  }
  if (!trustedOrigin || parsed.origin !== trustedOrigin) {
    throw new QuickBooksRequestError("callbackUrl must be on this app's address.", 400, 'INVALID_INPUT');
  }
  return parsed.toString();
}

async function quickBooksConnection(db: Firestore, workspaceId: string, connectionId?: string) {
  if (connectionId) {
    const doc = (await db.collection('integrationConnections').doc(connectionId).get()).data() as IntegrationConnectionRecord | undefined;
    return doc && doc.workspaceId === workspaceId && doc.provider === 'quickbooks' ? doc : undefined;
  }
  const all = await listIntegrationConnections(db, workspaceId);
  const found = all.find(connection => connection.provider === 'quickbooks' && connection.status !== 'disconnected');
  return found ? ((await db.collection('integrationConnections').doc(found.id).get()).data() as IntegrationConnectionRecord | undefined) : undefined;
}

/** Starts a sign-in: stores a pending connection and answers the Intuit sign-in address. */
export async function startQuickBooksConnect(
  db: Firestore,
  input: { workspaceId: string; actorUid: string; callbackUrl: string; browserBindingToken: string; now?: () => Date },
): Promise<StartQuickBooksConnectResult> {
  const now = input.now ?? (() => new Date());
  if (!input.browserBindingToken) {
    throw new QuickBooksRequestError('The QuickBooks sign-in could not be tied to this browser. Start the connection again from the app.', 400, 'INVALID_INPUT');
  }
  const config = requireQuickBooksConfig();
  guardEffect({ kind: 'integration', action: 'quickbooks.connect.start', target: input.workspaceId }, db);
  const callbackUrl = assertQuickBooksCallbackUrl(input.callbackUrl);
  const existing = await quickBooksConnection(db, input.workspaceId);
  if (existing?.status === 'connected') {
    throw new QuickBooksRequestError('QuickBooks is already connected; disconnect it before connecting another company.', 409, 'ALREADY_CONNECTED');
  }
  const connectionId = existing?.id ?? `intconn_${crypto.randomUUID().replace(/-/g, '')}`;
  const nonce = crypto.randomBytes(24).toString('hex');
  const state = `${connectionId}.${nonce}`;
  const expiresAt = new Date(now().getTime() + STATE_TTL_MS).toISOString();
  const connection = await upsertIntegrationConnection(db, {
    connectionId,
    workspaceId: input.workspaceId,
    provider: 'quickbooks',
    displayName: existing?.displayName || 'QuickBooks Online',
    externalAccountId: existing?.externalAccountId ?? null,
    status: 'pending_auth',
    scopes: [QUICKBOOKS_SCOPE],
    credentials: {
      extra: {
        oauthStateHash: stateHash(nonce),
        oauthBindHash: stateHash(input.browserBindingToken),
        oauthStateExpiresAt: expiresAt,
        environment: config.environment,
      },
    },
    metadata: { ...(existing?.metadata ?? {}), callbackUrl, environment: config.environment },
    actorUid: input.actorUid,
    now,
  });
  return { connection, connectUrl: quickBooksAuthorizeUrl(config, state), expiresAt };
}

/** Consumes the one-time state and exchanges the code; returns the connected company and where to send the person. */
export async function completeQuickBooksConnect(
  db: Firestore,
  input: { state: string; code: string; realmId: string; browserBindingToken: string; now?: () => Date },
): Promise<{ connection: PublicIntegrationConnection; workspaceId: string; redirectUrl: string }> {
  const now = input.now ?? (() => new Date());
  const { state, code, realmId, browserBindingToken } = input;
  const dot = state.indexOf('.');
  const connectionId = dot > 0 ? state.slice(0, dot) : '';
  const nonce = dot > 0 ? state.slice(dot + 1) : '';
  if (!CONNECTION_ID.test(connectionId) || !NONCE.test(nonce) || !code || !isQuickBooksRealmId(realmId)) {
    throw new QuickBooksRequestError('The QuickBooks sign-in link is not valid. Start the connection again from the app.', 400, 'INVALID_STATE');
  }
  const ref = db.collection('integrationConnections').doc(connectionId);
  const record = (await ref.get()).data() as IntegrationConnectionRecord | undefined;
  if (!record || record.provider !== 'quickbooks' || record.status !== 'pending_auth' || !record.credentialsEncrypted) {
    throw new QuickBooksRequestError('The QuickBooks sign-in link is not valid or was already used. Start the connection again from the app.', 400, 'INVALID_STATE');
  }
  const expectedHash = stateHash(nonce);
  const expectedBind = browserBindingToken ? stateHash(browserBindingToken) : '';
  const hashMatches = (saved: string, expected: string): boolean =>
    expected !== '' && saved.length === expected.length && crypto.timingSafeEqual(Buffer.from(saved, 'utf8'), Buffer.from(expected, 'utf8'));
  const readState = (credentialsEncrypted: string): { ok: boolean; credentials: Record<string, unknown> } => {
    try {
      const credentials = JSON.parse(SecurityService.decryptSensitiveField(credentialsEncrypted)) as { extra?: Record<string, string> };
      const extra = credentials.extra ?? {};
      const saved = String(extra.oauthStateHash ?? '');
      const savedBind = String(extra.oauthBindHash ?? '');
      const expiresAt = Date.parse(String(extra.oauthStateExpiresAt ?? ''));
      const ok =
        hashMatches(saved, expectedHash) &&
        hashMatches(savedBind, expectedBind) &&
        Number.isFinite(expiresAt) &&
        expiresAt >= now().getTime();
      return { ok, credentials: credentials as Record<string, unknown> };
    } catch {
      return { ok: false, credentials: {} };
    }
  };
  if (!readState(record.credentialsEncrypted).ok) {
    throw new QuickBooksRequestError('The QuickBooks sign-in link has expired, was already used, or belongs to another browser. Start the connection again from the app.', 400, 'INVALID_STATE');
  }
  // consume the state before anything else: a second callback with the same link can never use it
  const consumed = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const current = snap.data() as IntegrationConnectionRecord | undefined;
    if (!current || current.provider !== 'quickbooks' || current.status !== 'pending_auth' || !current.credentialsEncrypted) return false;
    const state2 = readState(current.credentialsEncrypted);
    if (!state2.ok) return false;
    const credentials = state2.credentials as { extra?: Record<string, string> };
    const extra = { ...(credentials.extra ?? {}) };
    delete extra.oauthStateHash;
    delete extra.oauthBindHash;
    delete extra.oauthStateExpiresAt;
    tx.set(ref, {
      ...current,
      credentialsEncrypted: SecurityService.encryptSensitiveField(JSON.stringify({ ...credentials, extra })),
      updatedAt: now().toISOString(),
    });
    return true;
  });
  if (!consumed) {
    throw new QuickBooksRequestError('The QuickBooks sign-in link has expired or was already used. Start the connection again from the app.', 400, 'INVALID_STATE');
  }
  // A connection may never change company in place: links are keyed by connection id + QuickBooks id,
  // and small ids repeat in every company, so accepting another realm would overwrite records.
  if (record.externalAccountId && record.externalAccountId !== realmId) {
    throw new QuickBooksRequestError('This QuickBooks connection is for another company. Disconnect it before connecting a different company.', 409, 'CONNECTION_IDENTITY_MISMATCH');
  }
  const config = requireQuickBooksConfig();
  const callbackUrl = assertQuickBooksCallbackUrl(String(record.metadata?.callbackUrl ?? ''));
  const client = getQuickBooksClient();
  const tokens = await client.exchangeCode({ code, redirectUri: config.redirectUri });
  const info = await client.companyInfo({ realmId, accessToken: tokens.access_token });
  if (!info.homeCurrency) {
    throw new QuickBooksRequestError('QuickBooks did not return the company currency, so nothing was connected. Try again.', 502, 'QUICKBOOKS_BAD_RESPONSE');
  }
  // Disconnect then connect the same company again: reuse its old connection id so its external links
  // are recognised, and start the sync cursor from the beginning. A different company gets a new id.
  const all = await listIntegrationConnections(db, record.workspaceId);
  const previousSameCompany = all.find(connection =>
    connection.provider === 'quickbooks' && connection.status === 'disconnected' && connection.externalAccountId === realmId,
  );
  const targetConnectionId = previousSameCompany?.id ?? connectionId;
  const reconnected = targetConnectionId !== connectionId;
  const previous = (await getIntegrationCredentials(db, record.workspaceId, targetConnectionId, now()).catch(() => null))?.credentials;
  const credentials = tokenMaterial(tokens, { refreshToken: previous?.refreshToken, extra: { realmId, environment: config.environment } }, now());
  if (reconnected) await ref.delete();
  const connection = await upsertIntegrationConnection(db, {
    connectionId: targetConnectionId,
    workspaceId: record.workspaceId,
    actorUid: record.createdBy,
    provider: 'quickbooks',
    displayName: info.name || record.displayName,
    externalAccountId: realmId,
    status: 'connected',
    scopes: [QUICKBOOKS_SCOPE],
    credentials,
    metadata: {
      ...(previousSameCompany?.metadata ?? {}),
      ...(record.metadata ?? {}),
      realmId,
      companyName: info.name,
      homeCurrency: info.homeCurrency,
      environment: config.environment,
      connectedAt: now().toISOString(),
    },
    ...(reconnected ? { resetSyncCursor: true } : {}),
    now,
  });
  const redirect = new URL(callbackUrl);
  redirect.searchParams.set('quickbooks', 'connected');
  redirect.searchParams.set('connectionId', connection.id);
  return { connection, workspaceId: record.workspaceId, redirectUrl: redirect.toString() };
}

/** Disconnects a QuickBooks connection: revokes the token at Intuit when possible, then wipes the stored tokens. */
export async function disconnectQuickBooks(
  db: Firestore,
  input: { workspaceId: string; connectionId: string; actorUid: string; now?: () => Date },
): Promise<{ connection: PublicIntegrationConnection }> {
  const now = input.now ?? (() => new Date());
  guardEffect({ kind: 'integration', action: 'quickbooks.disconnect', target: input.connectionId }, db);
  const record = await quickBooksConnection(db, input.workspaceId, input.connectionId);
  if (!record) throw new QuickBooksRequestError('QuickBooks connection not found in this workspace.', 404, 'NOT_FOUND');
  try {
    const decrypted = await getIntegrationCredentials(db, input.workspaceId, record.id, now());
    const token = decrypted.credentials.refreshToken || decrypted.credentials.accessToken;
    if (token) await getQuickBooksClient().revoke(token);
  } catch {
    // best-effort revoke: the local disconnect below still happens; a token Intuit already forgot is not kept here either
  }
  const connection = await disconnectIntegrationConnection(db, input.workspaceId, record.id, now);
  return { connection };
}
