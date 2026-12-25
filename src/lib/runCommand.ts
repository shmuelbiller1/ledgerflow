/**
 * Prompt 2, part 3: **one way to act**.
 *
 * A screen does not type an address, attach a token and read a status code. It names the call, says
 * what it expects back, and gets a result or a `ServerCommandError` — the address comes from one place,
 * so it can be changed once instead of in 170 screens.
 *
 * This is the first half of `useCommand(name)`. It is what the hand-typed calls are replaced with; the
 * second half (Undo and the offered next step) sits on top of it and needs the command schemas.
 *
 * What it deliberately does *not* do: it never decides how money is calculated or posted. It carries
 * the screen's request to the route that already does that work.
 */
import { refusalWordsReady } from './refusalCodes';
import { localized, LANGUAGES, type Language, type Localized } from '../locales/config';
import { startupWords } from '../locales/areas/startup';
import { remediesRows, remediesWords } from '../locales/both/remedies';
import { serverAnswer, serverAnswersReady, serverWords } from '../locales/serverAnswer';
import { getIdToken } from '../firebase';

/** A refusal or a failure, with the status and the server's own words where it gave any. */
import { describeRefusalCode, refusalCodeOf, refusalEntry, refusalScopeOf } from './refusalCodes';

export class ServerCommandError extends Error {
  /**
   * True when the server accepted the request (a 2xx) and the failure was reading the answer.
   *
   * This distinction matters for a write: the entry is committed, and reporting it as failed makes a
   * person submit it again with a fresh id, recording it twice. A caller that can live without the
   * answer (it already knows the id it generated) should treat this as success.
   */
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
    readonly accepted = false,
    readonly retryAfter?: string | null,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ServerCommandError';
  }
}

/**
 * An answer whose shape the caller already knows, e.g. `{ items: … }` from a report route.
 *
 * This exists because the calls it replaces read `res.json()` untyped and then reached into the body. The
 * reads are still unchecked — the point is that the *transport* moved, not that every response type was
 * suddenly discovered. A caller that knows its type passes it and gets more than this.
 *
 * It is `unknown` on purpose: a repo-wide `any` is forbidden here (the suppression count must stay at zero),
 * and a codemod cannot invent the real type of an answer it has never parsed.
 */
export type CommandBody = Record<string, unknown>;

