/**
 * TB-18 (#2086): the counters behind the draft limits. One row per **set of books**, not per connection, so two apps
 * on one set of books share one allowance (the owner's decision of 29 Dec).
 *
 * The numbers themselves live in `src/lib/partnerDraftLimits.ts`; this file only keeps the count and asks it.
 */
import type { Firestore } from '../../../server/db/firestore';
import { AGENT_DRAFT_USAGE_COLLECTION } from '../../../lib/agentPartnerContract';
import {
  draftLimitRefusal, draftLimitsInForce, draftWindows, type DraftLimitsInForce,
} from '../domain/partnerDraftLimits';
import { AgentGrantRefused } from '../../../server/auth/agentGrant';

export interface DraftUsage extends DraftLimitsInForce {
  draftsToday: number;
  draftsThisMinute: number;
  waiting: number;
}

type StoredUsage = {
  workspaceId: string;
  day?: string;
  dayCount?: number;
  minute?: string;
  minuteCount?: number;
  /** the day the one-time first-import allowance was used for; once spent, never again */
  firstImportDay?: string | null;
  /** the drafts this row has charged today, so a retry of one of them takes no second place */
  chargedDraftIds?: string[];
  /**
   * The drafts charged whose steps are not saved yet: the review pause counts them, so two connections preparing at
   * the same moment cannot both read a queue below the pause and then fill it past the limit. Each one is dropped when
   * its steps are saved, and one left behind by a failure lapses after `WAITING_RESERVATION_MS`.
   */
  waitingDraftIds?: Array<{ id: string; at: number }>;
  updatedAt?: string;
};

/** How long a charged draft counts as waiting before its steps are saved (a request takes seconds, never minutes). */
export const WAITING_RESERVATION_MS = 15 * 60_000;

/** How many draft ids one day keeps: the day's own ceiling plus the first import's, with room to spare. */
const CHARGED_IDS_KEPT = 5_600;

/**
 * Take one draft's place in today's allowance for these books, or refuse with the number and when it starts again.
 * `waiting` is how many drafts wait for a person right now (the sandbox queue), asked by the caller from the store
 * that holds them. The first draft ever taken in these books claims the one-time first-import allowance for that day.
 */
export async function consumePartnerDraft(
  db: Firestore,
  input: { workspaceId: string; waiting: number; now?: number; draftId?: string },
): Promise<DraftUsage> {
  const now = input.now ?? Date.now();
  const { day, minute } = draftWindows(now);
  const ref = db.collection(AGENT_DRAFT_USAGE_COLLECTION).doc(input.workspaceId);
  let usage: DraftUsage | undefined;
  const draftId = input.draftId;
  await db.runTransaction(async tx => {
    const stored = (await tx.get(ref)).data() as StoredUsage | undefined;
    // the queue the pause is measured by: the drafts a person can see, plus those charged a moment ago whose steps
    // are not saved yet (this request's own place is not counted twice)
    const reserved = reservationsOf(stored, now).filter(entry => entry.id !== draftId);
    const waitingNow = input.waiting + reserved.length;
    const firstImportDay = stored?.firstImportDay ?? day;
    const limits = draftLimitsInForce(firstImportDay, day);
    const spentToday = stored?.day === day ? Number(stored.dayCount || 0) : 0;
    const spentThisMinute = stored?.minute === minute ? Number(stored.minuteCount || 0) : 0;
    // A draft that this row already charged takes no second place: a retry after a failure halfway (the steps were not
    // saved) is the same draft, not a new one — the id is made of the books, the connection and the Idempotency-Key.
    const charged = stored?.day === day && draftId ? (stored.chargedDraftIds || []) : [];
    if (draftId && charged.includes(draftId)) {
      usage = { ...limits, draftsToday: spentToday, draftsThisMinute: spentThisMinute, waiting: waitingNow };
      return;
    }
    const refusal = draftLimitRefusal(limits, { draftsToday: spentToday, draftsThisMinute: spentThisMinute, waiting: waitingNow }, now);
    if (refusal) {
      throw new AgentGrantRefused(refusal.message, refusal.status, refusal.code, refusal.details,
        refusal.retryAfter ? { retryable: true, retryAfter: refusal.retryAfter } : {});
    }
    const next: StoredUsage = {
      ...(storedId(stored)),
      workspaceId: input.workspaceId,
      day, dayCount: spentToday + 1,
      minute, minuteCount: spentThisMinute + 1,
      firstImportDay,
      ...(draftId ? { chargedDraftIds: [...charged, draftId].slice(-CHARGED_IDS_KEPT) } : {}),
      ...(draftId ? { waitingDraftIds: [...reserved, { id: draftId, at: now }].slice(-CHARGED_IDS_KEPT) } : {}),
      updatedAt: new Date(now).toISOString(),
    } as StoredUsage;
    tx.set(ref, next, { merge: false });
    usage = {
      ...limits, draftsToday: spentToday + 1, draftsThisMinute: spentThisMinute + 1, waiting: waitingNow + (draftId ? 1 : 0),
    };
  });
  return usage!;
}

/** What today looks like without spending a draft (the apps' status view, and a test's worked figures). */
export async function readPartnerDraftUsage(
  db: Firestore,
  input: { workspaceId: string; waiting: number; now?: number },
): Promise<DraftUsage> {
  const now = input.now ?? Date.now();
  const { day, minute } = draftWindows(now);
  const stored = (await db.collection(AGENT_DRAFT_USAGE_COLLECTION).doc(input.workspaceId).get()).data() as StoredUsage | undefined;
  const limits = draftLimitsInForce(stored?.firstImportDay ?? day, day);
  return {
    ...limits,
    draftsToday: stored?.day === day ? Number(stored.dayCount || 0) : 0,
    draftsThisMinute: stored?.minute === minute ? Number(stored.minuteCount || 0) : 0,
    waiting: input.waiting + reservationsOf(stored, now).length,
  };
}

/**
 * Give a draft's place in the queue back once its steps are saved: from then on the store itself counts it. Best
 * It is not best effort: a store that fails is answered, not hidden.
 */
export async function releasePartnerDraft(db: Firestore, input: { workspaceId: string; draftId: string }): Promise<void> {
  const ref = db.collection(AGENT_DRAFT_USAGE_COLLECTION).doc(input.workspaceId);
  // A failure is not swallowed: the caller answers it, and a retry of the same draft takes no second place in the
  // allowance (its id is already charged), so a request that failed here loses nothing by being sent again.
  await db.runTransaction(async tx => {
    const stored = (await tx.get(ref)).data() as StoredUsage | undefined;
    if (!stored || !Array.isArray(stored.waitingDraftIds)) return;
    const kept = reservationsOf(stored, Date.now()).filter(entry => entry.id !== input.draftId);
    if (kept.length === stored.waitingDraftIds.length) return;
    tx.set(ref, { ...stored, waitingDraftIds: kept }, { merge: false });
  });
}

/** The reservations still young enough to be a request in flight, in the order they were taken. */
function reservationsOf(stored: StoredUsage | undefined, now: number): Array<{ id: string; at: number }> {
  const list = Array.isArray(stored?.waitingDraftIds) ? stored!.waitingDraftIds : [];
  return list.filter(entry => entry && typeof entry.id === 'string' && Number.isFinite(entry.at) && now - entry.at < WAITING_RESERVATION_MS);
}

function storedId(stored: StoredUsage | undefined): Record<string, unknown> {
  return stored ? { ...stored } : {};
}
