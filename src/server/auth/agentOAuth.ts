/**
 * Section E (#1470): OAuth discovery and dynamic client registration for outside assistants.
 *
 * A public client (Claude, ChatGPT, Cursor or any MCP host) discovers the authorization server,
 * registers its redirect URIs, sends the person to the consent screen, and exchanges the code +
 * PKCE verifier at the standard token endpoint. Registration records are server-only rows in the
 * existing private agentClients table (workspaceId "__oauth__") and never grant access by
 * themselves: an owner still consents in the app, and the resulting grant is the only credential.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { BRAND } from '../../config/brand';
import type { Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import {
  AGENT_CLIENTS_COLLECTION, AgentGrantRefused, agentClientIdFor, consentAgentGrant, partnerWorkSchema,
} from './agentGrant';
import {
  PARTNER_API_BASE, PARTNER_CODE_TTL_SECONDS, PARTNER_CONTRACT_VERSION, PARTNER_DEFAULT_FIELDS, PARTNER_DEFAULT_OPERATIONS,
  PARTNER_OPERATION_NAMES, offeredOperations, PARTNER_OAUTH_AUTHORIZE_ENDPOINT, PARTNER_OAUTH_AUTHORIZE_PATH, PARTNER_OAUTH_REGISTER_ENDPOINT,
  PARTNER_PROTECTED_RESOURCE_METADATA_PATH, PARTNER_SOURCES_DEFAULT, type PartnerOAuthClientMetadata, type PartnerOAuthDiscovery,
  withNeededOperations, type PartnerOperation,
} from '../../lib/agentPartnerContract';

export const OAUTH_CLIENT_WORKSPACE_ID = '__oauth__';

export interface OAuthClientRecord {
  id: string;
  kind: 'oauth_registration';
  workspaceId: typeof OAUTH_CLIENT_WORKSPACE_ID;
  clientId: string;
  name: string;
  version?: string;
  redirectUris: string[];
  scope?: PartnerOperation[];
  grantTypes: string[];
  responseTypes: string[];
  status: 'active' | 'disabled';
  createdBy: 'oauth-registration';
  createdAt: string;
  updatedAt: string;
}

const redirectUriSchema = z.string().trim().min(8).max(500).url().refine(value => {
  try {
    const url = new URL(value);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    return false;
  } catch { return false; }
}, 'Use an https redirect URI, or http on localhost/127.0.0.1 for a local client');

/** Empty text counts as "not given": several clients register `client_uri: ""`. */
const optionalClientText = (max: number) => z.string().trim().max(max).optional().catch(undefined);

/**
 * RFC 7591: a server ignores metadata it does not understand and answers with what it registered.
 * So unknown fields, grant types and sign-in methods are dropped here instead of refusing the app;
 * only the name, the redirect addresses and `authorization_code` decide.
 */
export const oauthRegistrationSchema = z.object({
  client_name: z.string().trim().min(1).max(200).transform(name => name.slice(0, 80)).default('Unnamed app'),
  redirect_uris: z.array(redirectUriSchema).min(1).max(10),
  grant_types: z.array(z.string().max(100)).max(10).optional(),
  response_types: z.array(z.string().max(100)).max(10).optional(),
  scope: z.string().trim().max(1000).optional(),
  software_version: optionalClientText(40),
});

function scopesOf(scope: string | undefined): PartnerOperation[] | undefined {
  if (scope === undefined) return undefined;
  const values = [...new Set(scope.split(/\s+/).filter(Boolean))];
  if (!values.length) return undefined;
  // RFC 6749 section 3.3: scopes this server does not know (such as offline_access) are left out, and
  // the answer names what was granted. A request with nothing known falls back to the read-only default.
  const known = values.filter((value): value is PartnerOperation => (PARTNER_OPERATION_NAMES as string[]).includes(value));
  return known.length ? known : undefined;
}

function clientDocId(clientId: string): string {
  return agentClientIdFor(OAUTH_CLIENT_WORKSPACE_ID, clientId);
}

export function oauthClientMetadata(record: OAuthClientRecord): PartnerOAuthClientMetadata {
  return {
    client_id: record.clientId,
    client_name: record.name,
    redirect_uris: record.redirectUris,
    grant_types: record.grantTypes,
    response_types: record.responseTypes,
    token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(Date.parse(record.createdAt) / 1000),
    ...(record.scope?.length ? { scope: record.scope.join(' ') } : {}),
  };
}

