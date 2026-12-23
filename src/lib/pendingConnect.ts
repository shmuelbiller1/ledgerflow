/**
 * Signing in with Google or Microsoft leaves the site and comes back to its front page, so the link a signed-out person
 * opened would be lost: "connect this app", or the work a connected app prepared. It is kept for this tab only, for
 * fifteen minutes.
 */
export const CONNECT_PATH = '/oauth/authorize';
const REVIEW_HASH = '#sandbox-review';
const KEY = 'lf.pendingConnect';
const KEEP_MS = 15 * 60 * 1000;

/** `/?sandboxId=…&workspaceId=…&draft=…#sandbox-review`: a draft to review, and with `draft` only what an app sent together. */
export interface ReviewLink { sandboxId: string; workspaceId: string; draft: string }
export function readReviewLink(): ReviewLink | null {
  const asked = new URLSearchParams(window.location.search);
  const sandboxId = asked.get('sandboxId');
  return sandboxId ? { sandboxId, workspaceId: asked.get('workspaceId') ?? '', draft: asked.get('draft') ?? '' } : null;
}

/** This page's address when it is one of the links to keep; of a review link only the parts we know. */
function linkHere(): string | null {
  const { pathname, search, hash } = window.location;
  if (pathname === CONNECT_PATH) return search ? `${CONNECT_PATH}${search}` : null;
  const review = pathname === '/' && hash === REVIEW_HASH ? readReviewLink() : null;
  return review ? `/?${new URLSearchParams({ ...review })}${REVIEW_HASH}` : null;
}

export function rememberConnectLink(now = Date.now()): void {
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
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const kept = JSON.parse(raw) as { link?: unknown; at?: unknown };
    if (typeof kept.link !== 'string' || typeof kept.at !== 'number' || now - kept.at > KEEP_MS) return null;
    return kept.link.startsWith(`${CONNECT_PATH}?`) || kept.link.startsWith('/?sandboxId=') ? kept.link : null;
  } catch { return null; }
}
