const PUBLIC_WORDS = new Set(['free', 'portal', 'estimate', 'estimates', 'pdf', 'email', 'pay', 'sign', 'accept']);
const withoutCodes = (rest: string) => rest.split('/').map(part => (!part || PUBLIC_WORDS.has(part) ? part : '[redacted]')).join('/');

/**
 * Request targets for telemetry must never contain URL query values, fragments, or link tokens.
 * Use the same sanitizer for both the server request log and the Developer Hub.
 * A private link is its own key: whoever has the code gets in. So on the public addresses only the words known here are kept.
 */
export function safeRequestTarget(rawUrl: string): string {
  const path = rawUrl.split(/[?#]/, 1)[0] || '/';
  return path
    .replace(/(\/api\/v1\/(?:invites|invoices\/public)\/)(.+)/i, (_all, start: string, rest: string) => start + withoutCodes(rest))
    // the pages those links open (`src/lib/privacyRobots.ts`)
    .replace(/^(\/(?:i|c|e|invite)\/)[^/]+/i, '$1[redacted]');
}
