/**
 * F-26 (client half): a fetch that cannot hang the UI. The caller passes a bound; when the
 * bound passes the request is aborted and a plain, quotable error is thrown. The abort is
 * safe for the current callers (AI answers): none of them posts money, and each degrades to
 * a local fallback when the call fails.
 *
 * The deadline covers the whole response, not just the headers: a server that sends the
 * response headers and then stalls while streaming the JSON would otherwise leave the caller
 * waiting on `response.json()` with no bound. The timer stays armed until the body is fully
 * consumed (json/text/blob/arrayBuffer or a stream read) or abandoned, and a stalled body is
 * cancelled when the deadline passes.
 */
export class FetchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The request did not finish within ${timeoutMs / 1000} seconds. Check the connection and try again.`);
    this.name = 'FetchTimeoutError';
  }
}

function withDeadline<T>(read: () => Promise<T>, timeoutMs: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FetchTimeoutError(timeoutMs));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FetchTimeoutError(timeoutMs));
    };
    if (signal.aborted) {
      clearTimeout(timer);
      reject(new FetchTimeoutError(timeoutMs));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    read().then(
      value => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.body) {
      // No body to stream: the response is complete once the headers are in.
      clearTimeout(timer);
      return response;
    }
    // The deadline guards the body too. Wrap the readers so a stalled body rejects with the
    // timeout error instead of hanging; a normal read clears the deadline. The body stream itself
    // is cancelled when the controller aborts, so a stream read also stops.
    const wrap = <T>(read: () => Promise<T>) => () => withDeadline(read, timeoutMs, controller.signal);
    const wrapped = response as Response & {
      json: () => Promise<unknown>;
      text: () => Promise<string>;
      blob: () => Promise<Blob>;
      arrayBuffer: () => Promise<ArrayBuffer>;
    };
    wrapped.json = wrap(() => response.json()) as typeof wrapped.json;
    wrapped.text = wrap(() => response.text()) as typeof wrapped.text;
    wrapped.blob = wrap(() => response.blob()) as typeof wrapped.blob;
    wrapped.arrayBuffer = wrap(() => response.arrayBuffer()) as typeof wrapped.arrayBuffer;
    return wrapped;
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted) throw new FetchTimeoutError(timeoutMs);
    throw err;
  }
}
