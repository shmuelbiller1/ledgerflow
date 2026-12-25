/**
 * Signing in with Google or Microsoft leaves the site and comes back to its front page, so the link a signed-out person
 * opened would be lost: "connect this app", or the work a connected app prepared. It is kept for this tab only, for
 * fifteen minutes.
 */
export const CONNECT_PATH = '/oauth/authorize';
const REVIEW_HASH = '#sandbox-review';
const KEY = 'lf.pendingConnect';
const KEEP_MS = 15 * 60 * 1000;
const MAX_PARAM = 200;
/** An app may send thousands of characters to get back (Gemini about 1,400), up to three for each in an address. */
const MAX_STORED = 32_768;

/** `/?sandboxId=…&workspaceId=…&draft=…#sandbox-review`: a draft to review, and with `draft` only what an app sent together. */
export interface ReviewLink { sandboxId: string; workspaceId: string; draft: string }

/** One query value made safe for storage: no control characters, bounded length. */
function cleanParam(value: string | null): string {
  if (!value) return '';
  const visible = Array.from(value).filter(ch => { const code = ch.codePointAt(0) ?? 0; return code >= 0x20 && code !== 0x7f; }).join('');
  return visible.trim().slice(0, MAX_PARAM);
}

function reviewFrom(params: URLSearchParams): ReviewLink | null {
  const sandboxId = cleanParam(params.get('sandboxId'));
  return sandboxId ? { sandboxId, workspaceId: cleanParam(params.get('workspaceId')), draft: cleanParam(params.get('draft')) } : null;
}

export function readReviewLink(): ReviewLink | null {
  return reviewFrom(new URLSearchParams(window.location.search));
}

/**
 * The link a person may be sent to after sign-in: only this site, only the connect page or a review
 * link, rebuilt from validated parts so a stored value cannot change where the app goes.
 */
export function safeConnectLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_STORED) return null;
  let url: URL;
  try { url = new URL(raw, window.location.origin); } catch { return null; }
  if (url.origin !== window.location.origin || url.username || url.password) return null;
  if (url.pathname === CONNECT_PATH && url.search) {
    return `${CONNECT_PATH}?${new URLSearchParams(url.search).toString()}`;
  }
  if (url.pathname === '/' && url.hash === REVIEW_HASH) {
    const review = reviewFrom(url.searchParams);
    return review ? `/?${new URLSearchParams({ ...review })}${REVIEW_HASH}` : null;
  }
  return null;
}

/** This page's address when it is one of the links to keep; of a review link only the parts we know. */
function linkHere(): string | null {
  const { pathname, search, hash } = window.location;
  if (pathname === CONNECT_PATH) return safeConnectLink(`${CONNECT_PATH}${search}`);
  if (pathname === '/' && hash === REVIEW_HASH) {
    const review = readReviewLink();
    return review ? safeConnectLink(`/?${new URLSearchParams({ ...review })}${REVIEW_HASH}`) : null;
  }
  return null;
}

export function rememberConnectLink(now = Date.now()): void {
  if (!Number.isFinite(now)) return;
  const link = linkHere();
  if (!link) return;
  try { sessionStorage.setItem(KEY, JSON.stringify({ link, at: now })); } catch { /* private browsing: the person opens the link again */ }
}

export function forgetConnectLink(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ }
}

/** Whether this page is itself such a link, so there is nothing to go back to. */
export const onKeptLink = (): boolean => window.location.pathname === CONNECT_PATH || linkHere() !== null;

/** The kept link, once: only our own two addresses are ever returned. */
export function takeConnectLink(now = Date.now()): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw || raw.length > MAX_STORED) return null;
    sessionStorage.removeItem(KEY);
    const kept: unknown = JSON.parse(raw);
    if (!kept || typeof kept !== 'object') return null;
    const { link, at } = kept as { link?: unknown; at?: unknown };
    if (typeof at !== 'number' || !Number.isFinite(at) || now - at > KEEP_MS || at > now + 60_000) return null;
    return safeConnectLink(link);
  } catch { return null; }
}
