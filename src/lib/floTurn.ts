import type { ScreenMessage } from './floScreenChat';
import { runCommand, ServerCommandError, type CommandRequest } from './runCommand';

/**
 * One Flo turn that survives a dropped connection.
 *
 * A laptop that sleeps or a phone that locks while Flo is answering loses the connection, but the server
 * still finishes the turn and keeps the reply for an hour under the turn id chosen here. So when the
 * connection drops, this waits until the tab is in view and online again and fetches that reply, instead
 * of showing an error for an answer that was in fact given (and whose drafted changes were saved).
 */
export interface FloTurnDeps {
  run?: <T>(request: CommandRequest<T>) => Promise<T>;
  /** Waits between tries; a hidden tab's timers are slowed by the browser, which is fine here. */
  wait?: (ms: number) => Promise<void>;
  /** True when the tab is in view and the browser thinks it is online. */
  active?: () => boolean;
  newId?: () => string;
  /** Called once when the connection dropped and the reply is being fetched. */
  onReconnecting?: () => void;
  /** The last messages on screen, so Flo can follow the thread when memory is off (never stored). */
  recent?: ReadonlyArray<ScreenMessage>;
  /** Continue one older chat of this person in this workspace. Left out, the server starts a new chat. */
  chatId?: string;
}

/** How often, and how many times while the tab is active, the reply is asked for (about four minutes). */
export const RECOVERY_INTERVAL_MS = 4_000;
export const RECOVERY_ATTEMPTS = 60;

/** The connection dropped before the answer arrived: no answer at all, or an answer cut off mid-way. */
export function isDroppedConnection(error: unknown): boolean {
  if (error instanceof ServerCommandError) return error.accepted || (error.status === 408 && (error.body as { code?: unknown } | undefined)?.code === 'REQUEST_TIMEOUT_CHECK_FIRST');
  return error instanceof TypeError; // what fetch throws when the network goes away
}

const browserActive = () =>
  (typeof document === 'undefined' || document.visibilityState !== 'hidden')
  && (typeof navigator === 'undefined' || navigator.onLine !== false);

export async function sendFloTurn<T>(path: string, question: string, deps: FloTurnDeps = {}): Promise<T> {
  const run = deps.run ?? runCommand;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  const active = deps.active ?? browserActive;
  const turnId = (deps.newId ?? (() => crypto.randomUUID()))();
  try {
    return await run<T>({ path, method: 'POST', body: { question, turnId, ...(deps.recent?.length ? { recent: deps.recent } : {}), ...(deps.chatId ? { chatId: deps.chatId } : {}) } });
  } catch (error) {
    if (!isDroppedConnection(error)) throw error;
    deps.onReconnecting?.();
    let attempts = 0;
    while (attempts < RECOVERY_ATTEMPTS) {
      await wait(RECOVERY_INTERVAL_MS);
      if (!active()) continue; // asleep, hidden or offline: try again once the person is back
      attempts++;
      try {
        return await run<T>({ path: `${path}/${encodeURIComponent(turnId)}` });
      } catch (retryError) {
        const notReady = retryError instanceof ServerCommandError && (retryError.status === 404 ||
          (retryError.status === 409 && (retryError.body as { code?: unknown } | undefined)?.code === 'TURN_IN_PROGRESS'));
        if (!notReady && !isDroppedConnection(retryError)) throw retryError;
      }
    }
    throw error;
  }
}

export interface MemoryOffer { settings: { enabled: boolean; compressAfterDays: number; budgetTokens: number }; maxTokens: number; retentionDays: number; saved?: true }

/** The server's offer, or nothing when it is not whole: a half-known price is not something to agree to. */
export function safeMemoryOffer(value: unknown): MemoryOffer | undefined {
  const offer = value as Partial<MemoryOffer> | null | undefined;
  return offer?.settings?.enabled === true && Number.isFinite(offer.maxTokens) && Number.isFinite(offer.retentionDays)
    ? { settings: offer.settings, maxTokens: offer.maxTokens!, retentionDays: offer.retentionDays! } : undefined;
}

/** FILTERS: the dashboard filter Flo offered, exactly as the chat card applies it (kept in the person's browser). */
export interface DashboardFilterOffer {
  /** true for "back to normal": the card clears the filter the person has in their browser. */
  clear?: true;
  filter: { range: 'month' | 'quarter' | 'year' | 'custom'; period?: { startDate: string; endDate: string }; labels: string | null; accountIds: string[]; accounts: Array<{ id: string; name: string }> };
  period: { startDate: string; endDate: string };
  follows: string[];
  cannotNarrow: string[];
}

/** The server's filter offer, or nothing when it is not whole: a half-known filter is not something to apply. */
export function safeDashboardFilterOffer(value: unknown): DashboardFilterOffer | undefined {
  const offer = value as Partial<DashboardFilterOffer> | null | undefined;
  const f = offer?.filter;
  if (offer?.clear === true) {
    // a clear offer carries no filter of its own: the card only removes the stored one
    return {
      clear: true,
      filter: { range: 'month', labels: null, accountIds: [], accounts: [] },
      period: { startDate: '', endDate: '' },
      follows: [],
      cannotNarrow: [],
    };
  }
  const day = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!f || !['month', 'quarter', 'year', 'custom'].includes(String(f.range)) || !day(offer?.period?.startDate) || !day(offer?.period?.endDate)) return undefined;
  if (f.range === 'custom' && !(day(f.period?.startDate) && day(f.period?.endDate))) return undefined;
  return {
    ...(offer?.clear === true ? { clear: true as const } : {}),
    filter: {
      range: f.range as DashboardFilterOffer['filter']['range'],
      ...(f.period ? { period: f.period } : {}),
      labels: typeof f.labels === 'string' && f.labels ? f.labels : null,
      accountIds: Array.isArray(f.accountIds) ? f.accountIds.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [],
      accounts: Array.isArray(f.accounts) ? f.accounts.filter(a => a && typeof a.id === 'string').map(a => ({ id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id })) : [],
    },
    period: { startDate: offer!.period!.startDate, endDate: offer!.period!.endDate },
    follows: Array.isArray(offer?.follows) ? offer!.follows.filter((n): n is string => typeof n === 'string') : [],
    cannotNarrow: Array.isArray(offer?.cannotNarrow) ? offer!.cannotNarrow.filter((n): n is string => typeof n === 'string') : [],
  };
}

export interface DailyRoundOffer { costCredits: number }

/** The daily-round offer Flo shows before the round runs; hidden when the cost is missing or malformed. */
export function safeDailyRoundOffer(value: unknown): DailyRoundOffer | undefined {
  const offer = value as Partial<DailyRoundOffer> | null | undefined;
  return typeof offer?.costCredits === 'number' && Number.isFinite(offer.costCredits) && offer.costCredits >= 0
    ? { costCredits: offer.costCredits } : undefined;
}
