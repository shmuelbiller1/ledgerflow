import { shellWords } from '../locales/areas/shell-words';
import { secureId } from './secureId';
/**
 * The three fixes for the bug families in docs/BUG_PATTERNS.md (scripts/bug-patterns.ts), so
 * each finding is a few lines to repair:
 *
 *  - `ActionResult` + `ok()/failed()`: an action reports failure instead of swallowing it
 *    (swallowing-action, success-after-call). Show success only when `result.ok`.
 *  - `runOnce`: one click → one request with one idempotency key; a second click while the
 *    first is pending is ignored (double submits, #105, #97).
 *  - `workspaceScope`: capture the workspace before an await; after it, `isCurrent()` says
 *    whether the user is still in the same books (stale-async, #99, #100, #102, #107).
 *  - `identityScope`: the same for the signed-in account and the workspace together (AUD-13): an
 *    answer that arrives after a sign-out, another sign-in or a workspace switch is dropped.
 *  - `allSettledWrites`: when several rows must be written from the client, write all, then
 *    report exactly which failed — never "done" for a partial batch (write-in-loop). A real
 *    all-or-nothing change belongs in one server route.
 */

export type ActionResult<T = void> = { ok: true; value: T } | { ok: false; error: string };

export const ok = <T>(value: T): ActionResult<T> => ({ ok: true, value });
export const failed = (error: unknown): ActionResult<never> => ({
  ok: false,
  error: error instanceof Error ? error.message : typeof error === 'string' ? error : shellWords.t('serverAction.changeWasNotSaved'),
});

/** Turns a throwing write into an ActionResult (never throws itself). */
export async function attempt<T>(write: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return ok(await write());
  } catch (err) {
    return failed(err);
  }
}

const pending = new Map<string, Promise<unknown>>();

let fallbackCounter = 0;

/** Runs `write` once per `key` at a time; a repeat while it runs gets the same promise. */
export function runOnce<T>(key: string, write: (idempotencyKey: string) => Promise<T>): Promise<T> {
  const running = pending.get(key) as Promise<T> | undefined;
  if (running) return running;
  const idempotencyKey = `${key}:${Date.now().toString(36)}:${secureId('') ?? `${Date.now().toString(36)}-${++fallbackCounter}`}`;
  const p = write(idempotencyKey).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

export const isRunning = (key: string) => pending.has(key);

/** Captures the workspace now; after an await, `isCurrent()` is false if the user switched books. */
export function workspaceScope(getWorkspaceId: () => string | null | undefined) {
  const at = getWorkspaceId() ?? null;
  return { workspaceId: at, isCurrent: () => (getWorkspaceId() ?? null) === at };
}

/** AUD-13: the account and the workspace at the start of an async request; `isCurrent()` after it says both are unchanged. */
export function identityScope(getUid: () => string | null | undefined, getWorkspaceId: () => string | null | undefined) {
  const uid = getUid() ?? null;
  const workspace = workspaceScope(getWorkspaceId);
  return { uid, workspaceId: workspace.workspaceId, isCurrent: () => (getUid() ?? null) === uid && workspace.isCurrent() };
}

/** Writes every item, then says exactly which ones failed (no partial "done"). */
export async function allSettledWrites<I, T>(items: I[], write: (item: I) => Promise<T>) {
  const results = await Promise.allSettled(items.map(write));
  const done: { item: I; value: T }[] = [];
  const failures: { item: I; error: string }[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') done.push({ item: items[i], value: r.value });
    else failures.push({ item: items[i], error: failed(r.reason).ok === false ? (failed(r.reason) as { error: string }).error : shellWords.t('serverAction.failed') });
  });
  return { done, failures, allOk: failures.length === 0 };
}

/**
 * #114: one operation id per intended payment (or other non-repeatable write). The same request
 * body gets the same id until it succeeds, so a retry after a lost reply is recognised by the
 * server and recorded once; a changed request gets a new id.
 */
export function operationIdFor(ids: Map<string, string>, body: string): string {
  const existing = ids.get(body);
  if (existing) return existing;
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; // NOSONAR: S2245 — non-cryptographic Math.random fallback for idempotency operation id
  ids.set(body, id);
  return id;
}