/** RFC 7591 dynamic client registration: public clients only, validated redirect URIs, no secret. */
export async function registerOAuthClient(db: Firestore, rawInput: unknown, now = Date.now()): Promise<OAuthClientRecord> {
  const parsed = oauthRegistrationSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid client registration', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  if (new Set(input.redirect_uris).size !== input.redirect_uris.length) {
    throw new AgentGrantRefused('List each redirect URI once', 400, 'INVALID_INPUT');
  }
  const grantTypes = (input.grant_types?.length ? input.grant_types : ['authorization_code', 'refresh_token'])
    .filter(type => type === 'authorization_code' || type === 'refresh_token');
  if (!grantTypes.includes('authorization_code')) throw new AgentGrantRefused('authorization_code is the supported grant type', 400, 'INVALID_INPUT');
  const scope = scopesOf(input.scope);
  const at = new Date(now).toISOString();
  const clientId = `lfapp_${crypto.randomBytes(18).toString('base64url')}`;
  const record: OAuthClientRecord = {
    id: clientDocId(clientId), kind: 'oauth_registration', workspaceId: OAUTH_CLIENT_WORKSPACE_ID,
    clientId, name: input.client_name, ...(input.software_version ? { version: input.software_version } : {}),
    redirectUris: [...new Set(input.redirect_uris)], ...(scope ? { scope: withNeededOperations(scope) } : {}),
    grantTypes: [...new Set(grantTypes)], responseTypes: ['code'], status: 'active', createdBy: 'oauth-registration',
    createdAt: at, updatedAt: at,
  };
  await db.collection(AGENT_CLIENTS_COLLECTION).doc(record.id).set(record as unknown as Record<string, unknown>);
  return record;
}

/** RFC 8252 section 7.3: an app on this computer may come back on another port of the same loopback address. */
export function redirectMatches(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  try {
    const a = new URL(registered); const b = new URL(asked);
    return a.protocol === 'http:' && b.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(a.hostname)
      && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search
      && !b.hash && !b.username && !b.password;
  } catch { return false; }
}

/** Registering needs no account, so a registration nobody ever approved is removed after thirty days. */
export async function removeUnusedOAuthClients(db: Firestore, now = Date.now()): Promise<number> {
  const removed = await db.pool.query(
    `delete from ${db.tableSource('agentClients')} c where c.data->>'kind' = 'oauth_registration' and c.data->>'createdAt' < $1
       and not exists (select 1 from ${db.tableSource('agentClients')} used where used.data->>'clientId' = c.data->>'clientId' and used.id <> c.id)`,
    [new Date(now - 30 * 86_400_000).toISOString()],
  );
  return removed.rowCount ?? 0;
}

export async function getOAuthClient(db: Firestore, clientId: string, redirectUri?: string): Promise<OAuthClientRecord> {
  if (!/^lfapp_[A-Za-z0-9_-]{16,80}$/.test(clientId)) throw new AgentGrantRefused('Unknown OAuth client', 401, 'INVALID_GRANT');
  const record = (await db.collection(AGENT_CLIENTS_COLLECTION).doc(clientDocId(clientId)).get()).data() as unknown as OAuthClientRecord | undefined;
  if (!record || record.kind !== 'oauth_registration' || record.clientId !== clientId || record.status !== 'active') {
    throw new AgentGrantRefused('Unknown OAuth client', 401, 'INVALID_GRANT');
  }
  if (redirectUri !== undefined && !record.redirectUris.some(registered => redirectMatches(registered, redirectUri))) {
    throw new AgentGrantRefused('redirect_uri does not match the registered client', 400, 'INVALID_GRANT');
  }
  return record;
}

/** RFC 6749 sets no limit; this one only keeps the answer an address every browser opens. */
const PARTNER_STATE_MAX = 8000;

const authorizeSchema = z.object({
  workspaceId: z.string().trim().min(1).max(200),
  clientId: z.string().trim().min(3).max(80),
  redirectUri: z.string().trim().url().max(500),
  responseType: z.literal('code').optional(),
  // the app's own text, handed back exactly as it came; Gemini's is about 1,400 characters long
  state: z.string().max(PARTNER_STATE_MAX).optional(),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  codeChallengeMethod: z.literal('S256').optional(),
  scope: z.string().trim().max(500).optional(),
  purpose: z.string().trim().min(3).max(200).optional(),
  /** what the owner calls this connection; the history shows it, never the app's own claim alone */
  name: z.string().trim().min(1).max(80).optional(),
  operations: z.array(z.enum(PARTNER_OPERATION_NAMES as [PartnerOperation, ...PartnerOperation[]])).max(10).optional(),
  work: partnerWorkSchema.optional(),
  expiresInDays: z.number().int().min(1).max(90).optional(),
  addSafe: z.boolean().optional(),
}).strict();

