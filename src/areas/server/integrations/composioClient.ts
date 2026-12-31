/**
 * INT-1 pilot: Composio as one adapter behind LedgerFlow's own integration layer.
 *
 * Composio holds the OAuth sign-in for a connected app (Gmail first) and runs that app's API calls for us. Nothing
 * here touches the books: callers turn what comes back into ordinary commands (`document.save`), so every import
 * goes through the same checks, roles and audit trail as a person's upload.
 *
 * - No SDK, so the server bundle stays small. Every request goes through `safeFetch` (LF-07): the address is
 *   checked after DNS, private networks are refused and redirects are not followed.
 * - Only the read-only tools in `COMPOSIO_READ_TOOLS` can be run from here. Gmail's toolkit also has send, delete
 *   and label tools; the code refuses them, and the auth config in Composio is limited to the same list.
 * - The API key comes from `COMPOSIO_API_KEY` (Vercel in production). It is never stored with a workspace.
 */

import { safeFetch } from '../utils/safeFetch';

const API_HOST = 'backend.composio.dev';
const BASE_URL = `https://${API_HOST}/api/v3`;

export const COMPOSIO_READ_TOOLS = ['GMAIL_FETCH_EMAILS', 'GMAIL_GET_ATTACHMENT', 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID'] as const;
export type ComposioReadTool = typeof COMPOSIO_READ_TOOLS[number];

type FetchLike = (input: string, init?: RequestInit & { allowedHostnames?: string[]; timeoutMs?: number }) => Promise<Response>;
let fetchForTests: FetchLike | null = null;

/** Tests replace the network; production uses the global `fetch`. */
export function setComposioFetchForTests(fn: FetchLike | null): void {
  fetchForTests = fn;
}

function doFetch(input: string, init: RequestInit & { allowedHostnames?: string[]; timeoutMs?: number }): Promise<Response> {
  return (fetchForTests ?? safeFetch)(input, init);
}

export function composioError(message: string, status: number, code: string): Error {
  return Object.assign(new Error(message), { status, code });
}

function apiKey(): string {
  const key = process.env.COMPOSIO_API_KEY?.trim();
  if (!key) {
    throw composioError('App connections are not set up on this server yet (COMPOSIO_API_KEY is missing).', 503, 'INTEGRATION_NOT_CONFIGURED');
  }
  return key;
}

export function composioConfigured(): boolean {
  return Boolean(process.env.COMPOSIO_API_KEY?.trim());
}

/** The Composio user that owns a workspace's connected accounts: one per workspace, never per person. */
export function composioUserIdForWorkspace(workspaceId: string): string {
  return `lf_${workspaceId}`;
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await doFetch(`${BASE_URL}${path}`, {
    allowedHostnames: [API_HOST],
    timeoutMs: 30_000,
    method,
    headers: { 'x-api-key': apiKey(), accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = (json as { error?: { message?: string; slug?: string } } | null)?.error;
    const slug = err?.slug ?? '';
    const message = (err?.message ?? `Composio answered ${res.status}`).slice(0, 300);
    if (res.status === 401 || res.status === 403) {
      // our own key was refused: a server setting, not the customer's sign-in
      throw composioError('The server\'s Composio key was refused; check COMPOSIO_API_KEY.', 503, 'INTEGRATION_NOT_CONFIGURED');
    }
    if (/BadConnectedAccountState|ConnectedAccountNotFound|ConnectedAccountExpired/i.test(slug)) {
      throw composioError(`Gmail access ended; reconnect Gmail (reauth_required). ${message}`, 409, 'reauth_required');
    }
    throw composioError(message, res.status >= 500 ? 502 : res.status, 'COMPOSIO_REQUEST_FAILED');
  }
  return json as T;
}

export interface ComposioConnectLink {
  connectUrl: string;
  connectedAccountId: string;
  expiresAt: string | null;
}

export async function createComposioConnectLink(input: {
  authConfigId: string;
  userId: string;
  callbackUrl: string;
}): Promise<ComposioConnectLink> {
  const out = await call<{ redirect_url?: string; connected_account_id?: string; expires_at?: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: input.authConfigId, user_id: input.userId, callback_url: input.callbackUrl },
  );
  if (!out?.redirect_url || !out.connected_account_id) {
    throw composioError('Composio did not return a sign-in link.', 502, 'COMPOSIO_REQUEST_FAILED');
  }
  return { connectUrl: out.redirect_url, connectedAccountId: out.connected_account_id, expiresAt: out.expires_at ?? null };
}

export type ComposioAccountStatus = 'ACTIVE' | 'INITIATED' | 'INITIALIZING' | 'FAILED' | 'EXPIRED' | 'INACTIVE' | string;

export interface ComposioConnectedAccount {
  id: string;
  status: ComposioAccountStatus;
  userId: string | null;
  authConfigId: string | null;
  toolkit: string | null;
}

export async function getComposioConnectedAccount(id: string): Promise<ComposioConnectedAccount> {
  const out = await call<{
    id?: string;
    status?: string;
    user_id?: string;
    auth_config?: { id?: string };
    toolkit?: { slug?: string };
  }>('GET', `/connected_accounts/${encodeURIComponent(id)}`);
  return {
    id: String(out?.id ?? id),
    status: String(out?.status ?? 'UNKNOWN'),
    userId: typeof out?.user_id === 'string' ? out.user_id : null,
    authConfigId: typeof out?.auth_config?.id === 'string' ? out.auth_config.id : null,
    toolkit: typeof out?.toolkit?.slug === 'string' ? out.toolkit.slug : null,
  };
}

export async function deleteComposioConnectedAccount(id: string): Promise<void> {
  await call('DELETE', `/connected_accounts/${encodeURIComponent(id)}`);
}

/** Runs one read-only tool for a connected account. Any other tool is refused before a request is made. */
export async function executeComposioReadTool(
  slug: string,
  input: { connectedAccountId: string; userId: string; arguments: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  if (!(COMPOSIO_READ_TOOLS as readonly string[]).includes(slug)) {
    throw composioError(`${slug} is not one of the read-only tools this app may run.`, 403, 'TOOL_NOT_ALLOWED');
  }
  const out = await call<{ data?: unknown; successful?: boolean; error?: unknown }>(
    'POST',
    `/tools/execute/${slug}`,
    { connected_account_id: input.connectedAccountId, user_id: input.userId, arguments: input.arguments },
  );
  if (out?.successful === false) {
    const message = String(typeof out.error === 'string' ? out.error : JSON.stringify(out.error ?? 'failed')).slice(0, 300);
    if (/invalid_grant|unauthorized|token.*(expired|revoked)/i.test(message)) {
      throw composioError(`Gmail access ended; reconnect Gmail (reauth_required). ${message}`, 409, 'reauth_required');
    }
    throw composioError(`${slug} failed: ${message}`, 502, 'COMPOSIO_TOOL_FAILED');
  }
  const data = out?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return true; // no IP literals at all
  return false;
}

/**
 * Downloads a file Composio staged for us (the attachment's `s3url`). https only, no IP literals or local names,
 * and the body is read up to `maxBytes`: a larger file is refused before it is kept in memory.
 */
export async function downloadComposioFile(rawUrl: string, maxBytes: number): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw composioError('The attachment link is not a valid web address.', 502, 'COMPOSIO_TOOL_FAILED');
  }
  if (url.protocol !== 'https:' || isPrivateHost(url.hostname)) {
    throw composioError('The attachment link is not a public https address.', 502, 'COMPOSIO_TOOL_FAILED');
  }
  // the staged file's host is Composio's storage, not known in advance; safeFetch still refuses private
  // addresses after DNS and any redirect
  const res = await doFetch(url.toString(), { method: 'GET', timeoutMs: 30_000 });
  if (!res.ok) throw composioError(`The attachment download answered ${res.status}.`, 502, 'COMPOSIO_TOOL_FAILED');
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw composioError('The attachment is larger than the app keeps.', 413, 'FILE_TOO_LARGE');
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw composioError('The attachment is larger than the app keeps.', 413, 'FILE_TOO_LARGE');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
