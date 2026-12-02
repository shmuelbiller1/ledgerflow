/**
 * F-26: how long the server waits for each outside service before giving up, in one place. A call that hangs
 * must end with a clear refusal, never hold a request (and a serverless function) open until the platform kills it.
 *
 * Plain `fetch` calls go through `safeFetch`, which has its own deadline (10 s by default; FX rates pass theirs).
 * These are the SDK clients that do their own networking.
 */
export const EXTERNAL_TIMEOUT_MS = {
  /** Stripe: checkout, portal and webhook reads; its SDK default is 80 s */
  stripe: 20_000,
  /** Plaid: link tokens, token exchange and transaction pages; its axios client has no default */
  plaid: 30_000,
  /** AI model calls (Gemini SDK and the OpenAI-compatible endpoint): a long answer is allowed, a hang is not */
  ai: 90_000,
} as const;
