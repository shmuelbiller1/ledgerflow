/**
 * TB-18 (#2086) — draft limits from a connected app, as the owner decided on 29 Dec:
 *
 *   - 500 drafts a day per set of books, shared by every connection (not one allowance per app);
 *   - about 60 drafts a minute;
 *   - new drafts pause once about 200 wait for a person to review;
 *   - one first import gets a higher, fixed allowance (5,000 for its day) which also lifts the waiting pause while it
 *     runs, and is spent for good once that day is over;
 *   - every refusal says "drafts" and when drafts start again.
 *
 * The numbers are in `src/lib/partnerDraftLimits.ts` and nowhere else; the counters are one row per set of books
 * (`agentDraftUsage/<workspaceId>`), so two apps share one allowance.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PARTNER_DRAFT_LIMITS, draftLimitRefusal, draftLimitsInForce, draftWindows,
  inWords, secondsUntilDraftDayResets, secondsUntilDraftMinuteResets,
} from '../areas/connect-ai/domain/partnerDraftLimits';
import { consumePartnerDraft, readPartnerDraftUsage } from '../areas/connect-ai/server/partnerDraftUsage';
import { AgentGrantRefused } from '../server/auth/agentGrant';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';

/** 10:20:30 UTC on 29 Dec 2026, and a fixed minute start for the minute tests. */
const NOW = Date.UTC(2026, 11, 29, 10, 20, 30);
const WS = 'ws-tb18';

test('TB-18: the numbers are the owner\'s, and they live in one place', () => {
  assert.equal(PARTNER_DRAFT_LIMITS.perDay, 500);
  assert.equal(PARTNER_DRAFT_LIMITS.perMinute, 60);
  assert.equal(PARTNER_DRAFT_LIMITS.waitingPause, 200);
  // a first import gets more, but a fixed number — never unlimited
  assert.equal(PARTNER_DRAFT_LIMITS.firstImport.perDay, 5_000);
  assert.equal(PARTNER_DRAFT_LIMITS.firstImport.waitingPause, 5_000);
  assert.equal(draftWindows(NOW).day, '2026-12-29');
});

test('TB-18: the 500th draft of the day is allowed and the 501st says when drafts start again', () => {
  const limits = draftLimitsInForce(null, '2026-12-29');
  assert.equal(draftLimitRefusal(limits, { draftsToday: 499, draftsThisMinute: 0, waiting: 0 }, NOW), null);
  const refused = draftLimitRefusal(limits, { draftsToday: 500, draftsThisMinute: 0, waiting: 0 }, NOW);
  assert.equal(refused?.code, 'DRAFT_DAILY_LIMIT');
  assert.equal(refused?.status, 429);
  // 10:20:30 UTC is 13 hours 39 minutes 30 seconds before midnight UTC
  assert.equal(refused?.retryAfter, secondsUntilDraftDayResets(NOW));
  assert.equal(refused?.retryAfter, 13 * 3600 + 39 * 60 + 30);
  assert.match(refused!.message, /500 drafts/);
  assert.match(refused!.message, /New drafts start again at midnight UTC, in 13 hours 40 minutes\./);
});

test('TB-18: about one draft a second — the 61st in a minute waits for the next minute', () => {
  const limits = draftLimitsInForce(null, '2026-12-29');
  assert.equal(draftLimitRefusal(limits, { draftsToday: 0, draftsThisMinute: 59, waiting: 0 }, NOW), null);
  const refused = draftLimitRefusal(limits, { draftsToday: 0, draftsThisMinute: 60, waiting: 0 }, NOW);
  assert.equal(refused?.code, 'DRAFT_MINUTE_LIMIT');
  assert.equal(refused?.retryAfter, secondsUntilDraftMinuteResets(NOW));
  assert.equal(refused?.retryAfter, 30);
  assert.match(refused!.message, /60 drafts/);
  assert.match(refused!.message, /in 30 seconds/);
});

test('TB-18: 200 drafts waiting for a person pause new drafts, and say what to do', () => {
  const limits = draftLimitsInForce(null, '2026-12-29');
  assert.equal(draftLimitRefusal(limits, { draftsToday: 0, draftsThisMinute: 0, waiting: 199 }, NOW), null);
  const refused = draftLimitRefusal(limits, { draftsToday: 0, draftsThisMinute: 0, waiting: 200 }, NOW);
  assert.equal(refused?.code, 'DRAFT_REVIEW_PAUSE');
  assert.match(refused!.message, /200 drafts .* waiting for a person/);
  assert.match(refused!.message, /paused until some are reviewed/);
});

