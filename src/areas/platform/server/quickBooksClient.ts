/**
 * OPEN-1209 (BK-02): the QuickBooks Online API client (OAuth2 + Accounting API queries).
 *
 * One shared client like the Plaid one (`src/areas/banking/server/plaidClient.ts`): tests replace it with
 * `setQuickBooksClientForTests`, so no test loads provider credentials or touches the network.
 *
 * Server settings (never in a file or the repository):
 * - QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET: the Intuit Developer app's keys.
 * - QUICKBOOKS_REDIRECT_URI: the Redirect URI registered on that app, ending in
 *   `/api/v1/integrations/quickbooks/callback`.
 * - QUICKBOOKS_ENVIRONMENT: `production` (default) or `sandbox`.
 *
 * The accounting scope Intuit offers (`com.intuit.quickbooks.accounting`) also allows writes in
 * QuickBooks; this app only sends queries (`select ...`), never creates or edits a QuickBooks record.
 */
import crypto from 'node:crypto';
import { safeFetch } from '../../../server/utils/safeFetch';

export type QuickBooksEnvironment = 'sandbox' | 'production';

export const QUICKBOOKS_SCOPE = 'com.intuit.quickbooks.accounting';
/** Query entities this import reads. Fixed list: entity names are never taken from a request. */
export const QUICKBOOKS_QUERY_ENTITIES = [
  'Account',
  'Customer',
  'Vendor',
  'Item',
  'Invoice',
  'Bill',
  'Payment',
  'BillPayment',
  'CompanyInfo',
] as const;
export type QuickBooksQueryEntity = typeof QUICKBOOKS_QUERY_ENTITIES[number];

export interface QuickBooksConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  environment: QuickBooksEnvironment;
}

export class QuickBooksRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'QuickBooksRequestError';
  }
}

export interface QuickBooksTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
}

export interface QuickBooksClientLike {
  query(input: { realmId: string; accessToken: string; entity: QuickBooksQueryEntity; offset: number; limit: number }): Promise<{ rows: Record<string, unknown>[] }>;
  companyInfo(input: { realmId: string; accessToken: string }): Promise<{ id: string; name: string; homeCurrency: string }>;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<QuickBooksTokenResponse>;
  refresh(refreshToken: string): Promise<QuickBooksTokenResponse>;
  revoke(token: string): Promise<void>;
}

/** The server's QuickBooks app settings, or null when this server was not set up for QuickBooks. */
export function quickBooksConfig(env: NodeJS.ProcessEnv = process.env): QuickBooksConfig | null {
  const clientId = (env.QUICKBOOKS_CLIENT_ID || '').trim();
  const clientSecret = (env.QUICKBOOKS_CLIENT_SECRET || '').trim();
  const redirectUri = (env.QUICKBOOKS_REDIRECT_URI || '').trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  const environment: QuickBooksEnvironment = (env.QUICKBOOKS_ENVIRONMENT || '').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
  return { clientId, clientSecret, redirectUri, environment };
}

export function requireQuickBooksConfig(env: NodeJS.ProcessEnv = process.env): QuickBooksConfig {
  const config = quickBooksConfig(env);
  if (!config) {
    throw new QuickBooksRequestError('QuickBooks import is not set up on this server yet (QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET and QUICKBOOKS_REDIRECT_URI are missing).', 503, 'INTEGRATION_NOT_CONFIGURED');
  }
  return config;
}

