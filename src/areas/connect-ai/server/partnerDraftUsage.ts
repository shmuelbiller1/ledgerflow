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
  updatedAt?: string;
};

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
    const firstImportDay = stored?.firstImportDay ?? day;
    const limits = draftLimitsInForce(firstImportDay, day);
    const spentToday = stored?.day === day ? Number(stored.dayCount || 0) : 0;
    const spentThisMinute = stored?.minute === minute ? Number(stored.minuteCount || 0) : 0;
    // A draft that this row already charged takes no second place: a retry after a failure halfway (the steps were not
    // saved) is the same draft, not a new one — the id is made of the books, the connection and the Idempotency-Key.
    const charged = stored?.day === day && draftId ? (stored.chargedDraftIds || []) : [];
    if (draftId && charged.includes(draftId)) {
      usage = { ...limits, draftsToday: spentToday, draftsThisMinute: spentThisMinute, waiting: input.waiting };
      return;
    }
    const refusal = draftLimitRefusal(limits, { draftsToday: spentToday, draftsThisMinute: spentThisMinute, waiting: input.waiting }, now);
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
      updatedAt: new Date(now).toISOString(),
    } as StoredUsage;
    tx.set(ref, next, { merge: false });
    usage = {
      ...limits, draftsToday: spentToday + 1, draftsThisMinute: spentThisMinute + 1, waiting: input.waiting,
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
    waiting: input.waiting,
  };
}

function storedId(stored: StoredUsage | undefined): Record<string, unknown> {
  return stored ? { ...stored } : {};
}