test('TB-18: the first import gets the higher allowance and lifts the pause, for that day only', () => {
  const firstImport = draftLimitsInForce('2026-12-29', '2026-12-29');
  assert.equal(firstImport.firstImport, true);
  assert.equal(firstImport.perDay, 5_000);
  // 500 a day would have stopped it, and 900 waiting would have paused it: the import goes on
  assert.equal(draftLimitRefusal(firstImport, { draftsToday: 500, draftsThisMinute: 0, waiting: 900 }, NOW), null);
  assert.equal(draftLimitRefusal(firstImport, { draftsToday: 4_999, draftsThisMinute: 0, waiting: 0 }, NOW), null);
  // but it is a fixed number, not unlimited
  assert.equal(draftLimitRefusal(firstImport, { draftsToday: 5_000, draftsThisMinute: 0, waiting: 0 }, NOW)?.code, 'DRAFT_DAILY_LIMIT');
  // the next day the ordinary limits are back, and the one-time allowance is spent for good
  const tomorrow = draftLimitsInForce('2026-12-29', '2026-12-30');
  assert.equal(tomorrow.firstImport, false);
  assert.equal(tomorrow.perDay, 500);
  assert.equal(draftLimitRefusal(tomorrow, { draftsToday: 500, draftsThisMinute: 0, waiting: 0 }, NOW)?.code, 'DRAFT_DAILY_LIMIT');
});

test('TB-18: the words a person reads, counted from epochs and in plain minutes and hours', () => {
  assert.equal(inWords(1), 'in 1 second');
  assert.equal(inWords(30), 'in 30 seconds');
  assert.equal(inWords(90), 'in 2 minutes');
  assert.equal(inWords(3600), 'in 1 hour');
  assert.equal(inWords(3600 + 120), 'in 1 hour 2 minutes');
});

test('TB-18: the counters are one row per set of books, a day resets them, and the first draft claims the first import', async () => {
  const memory = new MemoryDb();
  const db = memory as unknown as Firestore;
  const first = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW });
  assert.equal(first.firstImport, true, 'the first draft these books ever take is a first import');
  assert.equal(first.draftsToday, 1);
  assert.equal(first.draftsThisMinute, 1);

  // another connection on the same books: the same allowance, not a new one
  const second = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW + 1_000 });
  assert.equal(second.draftsToday, 2);
  assert.equal(second.firstImport, true);

  // the same books tomorrow: a fresh day, and the first-import allowance is behind us
  const tomorrow = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW + 86_400_000 });
  assert.equal(tomorrow.draftsToday, 1);
  assert.equal(tomorrow.firstImport, false);
  const read = await readPartnerDraftUsage(db, { workspaceId: WS, waiting: 7, now: NOW + 86_400_000 });
  assert.deepEqual(
    { draftsToday: read.draftsToday, firstImport: read.firstImport, limit: read.perDay, waiting: read.waiting },
    { draftsToday: 1, firstImport: false, limit: 500, waiting: 7 },
  );
});

test('TB-18: a book at 200 waiting is refused for the next connection too, with DRAFT_REVIEW_PAUSE', async () => {
  const memory = new MemoryDb();
  const db = memory as unknown as Firestore;
  // a first import is not what this is: these books used theirs weeks ago
  memory.seed(`agentDraftUsage/${WS}`, { workspaceId: WS, firstImportDay: '2026-12-01' });
  await assert.rejects(
    () => consumePartnerDraft(db, { workspaceId: WS, waiting: 200, now: NOW }),
    (error: unknown) => {
      assert.ok(error instanceof AgentGrantRefused);
      assert.equal(error.code, 'DRAFT_REVIEW_PAUSE');
      assert.equal(error.status, 429);
      assert.match(error.message, /200 drafts/);
      return true;
    },
  );
});

test('TB-18: a retry of the same draft takes no second place in the allowance', async () => {
  const memory = new MemoryDb();
  const db = memory as unknown as Firestore;
  const first = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW, draftId: 'dr_one' });
  assert.equal(first.draftsToday, 1);
  // the save failed halfway and the app sent the same Idempotency-Key again: the same draft, not a new one
  const again = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW + 500, draftId: 'dr_one' });
  assert.equal(again.draftsToday, 1);
  assert.equal(again.draftsThisMinute, 1);
  // another draft is another place
  const next = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW + 900, draftId: 'dr_two' });
  assert.equal(next.draftsToday, 2);
  // and tomorrow the ids of today are behind us
  const tomorrow = await consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW + 86_400_000, draftId: 'dr_one' });
  assert.equal(tomorrow.draftsToday, 1);
});

test('TB-18: the day\'s 500 are counted across connections and the 501st is refused', async () => {
  const memory = new MemoryDb();
  const db = memory as unknown as Firestore;
  // a day already spent by this book (written as the counter row the service keeps)
  memory.seed(`agentDraftUsage/${WS}`, {
    workspaceId: WS, day: '2026-12-29', dayCount: 500, minute: String(Math.floor(NOW / 60_000)), minuteCount: 0,
    firstImportDay: '2026-12-01',
  });
  await assert.rejects(
    () => consumePartnerDraft(db, { workspaceId: WS, waiting: 0, now: NOW }),
    (error: unknown) => {
      assert.ok(error instanceof AgentGrantRefused);
      assert.equal(error.code, 'DRAFT_DAILY_LIMIT');
      assert.equal(error.retryAfter, secondsUntilDraftDayResets(NOW));
      assert.match(error.message, /500 drafts/);
      return true;
    },
  );
});
