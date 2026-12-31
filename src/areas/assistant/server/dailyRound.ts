/**
 * The daily round service. One function does the work in the required order, step by step:
 * fetch connected sources, read new files, match bank lines, record clear work inside the owner's
 * limits, prepare the rest and look at month end. Each step is stored in the workspace switch
 * document, so a stopped or crashed round goes on where it stopped and never repeats a finished
 * step. One failing source or step is written down and the rest still run.
 *
 * The connected-AI door calls this same function and uses no AI model or credits. The Settings
 * screen and Flo call it too; the scheduled job is only a timer that looks for a due slot.
 */
import crypto from 'node:crypto';
import { formatTzDate, addDaysYMD } from '../../../lib/calendarDate';
import { formatCurrency } from '../../../lib/moneyFormat';
import { workspaceRole, monthCloseState, type PeriodLockSettings } from '../../../lib/periodLock';
import { automationStopped, booksAtRest, DAILY_ROUND, type ScheduledWorkflows } from '../../../lib/scheduledWork';
import type { Firestore } from '../../../server/db/firestore';
import { getDb } from '../../../server/db/firestore';
import type { RequestUser } from '../../../server/auth/requestUser';
import {
  DAILY_ROUND_MAX_QUESTIONS, DAILY_ROUND_STEPS, booksTimezone, dailyRoundIdFor, dailyRoundSchedule,
  dailyRoundState, mostRecentDailyRoundSlot, type DailyRoundCurrent, type DailyRoundQuestion,
  type DailyRoundState, type DailyRoundStepName, type DailyRoundStepResult, type DailyRoundSummary, type DailyRoundTrigger,
} from '../domain/dailyRound';
import { findBankLineMatches, type BankLineMatch, type RuledBankLine } from '../../banking/server';
import { drainBackgroundJobs, EVIDENCE_INTAKE_JOB_KIND } from '../../../server/services/agentRuns';
import { prepareWorkspaceBills } from '../../../server/services/scheduledBillPreparation';
import { recordClearMatchesForWorkspace } from '../../../server/services/matchRecordingService';
import { monthEndChecklist, leftToDo } from '../../../server/services/monthEndChecklist';
import { listIntegrationConnections } from '../../../server/integrations/connectionVault';
import { runIntegrationConnectionSync } from '../../../server/integrations/syncEngine';
import { notify } from '../../../server/services/notificationService';
import { configuredAssistantWorldScope } from '../../../server/services/agentOperations';

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
const LEASE_MS = 5 * 60 * 1000;
type WorkspaceData = Record<string, unknown> & { scheduledWorkflows?: ScheduledWorkflows; timezone?: unknown; uid?: unknown; roles?: unknown; members?: unknown; deletedAt?: unknown; status?: unknown; movedTo?: unknown };

export interface RunDailyRoundOptions {
  trigger: DailyRoundTrigger;
  actorUid?: string;
  now?: Date;
}

export type DailyRoundOutcome =
  | { status: 'completed'; summary: DailyRoundSummary }
  | { status: 'skipped'; reason: 'off' | 'stopped' | 'not_due' | 'not_owner' | 'books_at_rest' | 'busy' | 'no_actor'; message: string }
  | { status: 'stopped'; message: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 180);

async function readWorkspace(db: Firestore, workspaceId: string): Promise<WorkspaceData | null> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  const data = snap.data() as WorkspaceData | undefined;
  return snap.exists && data ? data : null;
}

function storedState(workspace: WorkspaceData): DailyRoundState {
  return dailyRoundState(workspace);
}

function withState(workspace: WorkspaceData, state: DailyRoundState): ScheduledWorkflows {
  const stored = (workspace.scheduledWorkflows ?? {}) as ScheduledWorkflows;
  return { ...stored, dailyRoundState: state };
}

