/**
 * #1470 E18 (docs/PLAN.md §21): Flo records its own prepared steps inside the owner's limits.
 *
 * This path does not keep its own list of allowed work or its own amount rules. It calls the same shared
 * `stepMayRecordAlone` decision and records through `reviewSandbox` accept, the same door a person's yes takes.
 * Flo's switch lives on the workspace (`floRecording`), off at the start, with its own groups and day total.
 */
import type express from 'express';
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import type { Runner } from '../db/pg/sql';
import type { SandboxReview } from '../commands/sandboxReview';
import { reviewSandbox } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { stepRisk } from '../commands/sandboxStepCommands';
import { CommandRefusal } from '../utils/commandExecutor';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { recordingGroupOf } from '../../lib/recordingRules';
import type { FloRecordingSettings } from '../../lib/floRecording';
import {
  floRecordedTodayCents, floRecordingDay, floRecordingGroups, floRecordingLimit,
} from '../../lib/floRecording';
import {
  dailyAllowedIds, partnerChartAccounts, recordableIds, stepMayRecordAlone, type DayRateLookup, type RecordableAnswer,
} from './partnerRecording';
import type { StoredStep } from '../db/pg/sandboxReviewStore';

export const floRecordInput = z.object({ revision: z.string().trim().min(1).max(200) }).strict();

export interface FloRecordOptions {
  /** The steps just proposed by Flo; omitted means every unresolved step in the draft. */
  stepIds?: readonly string[];
  now?: number;
  dayRate?: DayRateLookup;
}

export interface FloRecordResult {
  review: SandboxReview;
  /** Steps accepted by this call; empty when the switch is off, the work waits, or it was already recorded. */
  accepted: readonly string[];
  recorded: boolean;
  reason?: string;
}

/** Whether one prepared step may be recorded by Flo alone, using the same shared decision as an outside app. */
export async function floStepMayRecordAlone(
  db: Firestore, workspaceId: string, workspace: Record<string, unknown>, step: StoredStep,
  accounts: Awaited<ReturnType<typeof partnerChartAccounts>>, options: { now?: number; dayRate?: DayRateLookup } = {},
): Promise<RecordableAnswer> {
  const home = bookCurrencyFrom(workspace as never) ?? '';
  const limit = floRecordingLimit(workspace, home);
  if (!limit) return { ok: false, reason: 'Recording alone by Flo is off' };
  return stepMayRecordAlone(db, workspaceId, home, step, limit, accounts, {
    groups: floRecordingGroups(workspace),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.dayRate ? { dayRate: options.dayRate } : {}),
  });
}

function workspaceSettings(workspace: Record<string, unknown>): FloRecordingSettings {
  const stored = workspace.floRecording;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as FloRecordingSettings : {};
}

/**
 * Record the steps Flo prepared, if the workspace switch and the shared rules allow it.
 *
 * The revision is required, like the app path. Work that was already accepted returns without recording twice;
 * a changed draft refuses with `DRAFT_CHANGED` and the current revision, and anything outside the limits stays
 * as a pending draft for a person.
 */
