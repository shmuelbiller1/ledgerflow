import type { Firestore } from '../db/firestore';
import { ASSISTANT_HOLD_LAPSES_AFTER_MS, assistantLimitRefusal, assistantUsage } from '../middleware/planCapacity';
import { progressOf } from './agentRunView';
import { addDays, settleReservation } from './agentRunWorkerSupport';
import type { AgentRunRecord } from './agentRuns';

/** #1470 D11: a run that needs a model stops with this code when the AI allowance is used up. */
export const AI_BUDGET_EXPIRED = 'AI_BUDGET_EXPIRED' as const;

/**
 * Expire a run whose allowance was already used up before it could call the model. A background run
 * that makes no model call has no reservation, so it never checks or consumes the allowance and never
 * expires here. The run's own in-flight reservation is left out of the check, then released.
 */
export async function expireAgentRunBudget(
  db: Firestore,
  run: AgentRunRecord,
  options: { now?: Date } = {},
): Promise<AgentRunRecord | null> {
  if (!run.reservationId || run.usageSettled) return null;
  const now = options.now ?? new Date();
  const workspace = (await db.collection('workspaces').doc(run.workspaceId).get()).data();
  if (!workspace) return null;
  const usage = await assistantUsage(db, run.workspaceId, workspace, now);
  if (!usage) return null;
  const own = (await db.collection('billingLedgerTraces').doc(run.reservationId).get()).data() as
    { aiCredits?: unknown; timestamp?: unknown; assistantTurn?: { reserved?: unknown } } | undefined;
  // assistantUsage counts a row's model turn for the whole month, including a lapsed reservation,
  // but counts the reservation's credit hold only while it has not lapsed. Subtract the own model turn
  // whenever it is in this month; subtract the own credit hold only while it is still counted there.
  const ownTimestamp = typeof own?.timestamp === 'string' ? own.timestamp : '';
  const ownInMonth = own?.assistantTurn?.reserved === true && ownTimestamp.slice(0, 7) === usage.month;
  const ownHoldCounted = ownInMonth &&
    ownTimestamp >= new Date(now.getTime() - ASSISTANT_HOLD_LAPSES_AFTER_MS).toISOString();
  const ownHold = ownHoldCounted && Number.isFinite(Number(own?.aiCredits)) ? Math.max(0, Number(own?.aiCredits)) : 0;
  const withoutOwn = {
    ...usage,
    modelTurns: Math.max(0, usage.modelTurns - (ownInMonth ? 1 : 0)),
    credits: usage.credits ? { ...usage.credits, used: Math.max(0, usage.credits.used - ownHold) } : undefined,
  };
  const refusal = assistantLimitRefusal(withoutOwn);
  if (!refusal) return null;
  const nowIso = now.toISOString();
  const settled = await settleReservation(db, run, false);
  return {
    ...settled,
    status: 'failed',
    phase: 'done',
    pausedAt: null,
    progress: progressOf(settled, 'done'),
    lastError: refusal.message,
    lastErrorCode: AI_BUDGET_EXPIRED,
    updatedAt: nowIso,
    completedAt: nowIso,
    retainUntil: addDays(nowIso, 90),
  };
}
