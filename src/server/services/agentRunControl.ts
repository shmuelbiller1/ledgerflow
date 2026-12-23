import type { Firestore } from '../db/firestore';
import { cancelledBackgroundJobRecord, type BackgroundJobRecord } from '../jobs/backgroundJobs';
import { progressOf, publicAgentRunView } from './agentRunView';
import { addDays, cleanupUnrecordedDrafts, publishAgentRunNotice, saveRunGuarded, settleReservation } from './agentRunWorkerSupport';
import { AgentRunRefused, type AgentRunRecord, type PublicAgentRun } from './agentRuns';

/** What a person can do to a run that is not finished: stop it, pause it, or let it continue. */

export async function cancelAgentRun(
  db: Firestore,
  input: { workspaceId: string; runId: string; actorUid: string; now?: Date },
): Promise<PublicAgentRun | null> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const runRef = db.collection('agentRuns').doc(input.runId);
  const outcome = await db.runTransaction(async tx => {
    const run = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
    if (!run || run.workspaceId !== input.workspaceId) return { run: null, changed: false };
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return { run, changed: false };
    const jobRef = db.collection('backgroundJobs').doc(run.jobId);
    const job = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (!job || job.workspaceId !== run.workspaceId) return { run, changed: false };
    if (job.status === 'succeeded') return { run, changed: false };
    if (!['dead_letter', 'cancelled'].includes(job.status)) {
      tx.set(jobRef, cancelledBackgroundJobRecord(job, { now, reason: 'Cancelled by the person who started it.' }));
    }
    const cancelled: AgentRunRecord = {
      ...run,
      status: 'cancelled',
      pausedAt: null,
      phase: 'done',
      progress: progressOf(run, 'done'),
      lastError: 'Cancelled by the person who started it.',
      lastErrorCode: 'CANCELLED',
      updatedAt: nowIso,
      completedAt: nowIso,
      retainUntil: addDays(nowIso, 30),
    };
    tx.set(runRef, cancelled);
    return { run: cancelled, changed: true };
  });
  if (!outcome.run) return null;
  let result = outcome.run;
  if (outcome.changed || (result.status === 'cancelled' && !result.usageSettled && result.reservationId)) {
    const settled = await settleReservation(db, result, false);
    if (settled.usageSettled !== result.usageSettled) {
      result = await saveRunGuarded(db, settled);
    }
  }
  if (outcome.changed) {
    await cleanupUnrecordedDrafts(db, result);
    await publishAgentRunNotice(db, result).catch(() => undefined);
  }
  return publicAgentRunView(db, result, input.actorUid);
}

/**
 * Pause and resume for a background run (#1470 D11).
 *
 * A pause is a date on the run and on its job, not a status of its own: the job goes back in the queue at a time that
 * never comes, so no worker, retry or daily pass picks it up. Losing its lease stops a worker at its next save, exactly
 * as Stop does, and what was saved until then stays. A bill whose save was not recorded yet is found again on resume,
 * because every step has a fixed operation key.
 */
const NEVER = '9999-12-31T00:00:00.000Z';
const OVER = ['succeeded', 'failed', 'cancelled'];

export async function setAgentRunPaused(
  db: Firestore,
  input: { workspaceId: string; runId: string; paused: boolean; actorUid?: string; now?: Date },
): Promise<PublicAgentRun | null> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const runRef = db.collection('agentRuns').doc(input.runId);
  const result = await db.runTransaction(async tx => {
    const run = (await tx.get(runRef)).data() as AgentRunRecord | undefined;
    if (!run || run.workspaceId !== input.workspaceId) return null;
    const jobRef = db.collection('backgroundJobs').doc(run.jobId);
    const job = (await tx.get(jobRef)).data() as BackgroundJobRecord | undefined;
    if (OVER.includes(run.status) || !job || job.workspaceId !== run.workspaceId || ['succeeded', 'dead_letter', 'cancelled'].includes(job.status)) {
      throw new AgentRunRefused(input.paused ? 'This run is already finished, so it cannot be paused.' : 'This run is already finished, so it cannot continue.', 409, 'RUN_FINISHED');
    }
    // asked twice: the first answer stands
    if (Boolean(run.pausedAt) === input.paused) return run;
    tx.set(jobRef, {
      ...job,
      status: 'queued',
      // a pause is not a failed try: the one it interrupted is given back
      attempt: input.paused && job.status === 'running' ? Math.max(0, job.attempt - 1) : job.attempt,
      nextRunAt: input.paused ? NEVER : nowIso,
      leaseToken: null,
      leaseExpiresAt: null,
      workerId: null,
      updatedAt: nowIso,
    } satisfies BackgroundJobRecord);
    const next: AgentRunRecord = { ...run, status: 'queued', pausedAt: input.paused ? nowIso : null, updatedAt: nowIso };
    tx.set(runRef, next);
    return next;
  });
  return result ? publicAgentRunView(db, result, input.actorUid) : null;
}