async function saveState(db: Firestore, workspaceId: string, next: (workspace: WorkspaceData) => DailyRoundState | null): Promise<WorkspaceData | null> {
  return db.runTransaction(async tx => {
    const ref = db.collection('workspaces').doc(workspaceId);
    const snap = await tx.get(ref);
    const workspace = snap.data() as WorkspaceData | undefined;
    if (!snap.exists || !workspace) return null;
    const state = next(workspace);
    if (!state) return workspace;
    tx.update(ref, { scheduledWorkflows: withState(workspace, state) });
    return { ...workspace, scheduledWorkflows: withState(workspace, state) };
  });
}

const allStepsDone = (current: DailyRoundCurrent) => DAILY_ROUND_STEPS.every(step => Boolean(current.steps[step]));
const unfinished = (current: DailyRoundCurrent | undefined): boolean => Boolean(current && !allStepsDone(current));

const stoppedMessage = 'The round stopped because automatic work is stopped.';

/** The connected-AI door, Flo, the Settings screen and the timer all enter here. */
export async function runRoundForWorkspace(
  db: Firestore,
  workspaceId: string,
  options: RunDailyRoundOptions,
): Promise<DailyRoundOutcome> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const trigger = options.trigger;
  const loaded = await readWorkspace(db, workspaceId);
  if (!loaded) return { status: 'skipped', reason: 'off', message: 'These books do not exist.' };
  if (booksAtRest(loaded)) return { status: 'skipped', reason: 'books_at_rest', message: 'These books are at rest.' };
  if (automationStopped(loaded)) return { status: 'skipped', reason: 'stopped', message: stoppedMessage };
  const schedule = dailyRoundSchedule(loaded);
  if (trigger === 'schedule') {
    if (!schedule) return { status: 'skipped', reason: 'off', message: 'The daily round is off.' };
    if (workspaceRole(loaded as never, schedule.byUid) !== 'owner') {
      return { status: 'skipped', reason: 'not_owner', message: 'The person who turned the round on is no longer an owner.' };
    }
  }
  const actorUid = options.actorUid || schedule?.byUid || String(loaded.uid ?? '');
  if (!actorUid || !WRITERS.includes(String(workspaceRole(loaded as never, actorUid)))) {
    return { status: 'skipped', reason: 'no_actor', message: 'Nobody who can run the round is available for these books.' };
  }

  // An assistant round follows the same company limit as every other assistant read.
  const worldScope = trigger === 'connected-ai' || trigger === 'flo' ? configuredAssistantWorldScope(loaded) : undefined;
  const claimed = await claimRound(db, workspaceId, {
    trigger, actorUid, now, worldScope,
    schedule: schedule && { ...schedule, timezone: booksTimezone(loaded as { timezone?: unknown }) },
  });
  if (claimed.kind === 'skipped') return { status: 'skipped', reason: claimed.reason, message: claimed.message };
  if (claimed.kind === 'stopped') return { status: 'stopped', message: stoppedMessage };

  let current = claimed.current;
  const timezone = booksTimezone(loaded as { timezone?: unknown });
  for (const step of DAILY_ROUND_STEPS) {
    if (current.steps[step]) continue;
    const latest = await readWorkspace(db, workspaceId);
    if (!latest || booksAtRest(latest)) return { status: 'skipped', reason: 'books_at_rest', message: 'These books are at rest.' };
    if (automationStopped(latest)) {
      await pauseRound(db, workspaceId, current.roundId, nowIso);
      return { status: 'stopped', message: stoppedMessage };
    }
    let result: DailyRoundStepResult;
    try {
      const data = await executeStep(db, workspaceId, latest, step, {
        trigger, actorUid: current.actorUid, since: current.since, now, timezone, worldScope,
      });
      result = { at: nowIso, ok: data.failures.length === 0, data: { ...data.data, failures: data.failures } };
    } catch (error) {
      result = { at: nowIso, ok: false, data: { failures: [`${step}: ${messageOf(error)}`] } };
    }
    const saved = await persistStep(db, workspaceId, current.roundId, step, result);
    if (!saved) return { status: 'skipped', reason: 'busy', message: 'Another worker finished this round first.' };
    current = saved;
  }

  const finalized = await saveState(db, workspaceId, workspace => {
    const state = storedState(workspace);
    if (state.current?.roundId !== current.roundId) return null;
    const summary = composeSummary(current, workspace, now);
    // Keep the old watermark when files were left unread, skipped, or failed; use the file step's own cutoff so a resumed round does not skip files that arrived meanwhile.
    const readFiles = current.steps.readFiles;
    const cutoff = typeof readFiles?.data.cutoff === 'string' ? readFiles.data.cutoff : readFiles?.at;
    const watermark = readFiles?.ok === true && readFiles.data.more !== true && !readFiles.data.skipped ? cutoff : undefined;
    return {
      ...state,
      current: undefined,
      last: summary,
      ...(watermark ? { lastCompletedAt: watermark } : {}),
      ...(current.trigger === 'schedule' ? { scheduledSlot: current.slot } : {}),
    } as DailyRoundState;
  });
  const summary = finalized ? storedState(finalized).last : undefined;
  if (!summary) return { status: 'skipped', reason: 'busy', message: 'Another worker finished this round first.' };
  // The connected AI receives the one message in its tool answer; everybody else gets one notice.
  if (summary.message && trigger !== 'connected-ai') {
    try {
      await notify(db, {
        workspaceId, kind: 'workflow.ready', linkTab: 'sandbox-review',
        title: trigger === 'flo' ? 'Your daily round by Flo is ready' : 'Your daily round is ready',
        message: summary.message,
        eventKey: `dailyRound:${summary.roundId}`,
      });
    }
    // best-effort notice: the round is complete; a notice failure is logged and must not fail it.
    catch (error) {
      console.error(`[dailyRound] notice failed for ${workspaceId}: ${messageOf(error)}`);
    }
  }
  return { status: 'completed', summary };
}