export async function recordFloPreparedSteps(
  db: Firestore, req: express.Request, scope: { workspaceId: string; sandboxId: string }, raw: unknown,
  options: FloRecordOptions = {},
): Promise<FloRecordResult> {
  const parsed = floRecordInput.safeParse(raw ?? {});
  if (!parsed.success) throw new CommandRefusal('Invalid record input', 400, 'INVALID_INPUT', parsed.error.issues);
  const now = options.now ?? Date.now();
  const current = await reviewSandbox(req, scope, { kind: 'review' }, db);
  const requested = options.stepIds ? new Set(options.stepIds) : undefined;
  const targets = requested ? current.steps.filter(step => requested.has(step.id)) : current.steps;
  if (targets.length && targets.every(step => !isUnresolved(step))) {
    return { review: current, accepted: [], recorded: false, reason: 'already recorded' };
  }
  if (parsed.data.revision !== current.revision) {
    throw new CommandRefusal('The prepared work changed since it was shown. Show it again before recording.',
      409, 'DRAFT_CHANGED', { revision: current.revision });
  }
  const workspace = ((await db.collection('workspaces').doc(scope.workspaceId).get()).data() ?? {}) as Record<string, unknown>;
  const home = bookCurrencyFrom(workspace as never) ?? '';
  const limit = floRecordingLimit(workspace, home);
  if (!limit) return { review: current, accepted: [], recorded: false, reason: 'Flo recording is off' };

  const accounts = await partnerChartAccounts(db, scope.workspaceId);
  const groups = floRecordingGroups(workspace);
  const allowed = new Set<string>();
  const converted = new Map<string, number>();
  for (const step of targets) {
    if (step.state !== 'pending' && step.state !== 'needs-recheck') continue;
    const answer = await stepMayRecordAlone(db, scope.workspaceId, home, step, limit, accounts, {
      now, groups, ...(options.dayRate ? { dayRate: options.dayRate } : {}),
    });
    if (answer.ok) {
      allowed.add(step.id);
      converted.set(step.id, answer.convertedCents ?? 0);
    }
  }
  const ids = dailyAllowedIds(recordableIds(current, allowed), limit.askAbovePerDayCents,
    floRecordedTodayCents(workspace, now), converted);
  if (!ids.length) return { review: current, accepted: [], recorded: false, reason: 'outside the owner’s limits' };

  const stepOf = (id: string) => current.steps.find(step => step.id === id);
  const riskOf = (id: string) => stepRisk(stepOf(id)?.command ?? '');
  const normal = ids.filter(id => riskOf(id) !== 'high');
  const chunks: string[][] = [...(normal.length ? [normal] : []), ...ids.filter(id => riskOf(id) === 'high').map(id => [id])];
  const accepted: string[] = [];
  let revision = current.revision;
  let review = current;

  for (const chunk of chunks) {
    const chunkCents = chunk.reduce((sum, id) => sum + (converted.get(id) ?? 0), 0);
    let dailyBase: { fresh: Record<string, unknown>; spent: number; day: string } | undefined;
    const guard = async (runner: Runner) => {
      const { rows } = await runner.query<{ data: Record<string, unknown> }>(
        `select data from ${db.tableSource('workspaces')} where id = $1 for update`, [scope.workspaceId]);
      const fresh = rows[0]?.data;
      if (!fresh) throw new CommandRefusal('These books no longer exist', 404, 'WORKSPACE_NOT_FOUND');
      const currentLimit = floRecordingLimit(fresh, bookCurrencyFrom(fresh as never) ?? '');
      if (!currentLimit || currentLimit.byUid !== limit.byUid || currentLimit.askAboveCents !== limit.askAboveCents
        || currentLimit.currency !== limit.currency || currentLimit.askAbovePerDayCents !== limit.askAbovePerDayCents) {
        throw new CommandRefusal('The owner turned recording off or changed its limit', 409, 'RECORDING_NOT_ENABLED');
      }
      const freshGroups = floRecordingGroups(fresh);
      for (const id of chunk) {
        const group = recordingGroupOf(stepOf(id)?.command ?? '');
        if (!group || !freshGroups.includes(group)) {
          throw new CommandRefusal('This group of work waits for a person', 409, 'OUTSIDE_LIMITS');
        }
      }
      const day = floRecordingDay(now);
      const spent = floRecordedTodayCents(fresh, now);
      if (currentLimit.askAbovePerDayCents && spent + chunkCents > currentLimit.askAbovePerDayCents) {
        throw new CommandRefusal('This work is above the owner’s daily limit. It waits as a draft for a person.',
          409, 'OUTSIDE_LIMITS');
      }
      dailyBase = { fresh, spent, day };
    };
    const afterAccepted = async (runner: Runner, acceptedIds: readonly string[]) => {
      if (!dailyBase) return;
      const cents = acceptedIds.reduce((sum, id) => sum + (converted.get(id) ?? 0), 0);
      if (cents <= 0) return;
      const next = {
        ...dailyBase.fresh,
        floRecording: {
          ...workspaceSettings(dailyBase.fresh),
          daily: { day: dailyBase.day, acceptedCents: dailyBase.spent + cents },
        },
      };
      await runner.query(`update ${db.tableSource('workspaces')} set data = $2::jsonb where id = $1`,
        [scope.workspaceId, JSON.stringify(next)]);
    };
    const done = await reviewSandbox(req, scope, {
      kind: 'accept', stepIds: chunk, revision, ...(chunk.some(id => stepOf(id)?.state === 'needs-recheck')
        ? { confirmRechecked: chunk.filter(id => stepOf(id)?.state === 'needs-recheck') } : {}),
      ...(chunk.length === 1 && riskOf(chunk[0]!) === 'high' ? { confirmHighRisk: chunk[0]! } : {}),
    }, db, undefined, {
      guard, afterAccepted,
      recording: { via: 'flo_draft', through: 'Flo', switchedOnBy: limit.byUid, recordedAlone: true },
    });
    review = done;
    if (done.outcome === 'review-changed') {
      throw new CommandRefusal('The prepared work changed since it was shown. Show it again before recording.',
        409, 'DRAFT_CHANGED', { revision: done.revision });
    }
    accepted.push(...done.accepted);
    revision = done.revision;
  }
  return { review, accepted, recorded: accepted.length > 0 };
}
