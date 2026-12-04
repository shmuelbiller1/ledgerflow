/**
 * F-26 (client half): a fetch that cannot hang the UI. The caller passes a bound; when the
 * bound passes the request is aborted and a plain, quotable error is thrown. The abort is
 * safe for the current callers (AI answers): none of them posts money, and each degrades to
 * a local fallback when the call fails.
 */
export class FetchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The request did not finish within ${timeoutMs / 1000} seconds. Check the connection and try again.`);
    this.name = 'FetchTimeoutError';
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) throw new FetchTimeoutError(timeoutMs);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