type ClaimResult =
  | { kind: 'ready'; current: DailyRoundCurrent; resumed: boolean }
  | { kind: 'skipped'; reason: 'off' | 'not_due' | 'not_owner' | 'busy' | 'books_at_rest' | 'no_actor'; message: string }
  | { kind: 'stopped' };

async function claimRound(
  db: Firestore,
  workspaceId: string,
  input: {
    trigger: DailyRoundTrigger; actorUid: string; now: Date; worldScope?: string;
    schedule: { time: string; days: number[]; timezone: string; byUid: string; at: string } | null;
  },
): Promise<ClaimResult> {
  const { trigger, actorUid, now, schedule, worldScope } = input;
  const nowIso = now.toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection('workspaces').doc(workspaceId);
    const snap = await tx.get(ref);
    const workspace = snap.data() as WorkspaceData | undefined;
    if (!snap.exists || !workspace) return { kind: 'skipped', reason: 'off', message: 'These books do not exist.' };
    if (booksAtRest(workspace)) return { kind: 'skipped', reason: 'books_at_rest', message: 'These books are at rest.' };
    if (automationStopped(workspace)) return { kind: 'stopped' };
    const state = storedState(workspace);
    const openCurrent = state.current;
    if (openCurrent && !allStepsDone(openCurrent)) {
      // A company-limited assistant never resumes a round built for another company or with no limit.
      if (worldScope && openCurrent.companyScope !== worldScope) return { kind: 'skipped', reason: 'busy', message: 'Another round is already in progress.' };
      const running = openCurrent.leaseUntil && !openCurrent.pausedAt && Date.parse(openCurrent.leaseUntil) > now.getTime();
      if (running) return { kind: 'skipped', reason: 'busy', message: 'This round is already running.' };
      const { pausedAt: _paused, ...rest } = openCurrent;
      const current: DailyRoundCurrent = { ...rest, leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString() };
      const next = { ...state, current };
      tx.update(ref, { scheduledWorkflows: withState(workspace, next) });
      return { kind: 'ready', current, resumed: true };
    }
    const doneCurrent = state.current;
    if (doneCurrent && allStepsDone(doneCurrent)) {
      if (worldScope && doneCurrent.companyScope !== worldScope) return { kind: 'skipped', reason: 'busy', message: 'Another round is already in progress.' };
      const current: DailyRoundCurrent = { ...doneCurrent, leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString() };
      const next = { ...state, current };
      tx.update(ref, { scheduledWorkflows: withState(workspace, next) });
      return { kind: 'ready', current, resumed: true };
    }
    if (trigger === 'schedule') {
      if (!schedule) return { kind: 'skipped', reason: 'off', message: 'The daily round is off.' };
      if (workspaceRole(workspace as never, schedule.byUid) !== 'owner') {
        return { kind: 'skipped', reason: 'not_owner', message: 'The person who turned the round on is no longer an owner.' };
      }
      if ((state as DailyRoundState & { scheduledSlot?: string }).scheduledSlot === (mostRecentDailyRoundSlot(now, schedule)?.slot ?? '')) {
        return { kind: 'skipped', reason: 'not_due', message: 'This slot already ran.' };
      }
      const due = mostRecentDailyRoundSlot(now, schedule);
      if (!due) return { kind: 'skipped', reason: 'not_due', message: 'No round is due.' };
      if (state.last?.roundId === `schedule:${due.slot}` || (state as DailyRoundState & { scheduledSlot?: string }).scheduledSlot === due.slot) {
        return { kind: 'skipped', reason: 'not_due', message: 'This slot already ran.' };
      }
      const timezone = schedule.timezone;
      const roundId = dailyRoundIdFor('schedule', due.slot, now);
      const current: DailyRoundCurrent = {
        roundId, slot: due.slot, trigger, startedAt: nowIso, actorUid,
        since: state.lastCompletedAt || schedule.at, steps: {},
        leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
      };
      tx.update(ref, { scheduledWorkflows: withState(workspace, { ...state, current }) });
      void timezone;
      return { kind: 'ready', current, resumed: false };
    }
    const timezone = schedule?.timezone || booksTimezone(workspace as { timezone?: unknown });
    const slot = formatTzDate(now, timezone);
    const since = state.lastCompletedAt || schedule?.at || '';
    const current: DailyRoundCurrent = {
      roundId: `${trigger}:${slot}:${crypto.randomUUID().slice(0, 8)}`, slot, trigger, startedAt: nowIso,
      actorUid, since, steps: {}, leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
      ...(worldScope ? { companyScope: worldScope } : {}),
    };
    tx.update(ref, { scheduledWorkflows: withState(workspace, { ...state, current }) });
    return { kind: 'ready', current, resumed: false };
  });
}