export function quickBooksAuthorizeUrl(config: QuickBooksConfig, state: string): string {
  const url = new URL('https://appcenter.intuit.com/connect/oauth2');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', QUICKBOOKS_SCOPE);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

/** QBO realm ids are numeric; refusing anything else keeps the id safe in the API path. */
export function isQuickBooksRealmId(value: string): boolean {
  return /^\d{1,32}$/.test(value);
}

function apiBase(environment: QuickBooksEnvironment): string {
  return environment === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
}

function basicAuth(config: QuickBooksConfig): string {
  return Buffer.from(`${config.clientId}:${config.clientSecret}`, 'utf8').toString('base64');
}

function faultMessage(body: unknown): string {
  const fault = (body as { Fault?: { Error?: Array<{ Message?: string; Detail?: string }> } } | null)?.Fault;
  const first = Array.isArray(fault?.Error) ? fault.Error[0] : undefined;
  return String(first?.Detail || first?.Message || '').slice(0, 300);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Test seam: a fetch function with the safeFetch shape, so recorded answers can exercise the real HTTP client code. */
export type QuickBooksFetch = (url: string, options: RequestInit & { timeoutMs?: number }) => Promise<Response>;

/** The list entities can hold inactive records; ask for both so documents that name an inactive customer, vendor or item still resolve. */
const QUERY_LIST_ENTITIES = new Set<QuickBooksQueryEntity>(['Account', 'Customer', 'Vendor', 'Item']);

async function tokenRequest(config: QuickBooksConfig, form: Record<string, string>, fetchImpl?: QuickBooksFetch): Promise<QuickBooksTokenResponse> {
  const url = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
  const options = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Basic ${basicAuth(config)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(form).toString(),
    timeoutMs: 20_000,
  };
  const response = fetchImpl ? await fetchImpl(url, options) : await safeFetch(url, options);
  const json = await readJson(response);
  if (!response.ok) {
    const code = String((json as { error?: unknown } | null)?.error || '');
    // Only invalid_grant needs the person to sign in again. A 5xx, a timeout, or another 4xx is temporary:
    // keep the error so the sync run fails and can be retried without marking the connection reauth_required.
    const reauth = response.status === 400 && code === 'invalid_grant';
    throw new QuickBooksRequestError(
      `QuickBooks sign-in was refused (${response.status}${code ? ` ${code}` : ''}).`,
      reauth ? 401 : response.status,
      reauth ? 'invalid_grant' : 'QUICKBOOKS_TOKEN_ERROR',
    );
  }
  const token = json as QuickBooksTokenResponse | null;
  if (!token || typeof token.access_token !== 'string' || !token.access_token) {
    throw new QuickBooksRequestError('QuickBooks returned no access token.', 502, 'QUICKBOOKS_BAD_RESPONSE');
  }
  return token;
}

export function createHttpQuickBooksClient(
  getConfig: () => QuickBooksConfig = () => requireQuickBooksConfig(),
  fetchImpl?: QuickBooksFetch,
): QuickBooksClientLike {
  return {
    async query({ realmId, accessToken, entity, offset, limit }) {
      if (!isQuickBooksRealmId(realmId)) throw new QuickBooksRequestError('QuickBooks company id is not valid.', 400, 'INVALID_REALM');
      if (!QUICKBOOKS_QUERY_ENTITIES.includes(entity)) throw new QuickBooksRequestError('Unsupported QuickBooks query.', 400, 'INVALID_QUERY');
      if (entity === 'CompanyInfo') throw new QuickBooksRequestError('CompanyInfo is read through companyInfo().', 400, 'INVALID_QUERY');
      const start = Math.max(1, Math.floor(offset) + 1);
      const max = Math.max(1, Math.min(1000, Math.floor(limit)));
      const filter = QUERY_LIST_ENTITIES.has(entity) ? ['where', 'Active', 'in', '(true, false)'] : [];
      const sql = ['select * from', entity, ...filter, 'orderby', 'Id', 'startposition', String(start), 'maxresults', String(max)].join(' ');
      const url = `${apiBase(getConfig().environment)}/v3/company/${realmId}/query?query=${encodeURIComponent(sql)}&minorversion=65`;
      const options = {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
        timeoutMs: 20_000,
      };
      const response = fetchImpl ? await fetchImpl(url, options) : await safeFetch(url, options);
      const json = await readJson(response);
      if (!response.ok) {
        const message = faultMessage(json);
        if (response.status === 401) throw new QuickBooksRequestError('QuickBooks authorization expired or was revoked; reconnect QuickBooks.', 401, 'reauth_required');
        throw new QuickBooksRequestError(`QuickBooks query failed (${response.status}${message ? `: ${message}` : ''}).`, response.status, 'QUICKBOOKS_QUERY_FAILED');
      }
      const rows = (json as { QueryResponse?: Record<string, unknown> } | null)?.QueryResponse?.[entity];
      return { rows: Array.isArray(rows) ? rows.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object' && !Array.isArray(row))) : [] };
    },
    async companyInfo({ realmId, accessToken }) {
      if (!isQuickBooksRealmId(realmId)) throw new QuickBooksRequestError('QuickBooks company id is not valid.', 400, 'INVALID_REALM');
      const environment = getConfig().environment;
      const headers = { Accept: 'application/json', Authorization: `Bearer ${accessToken}` };
      // QuickBooks keeps the home currency in Preferences.CurrencyPrefs.HomeCurrency (Intuit docs, manage
      // multiple currencies). CompanyInfo may also echo CurrencyRef; read Preferences first and fall back.
      const prefsSql = 'select * from Preferences';
      const prefsUrl = `${apiBase(environment)}/v3/company/${realmId}/query?query=${encodeURIComponent(prefsSql)}&minorversion=65`;
      const prefsOptions = { method: 'GET', headers, timeoutMs: 20_000 };
      const prefsResponse = fetchImpl ? await fetchImpl(prefsUrl, prefsOptions) : await safeFetch(prefsUrl, prefsOptions);
      const prefsJson = await readJson(prefsResponse);
      if (!prefsResponse.ok) {
        if (prefsResponse.status === 401) throw new QuickBooksRequestError('QuickBooks authorization expired or was revoked.', 401, 'reauth_required');
        throw new QuickBooksRequestError(`QuickBooks company details could not be read (${prefsResponse.status}).`, prefsResponse.status, 'QUICKBOOKS_QUERY_FAILED');
      }
      const prefsRaw = (prefsJson as { QueryResponse?: { Preferences?: unknown } } | null)?.QueryResponse?.Preferences;
      const prefs = Array.isArray(prefsRaw) ? prefsRaw[0] : prefsRaw;
      const currencyPrefs = prefs && typeof prefs === 'object' ? (prefs as Record<string, unknown>).CurrencyPrefs : undefined;
      const homeCurrencyRef = currencyPrefs && typeof currencyPrefs === 'object' ? (currencyPrefs as Record<string, unknown>).HomeCurrency : undefined;
      const prefCurrency = homeCurrencyRef && typeof homeCurrencyRef === 'object' ? (homeCurrencyRef as Record<string, unknown>).value : undefined;
      const sql = 'select * from CompanyInfo';
      const url = `${apiBase(environment)}/v3/company/${realmId}/query?query=${encodeURIComponent(sql)}&minorversion=65`;
      const options = { method: 'GET', headers, timeoutMs: 20_000 };
      const response = fetchImpl ? await fetchImpl(url, options) : await safeFetch(url, options);
      const json = await readJson(response);
      if (!response.ok) {
        if (response.status === 401) throw new QuickBooksRequestError('QuickBooks authorization expired or was revoked.', 401, 'reauth_required');
        throw new QuickBooksRequestError(`QuickBooks company details could not be read (${response.status}).`, response.status, 'QUICKBOOKS_QUERY_FAILED');
      }
      const rows = (json as { QueryResponse?: { CompanyInfo?: unknown[] } } | null)?.QueryResponse?.CompanyInfo;
      const info = Array.isArray(rows) && rows[0] && typeof rows[0] === 'object' ? (rows[0] as Record<string, unknown>) : {};
      const currencyRef = info.CurrencyRef && typeof info.CurrencyRef === 'object' ? (info.CurrencyRef as Record<string, unknown>) : {};
      const legacyCurrency = currencyRef.value;
      return {
        id: typeof info.Id === 'string' ? info.Id : '',
        name: typeof info.CompanyName === 'string' ? info.CompanyName.trim() : '',
        homeCurrency: typeof prefCurrency === 'string' && prefCurrency.trim()
          ? prefCurrency.trim().toUpperCase()
          : typeof legacyCurrency === 'string' ? legacyCurrency.trim().toUpperCase() : '',
      };
    },
    async exchangeCode({ code, redirectUri }) {
      return tokenRequest(getConfig(), { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, fetchImpl);
    },
    async refresh(refreshToken) {
      return tokenRequest(getConfig(), { grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl);
    },
    async revoke(token) {
      const url = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
      const options = {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Basic ${basicAuth(getConfig())}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token }),
        timeoutMs: 10_000,
      };
      const response = fetchImpl ? await fetchImpl(url, options) : await safeFetch(url, options);
      if (!response.ok && response.status !== 400) {
        throw new QuickBooksRequestError('QuickBooks could not revoke the connection token.', response.status, 'QUICKBOOKS_REVOKE_FAILED');
      }
    },
  };
}

let quickBooksClient: QuickBooksClientLike | null = null;

export function setQuickBooksClientForTests(client: QuickBooksClientLike | null): void {
  quickBooksClient = client;
}

/** The shared client: the test client when one was set, otherwise the real Intuit API client. */
export function getQuickBooksClient(): QuickBooksClientLike {
  if (quickBooksClient) return quickBooksClient;
  if (!quickBooksClient) quickBooksClient = createHttpQuickBooksClient();
  return quickBooksClient;
}

/** A connection's tokens in the vault's credential shape. */
export function tokenMaterial(
  tokens: QuickBooksTokenResponse,
  previous: { refreshToken?: string; extra?: Record<string, string> } = {},
  now: Date = new Date(),
): { accessToken: string; refreshToken?: string; expiresAt?: string; tokenType?: string; extra?: Record<string, string> } {
  const expiresIn = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) ? tokens.expires_in : undefined;
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || previous.refreshToken,
    ...(expiresIn !== undefined ? { expiresAt: new Date(now.getTime() + Math.max(0, expiresIn) * 1000).toISOString() } : {}),
    ...(tokens.token_type ? { tokenType: tokens.token_type } : {}),
    ...(previous.extra ? { extra: { ...previous.extra } } : {}),
  };
}

export function stateHash(state: string): string {
  return crypto.createHash('sha256').update(state, 'utf8').digest('hex');
}
