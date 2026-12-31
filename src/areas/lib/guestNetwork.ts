import { guestSession } from './db/guestDatabase';
import { startupWords } from '../locales/areas/startup';

/** The app's own scripts and styles, read again as files so an open tab keeps its version (`versionFiles.ts`). They hold nothing of anyone. */
function readsOwnFile(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (typeof input !== 'string' || (init?.method ?? 'GET') !== 'GET' || init?.body) return false;
  return input === '/asset-list.json' || /^\/assets\/[\w.-]+\.(?:js|css)$/.test(input);
}

/**
 * Defense in depth for the sample company: legacy screens still contain API-only actions.
 * Fail closed BEFORE a request is sent, rather than posting an anonymous sample to a server.
 * This is a demo-mode transport guard, NOT authorization (server/RLS checks remain unchanged).
 * Installed once at browser bootstrap, before SDKs can capture fetch. Local DB/posting/numbering
 * transports do not use fetch. Module/image/font loading is unaffected.
 */
export function installGuestNetworkGuard(target: typeof globalThis = globalThis): () => void {
  const original = target.fetch;
  const guarded: typeof fetch = (input, init) => {
    if (guestSession() && !readsOwnFile(input, init)) return Promise.reject(new Error(startupWords.t('guestNetwork.actionNeedsSignedWorkspaceNothing')));
    return original.call(target, input, init);
  };
  target.fetch = guarded;
  const xhr = target.XMLHttpRequest?.prototype;
  const originalSend = xhr?.send;
  if (xhr && originalSend) xhr.send = function(body) {
    if (guestSession()) throw new Error(startupWords.t('guestNetwork.actionNeedsSignedWorkspaceNothing'));
    return originalSend.call(this, body);
  };
  return () => {
    if (target.fetch === guarded) target.fetch = original;
    if (xhr && originalSend) xhr.send = originalSend;
  };
}
