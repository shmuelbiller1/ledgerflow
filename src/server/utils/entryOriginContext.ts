import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestUser } from '../auth/requestUser';
import type { EntryOrigin } from '../../lib/entryOrigin';

/**
 * What is writing to the books right now (docs/PLAN.md §20). The request sets it from who signed in; a step that knows
 * more (an accepted draft, a bank line, an import, the daily job) says so around its own work. The ledger door reads it,
 * so no writer has to pass it on and no caller can send its own.
 */
type Source = () => EntryOrigin;
const origins = new AsyncLocalStorage<Source>();
const recordedAlone = new AsyncLocalStorage<boolean>();

/** Work recorded by an app alone, with no person in the step: outside effects such as a thank-you email wait. */
export function withRecordedAlone<T>(work: () => T): T {
  return recordedAlone.run(true, work);
}

export function isRecordedAlone(): boolean {
  return recordedAlone.getStore() === true;
}

const NAME_LIMIT = 120;

/** The way in for a signed-in caller: a person, an API key, Flo's own token or a connected app. */
export function originOfUser(user: RequestUser | undefined): EntryOrigin {
  if (!user) return { via: 'system' };
  if (user.agentGrantId) return { via: 'app_draft' };
  if (user.assistantSandboxId) return { via: 'flo_draft' };
  if (user.developerWorkspaceId || user.usedApiKeyId) return { via: 'api', ...(user.apiKeyName ? { app: user.apiKeyName.slice(0, NAME_LIMIT) } : {}) };
  return { via: 'person' };
}

/** Read when an entry is written, because the caller is signed in after the request starts. */
export function withRequestOrigin<T>(user: () => RequestUser | undefined, work: () => T): T {
  return origins.run(() => originOfUser(user()), work);
}

/** Adds what this step knows to the way in that is already known. */
export function withEntryOrigin<T>(known: Partial<EntryOrigin>, work: () => T): T {
  const outer = origins.getStore();
  return origins.run(() => ({ ...(outer?.() ?? { via: 'system' }), ...known }), work);
}

/** A command run for a signed-in caller; keeps what is already known, such as an accepted draft. */
export function withCommandOrigin<T>(user: RequestUser | undefined, command: string, work: () => T): T {
  const outer = origins.getStore();
  return origins.run(() => ({ ...(outer?.() ?? originOfUser(user)), command }), work);
}

/**
 * A person took a bank line or a file into the books. An API key, an accepted draft or the daily job doing the same keeps
 * its own way in, and still names the record.
 */
export function withPersonOrigin<T>(known: Pick<EntryOrigin, 'via' | 'from'>, work: () => T): T {
  const outer = origins.getStore();
  return origins.run(() => {
    const base: EntryOrigin = outer?.() ?? { via: 'system' };
    return { ...base, via: base.via === 'person' ? known.via : base.via, ...(known.from ? { from: known.from } : {}) };
  }, work);
}

/** The way in when a request, job or step said it; undefined outside of one. */
export const knownEntryOrigin = (): EntryOrigin | undefined => origins.getStore()?.();

export const currentEntryOrigin = (): EntryOrigin => knownEntryOrigin() ?? { via: 'system' };