export async function authorizeOAuthClient(
  db: Firestore,
  actor: { uid: string; email?: string; aal?: unknown },
  rawInput: unknown,
  now = Date.now(),
): Promise<{ redirectUrl: string; grantId: string; codeExpiresAt: string; contractVersion: string; mcpEndpoint: string }> {
  const parsed = authorizeSchema.safeParse(rawInput);
  if (!parsed.success) {
    // which part, never what it said: without this a refused "Allow" is only a 400 in the log
    logger.warn('connect app refused', { fields: parsed.error.issues.map(issue => `${issue.path.join('.')}:${issue.code}`) });
    throw new AgentGrantRefused('Invalid authorization request', 400, 'INVALID_INPUT', parsed.error.issues);
  }
  const input = parsed.data;
  if (input.responseType && input.responseType !== 'code') throw new AgentGrantRefused('Only response_type=code is supported', 400, 'INVALID_INPUT');
  if (input.codeChallengeMethod && input.codeChallengeMethod !== 'S256') throw new AgentGrantRefused('Use PKCE S256', 400, 'INVALID_INPUT');
  const client = await getOAuthClient(db, input.clientId, input.redirectUri);
  const allowedScope: PartnerOperation[] = offeredOperations(client.scope);
  const requestedScope = input.operations ?? scopesOf(input.scope) ?? PARTNER_DEFAULT_OPERATIONS.filter(operation => allowedScope.includes(operation));
  const operations = requestedScope.filter(operation => allowedScope.includes(operation));
  if (operations.length !== requestedScope.length) {
    throw new AgentGrantRefused('The requested scope is not allowed for this client', 403, 'FORBIDDEN', { allowedScope });
  }
  if (operations.includes('bills.propose') && !operations.includes('evidence.submit')) {
    throw new AgentGrantRefused('bills.propose requires evidence.submit', 400, 'INVALID_INPUT');
  }
  // consentAgentGrant enforces workspace ownership and creates the independently revocable grant.
  const consent = await consentAgentGrant(db, input.workspaceId, actor, {
    clientId: client.clientId, clientName: input.name ?? client.name, ...(client.version ? { clientVersion: client.version } : {}),
    redirectUri: input.redirectUri, purpose: input.purpose ?? `Connected app ${client.name}`,
    operations, fields: [...PARTNER_DEFAULT_FIELDS], sources: [...PARTNER_SOURCES_DEFAULT],
    ...(input.work ? { work: input.work } : {}),
    ...(input.expiresInDays ? { expiresInDays: input.expiresInDays } : {}), ...(input.addSafe ? { addSafe: true } : {}),
    codeChallenge: input.codeChallenge, codeChallengeMethod: 'S256',
  }, now);
  const redirect = new URL(input.redirectUri);
  redirect.searchParams.set('code', consent.authorizationCode);
  if (input.state) redirect.searchParams.set('state', input.state);
  redirect.searchParams.set('grant_id', consent.grant.id);
  redirect.searchParams.set('workspace_id', consent.grant.workspaceId);
  return {
    redirectUrl: redirect.toString(), grantId: consent.grant.id, codeExpiresAt: consent.codeExpiresAt,
    contractVersion: PARTNER_CONTRACT_VERSION, mcpEndpoint: `${PARTNER_API_BASE}/mcp`,
  };
}

export function oauthAuthorizationServerMetadata(origin: string): PartnerOAuthDiscovery {
  const base = origin.replace(/\/$/, '');
  return {
    issuer: base,
    authorization_endpoint: `${base}${PARTNER_OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${base}${PARTNER_API_BASE}/oauth/token`,
    registration_endpoint: `${base}${PARTNER_OAUTH_REGISTER_ENDPOINT}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...PARTNER_OPERATION_NAMES],
  };
}

export function oauthProtectedResourceMetadata(origin: string) {
  const base = origin.replace(/\/$/, '');
  return {
    resource: `${base}${PARTNER_API_BASE}/mcp`,
    resource_name: BRAND.name,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    scopes_supported: [...PARTNER_OPERATION_NAMES],
    authorization_endpoint: `${base}${PARTNER_OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${base}${PARTNER_API_BASE}/oauth/token`,
    registration_endpoint: `${base}${PARTNER_OAUTH_REGISTER_ENDPOINT}`,
    protected_resource_metadata: `${base}${PARTNER_PROTECTED_RESOURCE_METADATA_PATH}`,
    authorization_server_metadata: `${base}/.well-known/oauth-authorization-server`,
    oauth_authorize_endpoint: `${base}${PARTNER_OAUTH_AUTHORIZE_ENDPOINT}`,
    code_ttl_seconds: PARTNER_CODE_TTL_SECONDS,
  };
}