async function pauseRound(db: Firestore, workspaceId: string, roundId: string, nowIso: string): Promise<void> {
  await saveState(db, workspaceId, workspace => {
    const state = storedState(workspace);
    if (state.current?.roundId !== roundId) return null;
    const { leaseUntil: _lease, ...rest } = state.current;
    return { ...state, current: { ...rest, pausedAt: nowIso } };
  });
}

async function persistStep(
  db: Firestore,
  workspaceId: string,
  roundId: string,
  step: DailyRoundStepName,
  result: DailyRoundStepResult,
): Promise<DailyRoundCurrent | null> {
  let updated: DailyRoundCurrent | null = null;
  await saveState(db, workspaceId, workspace => {
    const state = storedState(workspace);
    if (!state.current || state.current.roundId !== roundId) return null;
    const { pausedAt: _paused, ...rest } = state.current;
    updated = {
      ...rest,
      steps: { ...state.current.steps, [step]: result },
      leaseUntil: new Date(Date.now() + LEASE_MS).toISOString(),
    };
    return { ...state, current: updated };
  });
  return updated;
}

interface StepContext {
  trigger: DailyRoundTrigger; actorUid: string; since: string; now: Date; timezone: string; worldScope?: string;
}

interface StepData { data: Record<string, unknown>; failures: string[] }

