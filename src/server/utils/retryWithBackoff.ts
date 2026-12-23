/**
 * F-27: retry with exponential backoff for calls that only READ from an outside service — exchange rates and AI
 * model calls. A retried read can at worst ask twice; it never changes the books.
 *
 * Never use this for posting or any other write (a ledger entry, a payment, a webhook delivery, a Stripe charge):
 * a write that timed out may already have happened, and repeating it can post twice. Writes are made safe by
 * idempotency keys (S-5), not by retrying. `src/tests/f27-retry-backoff.test.ts` fails when a file outside the reviewed list
 * imports this module.
 */

export interface RetryOptions {
  /** Total tries including the first (default 3: one call and two retries). */
  attempts?: number;
  /** First wait before a retry; doubles each time (default 250 ms). */
  baseDelayMs?: number;
  /** Ceiling for one wait (default 2 000 ms). */
  maxDelayMs?: number;
  /** Which failures are worth another try (default: `isTransientError`). */
  retryable?: (error: unknown) => boolean;
  /**
   * Hard time budget for the whole operation, first try included. Every active attempt is aborted when it reaches
   * the remaining budget, and no retry starts when its wait would end past the deadline.
   */
  budgetMs?: number;
  /** Hard per-attempt deadline. A shorter remaining overall budget takes precedence. */
  attemptTimeoutMs?: number;
  /** The wait the other side asked for (a `Retry-After`), in ms: waited in full, with the usual spread added on top. */
  retryAfterMs?: (error: unknown) => number | undefined;
  /** No retry when the wait would be longer than this: the caller answers now instead of keeping a person waiting. */
  longestWaitMs?: number;
  /** Waiting time shared by several calls: each wait is taken from it, and no retry starts that needs more than is left. */
  waitBudget?: { leftMs: number };
  /** Called before each wait, for logs and traces. */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  /** Tests replace the clock and the dice. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);

function numericStatus(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) ? n : undefined;
}

/**
 * A failure that may pass on a second try: a timeout, a dropped connection, rate limiting (429) or a server-side
 * 5xx. A refusal (400, 401, 403, 404, 422), a blocked address or a bad answer is final: asking again gets the
 * same answer and only adds load.
 */
export function isTransientError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { status?: unknown; statusCode?: unknown; code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
  const status = numericStatus(e.status) ?? numericStatus(e.statusCode);
  if (status !== undefined) return RETRYABLE_STATUS.has(status);
  if (typeof e.code === 'string' && RETRYABLE_CODES.has(e.code)) return true;
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
  const message = typeof e.message === 'string' ? e.message : '';
  // the project's own wording for an outside answer: "answered 503", "responded with 429: …", "did not answer in time"
  const said = /\b(?:answered|responded with|status(?: code)?:?)\s*(\d{3})\b/i.exec(message);
  if (said) return RETRYABLE_STATUS.has(Number(said[1]));
  if (/did not answer in time|timed? ?out|fetch failed|socket hang up|network error/i.test(message)) return true;
  return e.cause !== undefined && e.cause !== error ? isTransientError(e.cause) : false;
}

const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The wait before retry `attempt` (1-based): full jitter over an exponential window, capped. */
export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number, random: () => number = Math.random): number {
  const window = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(window * Math.min(1, Math.max(0, random())));
}

/**
 * Runs `work` up to `attempts` times, waiting longer after each transient failure; the last error is thrown as it
 * was. A non-transient failure is thrown at once.
 */
export async function retryWithBackoff<T>(work: (attempt: number, signal?: AbortSignal) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, Math.floor(options.attempts ?? 3));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2_000);
  const retryable = options.retryable ?? isTransientError;
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? Date.now;
  const started = now();
  for (let attempt = 1; ; attempt++) {
    const elapsed = now() - started;
    const remainingBudget = options.budgetMs === undefined ? Infinity : Math.max(0, options.budgetMs - elapsed);
    const timeoutMs = Math.min(options.attemptTimeoutMs ?? Infinity, remainingBudget);
    if (timeoutMs <= 0) throw Object.assign(new Error('Retry time budget exhausted before attempt'), { name: 'TimeoutError' });
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const call = Promise.resolve().then(() => work(attempt, controller.signal));
      if (Number.isFinite(timeoutMs)) {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Object.assign(new Error(`Attempt timed out after ${timeoutMs} ms`), { name: 'TimeoutError', code: 'ETIMEDOUT' }));
          }, timeoutMs);
        });
        return await Promise.race([call, deadline]);
      }
      return await call;
    } catch (error) {
      if (attempt >= attempts || !retryable(error)) throw error;
      const delayMs = (options.retryAfterMs?.(error) ?? 0) + backoffDelay(attempt, baseDelayMs, maxDelayMs, options.random);
      if (options.longestWaitMs !== undefined && delayMs > options.longestWaitMs) throw error;
      if (options.budgetMs !== undefined && now() - started + delayMs >= options.budgetMs) throw error;
      if (options.waitBudget) {
        if (delayMs > options.waitBudget.leftMs) throw error;
        options.waitBudget.leftMs -= delayMs;
      }
      options.onRetry?.(error, attempt, delayMs);
      await sleep(delayMs);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
