/**
 * Signing in with Google or Microsoft leaves the site and comes back to its front page, so the "connect this
 * app" link a signed-out person opened would be lost. It is kept for this tab only, for fifteen minutes.
 */
export const CONNECT_PATH = '/oauth/authorize';
const KEY = 'lf.pendingConnect';
const KEEP_MS = 15 * 60 * 1000;

export function rememberConnectLink(now = Date.now()): void {
  if (window.location.pathname !== CONNECT_PATH || !window.location.search) return;
  try { sessionStorage.setItem(KEY, JSON.stringify({ search: window.location.search, at: now })); } catch { /* private browsing: the person connects again */ }
}

export function forgetConnectLink(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ }
}

/** The kept link, once: only our own path is ever returned, with the query the app sent. */
export function takeConnectLink(now = Date.now()): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const kept = JSON.parse(raw) as { search?: unknown; at?: unknown };
    if (typeof kept.search !== 'string' || !kept.search.startsWith('?') || typeof kept.at !== 'number' || now - kept.at > KEEP_MS) return null;
    return `${CONNECT_PATH}${kept.search}`;
  } catch { return null; }
}