async function executeStep(
  db: Firestore,
  workspaceId: string,
  workspace: WorkspaceData,
  step: DailyRoundStepName,
  ctx: StepContext,
): Promise<StepData> {
  switch (step) {
    // These three steps read or act across the whole workspace, so a company-limited assistant skips them.
    case 'fetch': return ctx.worldScope
      ? { data: { sources: 0, fetched: 0, skipped: 'assistant_world_scope' }, failures: [] }
      : fetchStep(db, workspaceId, ctx);
    case 'readFiles': return ctx.worldScope
      ? { data: { files: 0, started: 0, prepared: 0, questions: [], more: false, skipped: 'assistant_world_scope' }, failures: [] }
      : readFilesStep(db, workspaceId, ctx);
    case 'match': return matchStep(db, workspaceId, workspace, ctx.worldScope);
    case 'record': return recordStep(db, workspaceId, workspace, ctx.worldScope);
    case 'prepare': return prepareStep(db, workspaceId, workspace, ctx.worldScope);
    case 'monthEnd': return ctx.worldScope
      ? { data: { month: '', left: 0, ready: false, closed: true, questions: [], skipped: 'assistant_world_scope' }, failures: [] }
      : monthEndStep(db, workspaceId, workspace, ctx);
  }
}

async function fetchStep(db: Firestore, workspaceId: string, ctx: StepContext): Promise<StepData> {
  const failures: string[] = [];
  let sources = 0;
  let fetched = 0;
  if (!db.sandboxId && (await db.tables()).has('integrationConnections')) {
    let connections: Awaited<ReturnType<typeof listIntegrationConnections>>;
    try {
      connections = (await listIntegrationConnections(db, workspaceId)).filter(connection => connection.status === 'connected');
    } catch (error) {
      return { data: { sources: 0, fetched: 0 }, failures: [`Connected sources could not be read: ${messageOf(error)}`] };
    }
    for (const connection of connections) {
      sources++;
      try {
        const outcome = await runIntegrationConnectionSync(db, {
          workspaceId, connectionId: connection.id,
          actorUser: { uid: ctx.actorUid, email_verified: true } as RequestUser,
          now: () => ctx.now,
        });
        if (outcome.kind === 'completed') fetched++;
        else if (outcome.kind === 'reauth_required') failures.push(`${connection.provider}: needs to be reconnected`);
        else if (outcome.kind === 'busy') failures.push(`${connection.provider}: was already syncing`);
      } catch (error) {
        failures.push(`${connection.provider}: ${messageOf(error)}`);
      }
    }
  }
  return { data: { sources, fetched }, failures };
}

async function readFilesStep(db: Firestore, workspaceId: string, ctx: StepContext): Promise<StepData> {
  const failures: string[] = [];
  const result = await prepareWorkspaceBills(db, { workspaceId, byUid: ctx.actorUid, since: ctx.since, now: ctx.now });
  const questions: DailyRoundQuestion[] = [];
  let prepared = 0;
  if (result.started > 0) {
    try {
      await drainBackgroundJobs(db, {
        workerId: 'daily_round', maxJobs: 20, limit: 5, kind: EVIDENCE_INTAKE_JOB_KIND,
        workspaceId, now: () => ctx.now,
      });
    } catch (error) {
      failures.push(`Reading new files did not finish: ${messageOf(error)}`);
    }
  }
  if (result.runId) {
    try {
      const run = (await db.collection('agentRuns').doc(result.runId).get()).data() as { steps?: Array<{ documentId?: string; name?: string; status?: string; note?: string }> } | undefined;
      const steps = Array.isArray(run?.steps) ? run.steps : [];
      prepared = steps.filter(step => step.status === 'prepared' || step.status === 'staged').length;
      for (const step of steps.filter(item => item.status === 'needs_reading' || item.status === 'failed').slice(0, 3)) {
        if (questions.length >= DAILY_ROUND_MAX_QUESTIONS) break;
        const name = step.name || step.documentId || 'file';
        questions.push({
          id: `file:${step.documentId || name}`,
          question: `File ${name} needs you: ${step.note || 'its details could not be read clearly'}. What should be done?`,
          proposedAnswer: `Open ${name} and add the bill details.`,
        });
      }

    } catch (error) {
      failures.push(`Prepared files could not be checked: ${messageOf(error)}`);
    }
  }
  return { data: { files: result.files, started: result.started, prepared, questions, more: result.more === true, cutoff: ctx.now.toISOString() }, failures };
}

