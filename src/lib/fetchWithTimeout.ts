import { peopleWords } from '../locales/areas/people-words';
/**
 * F-26 (client half): a fetch that cannot hang the UI. The caller passes a bound; when the
 * bound passes the request is aborted and a plain, quotable error is thrown. The abort is
 * safe for the current callers (AI answers): none of them posts money, and each degrades to
 * a local fallback when the call fails.
 *
 * The deadline covers the whole response, not just the headers: a server that sends the
 * response headers and then stalls while streaming the JSON would otherwise leave the caller
 * waiting on `response.json()` with no bound. The timer stays armed until the body is fully
 * consumed (json/text/blob/arrayBuffer) or abandoned, and a stalled body is cancelled when the
 * deadline passes.
 */
export class FetchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(peopleWords.t('fetchWithTimeout.requestDidNotFinishWithin', { timeoutMs: timeoutMs / 1000 }));
    this.name = 'FetchTimeoutError';
  }
}

function withDeadline<T>(
  read: () => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  onSettled?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      settle(() => reject(new FetchTimeoutError(timeoutMs)));
    }, timeoutMs);
    const settle = (fn: () => void) => {
      clearTimeout(timer);
      onSettled?.();
      fn();
    };
    const onAbort = () => {
      settle(() => reject(new FetchTimeoutError(timeoutMs)));
    };
    if (signal.aborted) {
      settle(() => reject(new FetchTimeoutError(timeoutMs)));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    read().then(
      value => {
        signal.removeEventListener('abort', onAbort);
        settle(() => resolve(value));
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        settle(() => reject(err));
      },
    );
  });
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  // One timer aborts the in-flight fetch (headers +, for a real fetch, the body stream).
  const abortTimer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.body) {
      // No body to stream: the response is complete once the headers are in.
      clearTimeout(abortTimer);
      return response;
    }
    // The deadline guards the body too. Wrap the readers so a stalled body rejects with the
    // timeout error instead of hanging; a normal read clears the deadline.
    //
    // The wrapper is a Proxy over the original Response rather than a mutated copy: mutating
    // `response.json` in place would make the wrapper call itself (infinite recursion). A Proxy
    // overrides only the four body readers and delegates every other property (ok, status,
    // headers, body, …) to the original response unchanged.
    const wrap = <T>(read: () => Promise<T>) =>
      () => withDeadline(read, timeoutMs, controller.signal, () => clearTimeout(abortTimer));
    return new Proxy(response, {
      get(target, prop) {
        if (prop === 'json') return wrap(() => target.json());
        if (prop === 'text') return wrap(() => target.text());
        if (prop === 'blob') return wrap(() => target.blob());
        if (prop === 'arrayBuffer') return wrap(() => target.arrayBuffer());
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  } catch (err) {
    clearTimeout(abortTimer);
    if (controller.signal.aborted) throw new FetchTimeoutError(timeoutMs);
    throw err;
  }
}