export interface CommandRequest<T> {
  /** The API path, e.g. `/api/v1/workspaces/${id}/assets/${id}/in-service`. One place knows this. */
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON when present. */
  body?: unknown;
  /**
   * A body that is already serialized, for the one call that restores a backup: the file's own text
   * is the body, so JSON-encoding it again would wrap the whole backup in quotes.
   */
  rawBody?: string;
  /**
   * A file upload. The browser sets `Content-Type` itself, because it has to include the multipart
   * boundary — setting it here would make the request unreadable to the server.
   */
  form?: FormData;
  /**
   * Extra headers, for the calls that need one: a journal entry sends `Idempotency-Key` so a retry
   * records once (R-05), and the transactions route takes `x-operation-id` for the same reason.
   */
  headers?: Record<string, string>;
  /** The answer's shape. A screen that gets something else gets a `ServerCommandError`, not a crash. */
  parse?: (raw: unknown) => T;
  /**
   * The token to send. Defaults to the signed-in person's; `null` leaves `Authorization` off for
   * public pages before a session exists; `timeoutMs` bounds stalled sockets (`0` disables).
   */
  token?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Shared authentication, request encoding and refusal handling for JSON and binary commands. */
async function fetchCommandResponse(request: Omit<CommandRequest<unknown>, 'parse'>): Promise<Response> {
  const { path, method = 'GET', body, rawBody, form, signal, headers } = request;
  // `token: null` is the explicit "no session yet" a public page passes. `??` would treat it as
  // missing and attach the signed-in person's credentials to a request that must not have them.
  const token = request.token === null ? null : request.token ?? await getIdToken();
  const payload = form ?? (rawBody ?? (body === undefined ? undefined : JSON.stringify(body)));
  const res = await fetch(path, {
    method,
    ...(signal ? { signal } : {}),
    headers: {
      ...(body === undefined && rawBody === undefined || form ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(payload === undefined ? {} : { body: payload }),
  });
  if (!res.ok) {
    // a refusal's body is sometimes not JSON at all (an HTML error page from a proxy); the status
    // is the part that matters, so read the body best-effort
    const refusal = await res.json().catch(() => ({}));
    // the plain words for its code too: the first refusal of a visit is explained like every later one
    await Promise.all([serverAnswersReady(), refusalWordsReady({ body: refusal })]);
    throw new ServerCommandError(res.status, refusalMessage(refusal, res.status), refusal, false, res.headers?.get?.('Retry-After'), requestIdOf(res, refusal));
  }
  return res;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_BLOB_TIMEOUT_MS = 120_000;

function hasIdempotencyHeader(headers?: Record<string, string>): boolean {
  if (!headers) return false;
  return Object.keys(headers).some(key => {
    const lower = key.toLowerCase();
    return (lower === 'idempotency-key' || lower === 'x-operation-id') && headers[key].trim().length > 0;
  });
}

function timeoutCommandError(request: Omit<CommandRequest<unknown>, 'parse'>): ServerCommandError {
  const method = request.method ?? 'GET';
  const safeRetry = method === 'GET' || hasIdempotencyHeader(request.headers);
  return safeRetry
    ? new ServerCommandError(408, COMMAND_WORDS.en.timeoutRetry, { code: 'REQUEST_TIMEOUT' }, false)
    : new ServerCommandError(408, COMMAND_WORDS.en.timeoutCheckFirst, { code: 'REQUEST_TIMEOUT_CHECK_FIRST' }, false);
}

async function withCommandDeadline<R>(
  request: Omit<CommandRequest<unknown>, 'parse'>,
  defaultTimeoutMs: number,
  execute: (withSignal: Omit<CommandRequest<unknown>, 'parse'>) => Promise<R>,
): Promise<R> {
  if ((request.timeoutMs !== undefined && request.timeoutMs <= 0) || (request.signal !== undefined && request.timeoutMs === undefined)) {
    return execute(request);
  }
  const ms = request.timeoutMs ?? defaultTimeoutMs;
  const deadline = AbortSignal.timeout(ms);
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
  try {
    return await execute({ ...request, signal });
  } catch (error) {
    if (deadline.aborted && !request.signal?.aborted) {
      throw timeoutCommandError(request);
    }
    throw error;
  }
}

/**
 * Run one request against this app's own API as the signed-in person.
 *
 * Throws `ServerCommandError` when the server refuses, so a caller reports the server's message rather
 * than "that did not work". A 401/403 says the session ended or the role cannot do it, which is worth
 * telling apart from a validation refusal — both arrive as the same error with a different status.
 */
export async function runCommand<T = unknown>(request: CommandRequest<T>): Promise<T> {
  const res = await withCommandDeadline(request, DEFAULT_COMMAND_TIMEOUT_MS, fetchCommandResponse);
  const { parse } = request;
  const cutOff = startupWords.t('runCommand.answerFromServerWasCut');
  let raw: unknown;
  // An empty body is not a cut connection. Many routes answer a write with 200 and no content, and
  // the hand-typed calls these replaced read those with `res.json().catch(() => ({}))` — so treating
  // "no body" as a failure breaks every caller of such a route while looking like a network fault.
  // Read the text first: empty means "nothing to parse", which is an answer of `null`.
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new ServerCommandError(res.status, cutOff, undefined, false, undefined, requestIdOf(res));
  }
  if (text.trim() === '') raw = null;
  else {
    try {
      raw = JSON.parse(text);
    } catch {
      // 200 headers, a body, and a connection cut in the middle of it. `accepted` says the server took
      // the request: an export must not read this as an empty archive, and a journal must not tell the
      // person to submit it again — both are marked here rather than guessed at by each caller.
      throw new ServerCommandError(res.status, cutOff, undefined, true, undefined, requestIdOf(res));
    }
  }
  return parse ? parse(raw) : raw as T;
}

/**
 * Run an authenticated binary download (such as `.xlsx` or PDF export) through the shared API transport.
 */
export async function runBlobCommand(request: Omit<CommandRequest<Blob>, 'parse'>): Promise<Blob> {
  return withCommandDeadline(request, DEFAULT_BLOB_TIMEOUT_MS, async reqWithSignal => {
    const res = await fetchCommandResponse(reqWithSignal);
    return res.blob();
  });
}
/**
 * Did the server take this request, even though the answer could not be read?
 *
 * A 2xx with a body cut in half throws `ServerCommandError(accepted)`. The write is **committed**. A write
 * path that reports it as failed tells the person to try again, and trying again posts it a second time —
 * which is how the same invoice gets recorded twice. So every write path that cannot dedupe by itself asks
 * this before showing the error, and treats `true` as saved.
 */
export function writeWasAccepted(error: unknown): boolean {
  return error instanceof ServerCommandError && error.accepted;
}

/**
 * A write whose answer is only read for its optional extras (a list of budget warnings, a new version).
 *
 * The write matters; the answer barely does. So a cut-off answer is `{}` — the request went through — while
 * a refusal still throws, because there the write did *not* happen and the person has to know why.
 */
export async function runWrite<T = CommandBody>(request: CommandRequest<Record<string, unknown>>): Promise<Partial<T>> {
  try {
    return ((await runCommand<Record<string, unknown>>(request)) ?? {}) as Partial<T>;
  } catch (error) {
    if (writeWasAccepted(error)) return {};
    throw error;
  }
}

/**
 * F-22: the server gives every answer an `x-request-id` (`requestContext`) and echoes `requestId`
 * in JSON error bodies (`sendError` / `commandExecutor`). Keep it on the error so the person can
 * quote it to support and the log line can be found, even when a proxy or CORS boundary hides
 * custom headers; a response with neither header nor body id simply carries nothing.
 */
function requestIdOf(res: Response, body?: unknown): string | undefined {
  try {
    const headers = (res as { headers?: { get?: (name: string) => string | null } }).headers;
    const fromHeader = headers?.get?.('x-request-id');
    if (typeof fromHeader === 'string' && fromHeader.trim()) return fromHeader.trim();
  } catch {
    // fall through to JSON body fallback
  }
  const fromBody = (body as { requestId?: unknown } | null | undefined)?.requestId;
  return typeof fromBody === 'string' && fromBody.trim() ? fromBody.trim() : undefined;
}

/**
 * The server's own explanation of a refusal. This app's routes answer in more than one shape and both
 * are real: most say `{ message }`, and the inventory routes say `{ error }` (a delivery refused because
 * more was sent than was left answers `{ error: 'Only 3 left' }`, which is the one sentence that tells
 * the person what to change). Reading only one of them turns those refusals into "The server answered
 * 409" — so all the shapes this app actually uses are read, in order, and the first non-empty wins.
 */
function refusalMessage(raw: unknown, status: number): string {
  if (raw && typeof raw === 'object') {
    const body = raw as Record<string, unknown>;
    for (const key of ['message', 'error']) {
      const value = body[key];
      if (typeof value === 'string' && value.trim()) return serverAnswer(value);
    }
  }
  return startupWords.t('runCommand.serverAnswered', { status });
}

/** What went wrong, in words a person can act on. Never empty, never "undefined". */
/**
 * A 403 in this app means more than one thing, and only one of them is about a role:
 *
 * - a role refusal, which the screen explains as "your role cannot do that";
 * - "verify your email", which the person can actually do right now;
 * - "set up two-step login", which also comes with a code the screen acts on.
 *
 * Replacing the server's sentence in the last two cases hides the one instruction that would let the
 * person through, so the server's own words are kept whenever they are more specific than a role.
 */
const SERVER_403_IS_MORE_SPECIFIC = /verify|two.?step|two_step|recovery/i;

// Only translate these fixed 403s. A more specific server instruction, including any
// dynamic detail, must not be replaced by a guessed translation.
const AUTH_REFUSALS = new Map<string, Localized<string>>([
  ['Access Denied: Please verify your email address.', remediesRows['runCommand.verifyYourEmailAddressThen']],
  ['Verify your email address first, then open the invitation again.', remediesRows['runCommand.verifyYourEmailAddressFirst']],
  ['A workspace you belong to requires two-step login: set up an authenticator app to continue', remediesRows['runCommand.workspaceYouBelongRequiresTwo']],
]);

/**
 * AI12-N3: a refusal the app writes itself, in the language the person is reading.
 *
 * These are the generic fallback replies, separate from the known authentication
 * instructions above. Other specific verification instructions keep their original wording.
 */
type CommandWords = {
  sessionEnded: string;
  role: string;
  didNotWork: string;
  timeoutRetry: string;
  timeoutCheckFirst: string;
  reference: (id: string) => string;
};

function commandWordsIn(language: Language): CommandWords {
  return {
    sessionEnded: remediesRows['runCommand.sessionEnded'][language] ?? remediesRows['runCommand.sessionEnded'].en,
    role: remediesRows['runCommand.role'][language] ?? remediesRows['runCommand.role'].en,
    didNotWork: remediesRows['runCommand.didNotWork'][language] ?? remediesRows['runCommand.didNotWork'].en,
    timeoutRetry: remediesRows['runCommand.timeoutRetry'][language] ?? remediesRows['runCommand.timeoutRetry'].en,
    timeoutCheckFirst: remediesRows['runCommand.timeoutCheckFirst'][language] ?? remediesRows['runCommand.timeoutCheckFirst'].en,
    reference: (id: string) => remediesWords.t('runCommand.reference', { id }, language),
  };
}

const COMMAND_WORDS = Object.fromEntries(LANGUAGES.map(language => [language, commandWordsIn(language)])) as Record<Language, CommandWords>;

export function commandErrorMessage(error: unknown, language: Language = 'en'): string {
  const words: CommandWords = COMMAND_WORDS[language] ?? COMMAND_WORDS.en;
  if (error instanceof ServerCommandError) {
    if (error.status === 401) return words.sessionEnded;
    if (error.status === 408) {
      const timeoutCode = (error.body as { code?: unknown } | undefined)?.code;
      if (timeoutCode === 'REQUEST_TIMEOUT') return words.timeoutRetry;
      if (timeoutCode === 'REQUEST_TIMEOUT_CHECK_FIRST') return words.timeoutCheckFirst;
    }
    if (error.status === 403) {
      // an API key's refusals are not about the person's role: say what the key needs instead
      const keyCode = refusalCodeOf(error);
      const keyRefusal = keyCode === 'PERSON_ONLY' || keyCode === 'WORKSPACE_SCOPE' ? describeRefusalCode(keyCode, error.message, language) : null;
      if (keyRefusal) return `${keyRefusal.title}. ${keyRefusal.remedy}`;
      const known = AUTH_REFUSALS.get(serverWords(error.message));
      if (known) return localized(known, language);
      return SERVER_403_IS_MORE_SPECIFIC.test(serverWords(error.message)) ? error.message : words.role;
    }
    // N-3: a coded refusal says what happened and what to do
    const coded = describeRefusalCode(refusalCodeOf(error), error.message, language, refusalScopeOf(error));
    const base = coded
      ? (refusalEntry(refusalCodeOf(error))?.keepsServerWords && error.message ? coded.remedy : `${coded.title}. ${coded.remedy}`)
      : (error.message || words.didNotWork);
    // F-22: every 5xx server failure shows the person its request id so support can find the exact log line
    if (error.status >= 500 && error.requestId && !base.includes(error.requestId)) {
      return `${base} (${words.reference(error.requestId)})`;
    }
    return base;
  }
  if (error instanceof Error) return error.message || words.didNotWork;
  // `String(undefined)` is the word "undefined", which is the one thing this must never show
  if (error === undefined || error === null) return words.didNotWork;
  return String(error) || words.didNotWork;
}