async function matchStep(db: Firestore, workspaceId: string, workspace: WorkspaceData, worldScope?: string): Promise<StepData> {
  const { matches, ruled, unmatched, waiting, incomplete } = await findBankLineMatches(db, workspaceId, workspace as never, worldScope ? { worldScope } : {});
  const clear = matches.filter(match => match.verdict === 'clear').length;
  const ask = matches.length - clear + unmatched.length;
  return {
    data: { waiting, clear, ask, ruledAsk: ruled.filter(found => found.verdict !== 'clear').length, incomplete: Boolean(incomplete) },
    failures: incomplete ? ['Some bank lines could not be read, so no clear answer was made about them.'] : [],
  };
}

async function recordStep(db: Firestore, workspaceId: string, workspace: WorkspaceData, worldScope?: string): Promise<StepData> {
  const run = await recordClearMatchesForWorkspace(db, workspaceId, workspace as never, { notify: false, ...(worldScope ? { worldScope } : {}) });
  const failures = run.errors > 0 ? ['Some clear bank matches could not be recorded and will wait for another round.'] : [];
  return { data: { recorded: run.recorded, asked: run.asked, refused: run.refused, allowed: run.workspaces > 0 }, failures };
}

function bankQuestions(matches: BankLineMatch[], ruled: RuledBankLine[]): DailyRoundQuestion[] {
  const questions: DailyRoundQuestion[] = [];
  for (const match of matches) {
    if (questions.length >= DAILY_ROUND_MAX_QUESTIONS) break;
    const [doc] = match.documents;
    const label = formatCurrency(match.line.amountCents, match.line.currency);
    const what = `Bank line ${match.line.date} ${match.line.description || match.line.id} (${label})`;
    if (doc) {
      const recordName = `${doc.kind} ${doc.number || doc.id}${doc.partyName ? ` from ${doc.partyName}` : ''}`;
      questions.push({
        id: `bank:${match.line.id}`,
        question: `${what} ${match.verdict === 'clear' ? 'is a clear match to' : 'may be the payment of'} ${recordName}. ${match.verdict === 'clear' ? 'Record it?' : 'Is that the right record?'}`,
        proposedAnswer: match.verdict === 'clear' ? `Record it as payment of ${doc.kind} ${doc.number || doc.id}.` : `Match it to ${doc.kind} ${doc.number || doc.id}.`,
      });
    } else {
      const suggestion = (match.line as { suggestion?: { accountId?: string; accountName?: string } | null }).suggestion;
      questions.push({
        id: `bank:${match.line.id}`,
        question: `${what} does not fit an open invoice or bill. How should it be recorded?`,
        proposedAnswer: suggestion?.accountId
          ? `Record it on ${suggestion.accountName || suggestion.accountId}.`
          : 'Leave it waiting until you choose the account.',
      });
    }
  }
  for (const found of ruled) {
    if (questions.length >= DAILY_ROUND_MAX_QUESTIONS) break;
    if (found.verdict === 'clear') continue;
    const label = formatCurrency(found.line.amountCents, found.line.currency);
    const suggestion = found.suggestion;
    questions.push({
      id: `rule:${found.line.id}`,
      question: `Bank line ${found.line.date} ${found.line.description || found.line.id} (${label}) was covered by the rule "${found.rule.name}", but it needs your answer. What should it be?`,
      proposedAnswer: `Record it on ${suggestion.accountName || suggestion.accountId} after you check.`,
    });
  }
  return questions;
}

