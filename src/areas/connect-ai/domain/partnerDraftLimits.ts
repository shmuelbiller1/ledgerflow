/**
 * TB-18 (#2086): how much a connected app may draft in one set of books, and how it is told to slow down.
 *
 * The owner decided on 29 Dec: the limits are per **set of books**, shared by every connection (a second app on the
 * same books cannot buy more room), and they are about *drafts* — the work an app prepares for a person to check —
 * never about the person's own typing.
 *
 *   - 500 drafts a day;
 *   - about 60 drafts a minute;
 *   - new drafts pause once about 200 already wait for a person to review them;
 *   - one first import gets a higher, fixed (not unlimited) allowance, which also lifts the waiting pause while it
 *     runs. Once that day is over the allowance is spent for good.
 *
 * Every number lives here and nowhere else, and every refusal names the number and when it starts again.
 */
import { fromDayNumber } from '../../../lib/calendarDate';

export const PARTNER_DRAFT_LIMITS = {
  /** Drafts one set of books may take from connected apps in one UTC day. */
  perDay: 500,
  /** Drafts one set of books may take in a minute — about one a second. */
  perMinute: 60,
  /** Drafts waiting for a person at which new drafts pause. */
  waitingPause: 200,
  /**
   * The one-time higher allowance for a first import: a fixed number for the day it runs (still a limit — a broken
   * app cannot fill the books), and the waiting pause lifted for it, because a first import is exactly the case where
   * hundreds of drafts wait at once.
   */
  firstImport: { perDay: 5_000, waitingPause: 5_000 },
} as const;

export interface DraftLimitsInForce {
  perDay: number;
  perMinute: number;
  waitingPause: number;
  /** the higher first-import allowance is running today */
  firstImport: boolean;
}

/** The limits that apply today: the first-import allowance while it runs, the ordinary ones after it. */
export function draftLimitsInForce(firstImportDay: string | null | undefined, day: string): DraftLimitsInForce {
  const firstImport = !!firstImportDay && firstImportDay === day;
  return firstImport
    ? { perDay: PARTNER_DRAFT_LIMITS.firstImport.perDay, perMinute: PARTNER_DRAFT_LIMITS.perMinute, waitingPause: PARTNER_DRAFT_LIMITS.firstImport.waitingPause, firstImport }
    : { perDay: PARTNER_DRAFT_LIMITS.perDay, perMinute: PARTNER_DRAFT_LIMITS.perMinute, waitingPause: PARTNER_DRAFT_LIMITS.waitingPause, firstImport };
}

export interface DraftLimitCounts {
  /** drafts these books took today, from every connection */
  draftsToday: number;
  /** drafts these books took in the minute that holds `now` */
  draftsThisMinute: number;
  /** drafts waiting for a person in these books, from every connection */
  waiting: number;
}

export interface DraftLimitRefusal {
  status: 429;
  code: 'DRAFT_DAILY_LIMIT' | 'DRAFT_MINUTE_LIMIT' | 'DRAFT_REVIEW_PAUSE';
  message: string;
  details: Record<string, unknown>;
  retryAfter?: number;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** "in 3 hours 12 minutes", "in 34 seconds" — from epoch arithmetic, so no clock-zone reading happens. */
export function inWords(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  if (whole < 60) return `in ${whole} second${whole === 1 ? '' : 's'}`;
  const minutes = Math.round(whole / 60);
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return `in ${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${rest} minute${rest === 1 ? '' : 's'}` : ''}`;
}

/** Seconds until the UTC day that holds `now` ends: when the daily count starts again. */
export function secondsUntilDraftDayResets(now: number): number {
  const next = (Math.floor(now / DAY) + 1) * DAY;
  return Math.max(1, Math.ceil((next - now) / 1000));
}

/** Seconds until the minute that holds `now` ends: when the per-minute count starts again. */
export function secondsUntilDraftMinuteResets(now: number): number {
  const next = (Math.floor(now / MINUTE) + 1) * MINUTE;
  return Math.max(1, Math.ceil((next - now) / 1000));
}

/**
 * What a set of books says to the next draft, or `null` when it may take one. A refusal names the number, and says
 * when drafts start again — or, for the review pause, what the person has to do.
 */
export function draftLimitRefusal(limits: DraftLimitsInForce, counts: DraftLimitCounts, now: number): DraftLimitRefusal | null {
  if (counts.draftsToday >= limits.perDay) {
    const retryAfter = secondsUntilDraftDayResets(now);
    return {
      status: 429, code: 'DRAFT_DAILY_LIMIT',
      message: `These books have taken ${limits.perDay} drafts from connected apps today, the daily limit. New drafts start again at midnight UTC, ${inWords(retryAfter)}.`,
      details: { limit: limits.perDay, used: counts.draftsToday, window: 'day', firstImport: limits.firstImport },
      retryAfter,
    };
  }
  if (counts.draftsThisMinute >= limits.perMinute) {
    const retryAfter = secondsUntilDraftMinuteResets(now);
    return {
      status: 429, code: 'DRAFT_MINUTE_LIMIT',
      message: `These books have taken ${limits.perMinute} drafts from connected apps in the last minute, which is about one a second. Send the next draft ${inWords(retryAfter)}.`,
      details: { limit: limits.perMinute, used: counts.draftsThisMinute, window: 'minute' },
      retryAfter,
    };
  }
  if (counts.waiting >= limits.waitingPause) {
    return {
      status: 429, code: 'DRAFT_REVIEW_PAUSE',
      message: `${counts.waiting} drafts from connected apps are waiting for a person in these books, so new drafts are paused until some are reviewed. Nothing is lost: the drafts already sent are ready to check.`,
      details: { limit: limits.waitingPause, waiting: counts.waiting, pause: 'review' },
    };
  }
  return null;
}

/**
 * The UTC day and minute that hold `now`, as the keys the counters are kept under. The day comes from the epoch-day
 * arithmetic of the date helpers, not from the machine's own clock (F-14).
 */
export function draftWindows(now: number): { day: string; minute: string } {
  return { day: fromDayNumber(Math.floor(now / DAY)), minute: String(Math.floor(now / MINUTE)) };
}