async function prepareStep(db: Firestore, workspaceId: string, workspace: WorkspaceData, worldScope?: string): Promise<StepData> {
  const failures: string[] = [];
  let matches: BankLineMatch[] = [];
  let ruled: RuledBankLine[] = [];
  try {
    const found = await findBankLineMatches(db, workspaceId, workspace as never, worldScope ? { worldScope } : {});
    matches = [...found.matches, ...found.unmatched];
    ruled = found.ruled;
  } catch (error) {
    failures.push(`The rest of the work could not be prepared: ${messageOf(error)}`);
  }
  const questions = bankQuestions(matches, ruled);
  return { data: { questions, prepared: questions.length }, failures };
}

function lastMonthOf(localToday: string): string {
  return addDaysYMD(`${localToday.slice(0, 7)}-01`, -1).slice(0, 7);
}

async function monthEndStep(db: Firestore, workspaceId: string, workspace: WorkspaceData, ctx: StepContext): Promise<StepData> {
  const failures: string[] = [];
  const today = formatTzDate(ctx.now, ctx.timezone);
  const month = lastMonthOf(today);
  const lastDay = addDaysYMD(`${today.slice(0, 7)}-01`, -1);
  const books = workspace as PeriodLockSettings & { lockedUntilDate?: string };
  if (String(books.lockedUntilDate || '') >= lastDay || ['soft', 'hard'].includes(monthCloseState(month, books))) {
    return { data: { month, left: 0, ready: true, closed: true, questions: [] }, failures };
  }
  try {
    const checklist = await monthEndChecklist(db, workspaceId, workspace, month);
    const left = leftToDo(checklist.items);
    const questions: DailyRoundQuestion[] = [];
    if (left.length === 0 && checklist.ready) {
      questions.push({
        id: `monthEnd:${month}:close`,
        question: `Month end ${month} is ready. Close it?`,
        proposedAnswer: `Close ${month}.`,
      });
    } else {
      for (const item of left.slice(0, 3)) {
        if (questions.length >= DAILY_ROUND_MAX_QUESTIONS) break;
        const count = item.count > 0 ? ` (${item.count} left)` : '';
        questions.push({
          id: `monthEnd:${month}:${item.id}`,
          question: `Month end ${month}: ${item.title}${count}. What should be done?`,
          proposedAnswer: `Leave ${month} open until "${item.title}" is done.`,
        });
      }
    }
    return { data: { month, left: left.length, ready: checklist.ready, closed: false, questions }, failures };
  } catch (error) {
    failures.push(`Month end ${month} could not be checked: ${messageOf(error)}`);
    return { data: { month, left: 0, ready: false, closed: false, questions: [] }, failures };
  }
}

function composeSummary(current: DailyRoundCurrent, workspace: WorkspaceData, now: Date): DailyRoundSummary {
  const steps = current.steps;
  const failures = DAILY_ROUND_STEPS.flatMap(step => (steps[step]?.data.failures as string[] | undefined) ?? []);
  const questions: DailyRoundQuestion[] = [];
  const seen = new Set<string>();
  for (const step of ['readFiles', 'prepare', 'monthEnd'] as const) {
    const list = (steps[step]?.data.questions as DailyRoundQuestion[] | undefined) ?? [];
    for (const question of list) {
      if (seen.has(question.id) || questions.length >= DAILY_ROUND_MAX_QUESTIONS) continue;
      seen.add(question.id);
      questions.push(question);
    }
  }
  const done: string[] = [];
  const fetch = steps.fetch?.data;
  if (fetch && Number(fetch.sources) > 0) {
    done.push(`Fetched ${Number(fetch.fetched) || 0} of ${Number(fetch.sources)} connected source${Number(fetch.sources) === 1 ? '' : 's'}.`);
  }
  const files = steps.readFiles?.data;
  if (files && Number(files.files) > 0) {
    done.push(`Started reading ${Number(files.files)} new file${Number(files.files) === 1 ? '' : 's'}.`);
  }
  if (files && Number(files.prepared) > 0) {
    done.push(`Prepared ${Number(files.prepared)} draft bill${Number(files.prepared) === 1 ? '' : 's'} from new files.`);
  }
  const match = steps.match?.data;
  if (match && Number(match.waiting) > 0) {
    done.push(`Checked ${Number(match.waiting)} waiting bank line${Number(match.waiting) === 1 ? '' : 's'}: ${Number(match.clear) || 0} clear, ${Number(match.ask) || 0} need an answer.`);
  }
  const record = steps.record?.data;
  if (record && Number(record.recorded) > 0) {
    done.push(`Recorded ${Number(record.recorded)} clear item${Number(record.recorded) === 1 ? '' : 's'} inside your limits.`);
  }
  const month = steps.monthEnd?.data;
  if (month && !month.closed) {
    if (Number(month.left) === 0 && month.ready) done.push(`Month end ${String(month.month)} has nothing left and can be closed.`);
    else done.push(`Month end ${String(month.month)} has ${Number(month.left) || 0} item${Number(month.left) === 1 ? '' : 's'} left.`);
  }
  const lines: string[] = [];
  if (done.length) lines.push(done.join(' '));
  if (failures.length) lines.push(`Not done: ${failures.join('; ')}`);
  if (questions.length) {
    lines.push('Questions:', ...questions.map((question, index) => `${index + 1}. ${question.question} Proposed answer: ${question.proposedAnswer}`));
  }
  const summary: DailyRoundSummary = {
    roundId: current.roundId, slot: current.slot, trigger: current.trigger,
    startedAt: current.startedAt, completedAt: now.toISOString(), since: current.since,
    steps, failures, questions,
    message: lines.join('\n'),
  };
  return summary;
}

/** The scheduled timer: find every workspace with a round switched on and run the ones that are due. */
export async function runDueDailyRounds(
  db: Firestore = getDb(),
  options: { now?: Date } = {},
): Promise<{ workspaces: number; ran: number; skipped: number; stopped: number; errors: number }> {
  const now = options.now ?? new Date();
  const result = { workspaces: 0, ran: 0, skipped: 0, stopped: 0, errors: 0 };
  const livePg = Boolean((db as unknown as { pool?: unknown }).pool);
  const rows: Array<{ id: string; data: WorkspaceData }> = livePg
    ? await db.readRows<{ id: string; data: WorkspaceData }>(
      `select id, data from ${db.tableSource('workspaces')} where data->'scheduledWorkflows'->$1->>'enabled' = 'true' order by id`, [DAILY_ROUND])
    : (await db.collection('workspaces').where('scheduledWorkflows.dailyRound.enabled', '==', true).get()).docs.map(doc => ({ id: doc.id, data: doc.data() as WorkspaceData }));
  for (const { id: workspaceId, data } of rows) {
    result.workspaces++;
    if (!dailyRoundSchedule(data)) { result.skipped++; continue; }
    const state = storedState(data);
    if (!unfinished(state.current)) {
      const due = mostRecentDailyRoundSlot(now, dailyRoundSchedule(data)!);
      const slot = due?.slot ?? '';
      const already = state.last?.roundId === `schedule:${slot}` || (state as DailyRoundState & { scheduledSlot?: string }).scheduledSlot === slot;
      if (!due || already) { result.skipped++; continue; }
    }
    try {
      const outcome = await runRoundForWorkspace(db, workspaceId, { trigger: 'schedule', actorUid: dailyRoundSchedule(data)?.byUid, now });
      if (outcome.status === 'completed') result.ran++;
      else if (outcome.status === 'stopped') result.stopped++;
      else result.skipped++;
    } catch (error) {
      result.errors++;
      console.error(`[dailyRound] failed for workspace ${workspaceId}: ${messageOf(error)}`);
    }
  }
  return result;
}

export async function runDailyRoundJob(): Promise<{ workspaces: number; ran: number; skipped: number; stopped: number; errors: number }> {
  return runDueDailyRounds(getDb());
}
